import { z } from 'zod';
import type { LlmProvider, ProviderContext } from '../contracts';

/**
 * Google Gemini, over the REST API.
 *
 * No vendor SDK, deliberately. The generateContent endpoint is one POST with a
 * JSON body, and a dependency here would be a second HTTP client, a second
 * retry policy and a second thing to patch — for a call we can write in forty
 * lines. It also keeps this adapter swappable for the platform's `@crystal/ai`
 * when that package lands, which AI.md says is where model calls belong.
 *
 * Chosen as the free-tier default because the platform already supports it
 * (`AI_PROVIDER=none | gemini | anthropic`) and Flash needs no card. See the
 * provider ledger for what the allowance actually buys.
 *
 * Nothing in this file decides anything. It drafts and it suggests; a person
 * accepts or overrules. AI.md §1.
 */

interface GeminiCandidate {
  content?: { parts?: { text?: string }[] };
  finishReason?: string;
}

interface GeminiResponse {
  candidates?: GeminiCandidate[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  error?: { message?: string; status?: string };
}

export class GeminiLlmProvider implements LlmProvider {
  readonly kind = 'LLM' as const;
  readonly adapterKey = 'gemini';
  readonly requiresCredentials = true;
  readonly capabilities = {
    streaming: false,
    languages: ['en-IN', 'en-US', 'hi-IN'],
    regions: ['global'],
  };

  private apiKey = '';
  private model = 'gemini-flash-latest';
  private baseUrl = 'https://generativelanguage.googleapis.com/v1beta';
  // Generation is slower than a chat reply, and the first call after a cold
  // start is slower still — a trivial ping was observed exceeding 20s. Callers
  // that know their operation is long pass a longer one through `run()`.
  private timeoutMs = 45_000;

  async init(config: Record<string, unknown>, secrets: Record<string, unknown>): Promise<void> {
    const key = secrets.apiKey ?? secrets.AI_API_KEY;
    this.apiKey = typeof key === 'string' ? key : '';

    // A blank string in a config row is not a value. `??` would let it through
    // and the request would go out with no model name, which the API answers
    // with a 404 that reads like a wrong model rather than a missing one —
    // exactly the trap AI.md §7 documents.
    const model = config.model;
    if (typeof model === 'string' && model.trim() !== '') this.model = model.trim();

    const timeout = Number(config.timeoutMs);
    if (Number.isFinite(timeout) && timeout > 0) this.timeoutMs = timeout;

    // A pinned version is a dated failure: Google retires models for new
    // accounts while still listing them, so the default stays on a `-latest`
    // alias unless a config row overrides it.
  }

  async healthCheck(): Promise<{ ok: boolean; latencyMs?: number; error?: string }> {
    if (!this.apiKey) return { ok: false, error: 'No API key configured' };
    const started = Date.now();
    try {
      // `generateContent`, not the model list. The list endpoint advertises
      // models a given key cannot actually use, so a green health check there
      // would mean nothing (AI.md §7).
      await this.call([{ role: 'user', parts: [{ text: 'ping' }] }], { maxOutputTokens: 1 });
      return { ok: true, latencyMs: Date.now() - started };
    } catch (e) {
      return { ok: false, latencyMs: Date.now() - started, error: message(e) };
    }
  }

  async dispose(): Promise<void> {
    this.apiKey = '';
  }

  async complete(
    input: { system?: string; messages: { role: string; content: string }[]; maxTokens?: number },
    ctx: ProviderContext,
  ) {
    const res = await this.call(toGeminiContents(input.messages), {
      system: input.system,
      maxOutputTokens: input.maxTokens ?? 1024,
    });

    const text = res.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    const usage = {
      inputTokens: res.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: res.usageMetadata?.candidatesTokenCount ?? 0,
    };
    this.meter(ctx, usage);

    return { text, usage, finishReason: res.candidates?.[0]?.finishReason ?? 'stop' };
  }

  /**
   * Structured output, constrained by the caller's Zod schema.
   *
   * Asked for as `responseMimeType: application/json` plus an explicit
   * instruction, then still validated with `safeParse` — a model told to return
   * JSON returns JSON almost always, and "almost always" is not a contract.
   */
  async completeStructured<T>(
    input: { system?: string; messages: { role: string; content: string }[]; schema: unknown; maxTokens?: number },
    ctx: ProviderContext,
  ): Promise<{ data: T; usage: { inputTokens: number; outputTokens: number } }> {
    const res = await this.call(toGeminiContents(input.messages), {
      system: input.system,
      maxOutputTokens: input.maxTokens ?? 2048,
      json: true,
      // Constrained, not merely requested. Asking for JSON in the prompt gets
      // JSON of *some* shape; handing Gemini the schema makes it generate
      // against that shape, which turned an unreliable call into a reliable one.
      responseSchema: toGeminiSchema(input.schema),
    });

    const raw = res.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    const usage = {
      inputTokens: res.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: res.usageMetadata?.candidatesTokenCount ?? 0,
    };
    // Metered before the parse can throw: a response that came back malformed
    // still consumed tokens, and an unmetered call is an invisible cost.
    this.meter(ctx, usage);

    const schema = input.schema as { safeParse: (v: unknown) => { success: boolean; data?: T } };
    const parsed = schema.safeParse(JSON.parse(stripFence(raw)));
    if (!parsed.success) {
      throw new Error('Gemini returned JSON that does not match the requested schema.');
    }
    return { data: parsed.data as T, usage };
  }

  private meter(ctx: ProviderContext, usage: { inputTokens: number; outputTokens: number }) {
    const metadata = { adapter: this.adapterKey, model: this.model };
    ctx.meter.record({ unit: 'TOKENS_IN', quantity: usage.inputTokens, metadata });
    ctx.meter.record({ unit: 'TOKENS_OUT', quantity: usage.outputTokens, metadata });
  }

  private async call(
    contents: { role: string; parts: { text: string }[] }[],
    opts: { system?: string; maxOutputTokens: number; json?: boolean; responseSchema?: unknown },
  ): Promise<GeminiResponse> {
    if (!this.apiKey) throw new Error('Gemini adapter has no API key');

    // Two attempts, because `thinkingConfig` is not portable across model
    // generations: Gemini 3 renamed `thinkingBudget` to `thinkingLevel` and
    // rejects the old numeric form with 400 INVALID_ARGUMENT, while older
    // models reject the new one. We ask for minimal thinking, and on a 400 that
    // names the field we repeat the call without it rather than failing over to
    // another provider for what is a request-shape quibble.
    const attempt = async (withThinking: boolean) => {
      try {
        return await this.post(contents, opts, withThinking);
      } catch (e) {
        if (withThinking && /thinking/i.test(message(e))) return this.post(contents, opts, false);
        throw e;
      }
    };

    try {
      return await attempt(true);
    } catch (e) {
      // One retry, and only for the errors that mean "ask again shortly".
      // Free-tier capacity fluctuates, and without this a momentary spike walks
      // the chain down to the mock adapter — which for question drafting means
      // handing an author "[mock] prompt" instead of saying the service is busy.
      if (!isTransient(e)) throw e;
      await new Promise((r) => setTimeout(r, 1200));
      return attempt(true);
    }
  }

  private async post(
    contents: { role: string; parts: { text: string }[] }[],
    opts: { system?: string; maxOutputTokens: number; json?: boolean; responseSchema?: unknown },
    withThinkingConfig: boolean,
  ): Promise<GeminiResponse> {

    // The registry applies its own per-call timeout, but an adapter that can
    // hang forever still ties up a connection until then.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), this.timeoutMs);

    try {
      const res = await fetch(`${this.baseUrl}/models/${this.model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey },
        signal: abort.signal,
        body: JSON.stringify({
          contents,
          ...(opts.system ? { systemInstruction: { parts: [{ text: opts.system }] } } : {}),
          generationConfig: {
            // Low, because everything this model does here is analytical:
            // drafting a question from supplied material, or proposing a mark.
            temperature: 0.1,
            // Generous headroom AND a floor. Gemini bills its own reasoning
            // against this budget, so a small request is spent entirely on
            // thinking and comes back with `text: ""` and zero output tokens —
            // observed on a 20-token ask (AI.md §7). Multiplying alone is not
            // enough when the multiplicand is small.
            maxOutputTokens: Math.max(opts.maxOutputTokens * 4, 2048),
            // Minimal reasoning: these are extraction and judgement tasks
            // against supplied material, not problems needing deliberation.
            ...(withThinkingConfig ? { thinkingConfig: { thinkingLevel: 'low' } } : {}),
            ...(opts.json ? { responseMimeType: 'application/json' } : {}),
            ...(opts.responseSchema ? { responseSchema: opts.responseSchema } : {}),
          },
        }),
      });

      const body = (await res.json()) as GeminiResponse;
      if (!res.ok || body.error) {
        throw new Error(body.error?.message ?? `Gemini responded ${res.status}`);
      }
      return body;
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * The subset of JSON Schema Gemini's `responseSchema` actually accepts.
 *
 * Anything outside this list fails the whole request with
 * `400 Request contains an invalid argument` — an error that says nothing about
 * which key offended, so it reads like a bad prompt rather than a bad schema.
 * `z.toJSONSchema` faithfully emits `minLength`, `maxLength`, `minimum` and
 * `maximum` from ordinary Zod constraints, and every one of them is rejected.
 */
const GEMINI_SCHEMA_KEYS = new Set([
  'type',
  'format',
  'description',
  'nullable',
  'enum',
  'items',
  'properties',
  'required',
  'minItems',
  'maxItems',
  'propertyOrdering',
  'anyOf',
]);

/**
 * A Zod schema as the schema Gemini can generate against.
 *
 * Dropping the unsupported constraints costs nothing: they still hold, because
 * the response is validated with `safeParse` against the original Zod schema
 * afterwards. The model is simply guided by the shape rather than the bounds.
 *
 * Returns undefined if conversion fails: a schema we cannot express is a reason
 * to fall back to prompt-only JSON mode, not a reason to fail the call.
 */
export function toGeminiSchema(schema: unknown): unknown {
  try {
    return prune(z.toJSONSchema(schema as z.ZodType, { io: 'output' }));
  } catch {
    return undefined;
  }
}

function prune(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(prune);
  if (node === null || typeof node !== 'object') return node;

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (!GEMINI_SCHEMA_KEYS.has(key)) continue;

    // `properties` is a map of names to schemas, so its keys are user data and
    // must not be filtered against the allowlist — only its values are schemas.
    out[key] =
      key === 'properties' && value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, prune(v)]))
        : prune(value);
  }
  return out;
}

function toGeminiContents(messages: { role: string; content: string }[]) {
  // Gemini names the assistant turn "model"; everything else is "user".
  return messages.map((m) => ({
    role: m.role === 'assistant' || m.role === 'model' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));
}

/**
 * Models fence JSON even when told not to. Stripping it is cheaper than
 * failing a whole grading run on three backticks.
 */
export function stripFence(text: string): string {
  return text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Overload and rate limiting — worth one more go. A 403 or a 400 is not. */
function isTransient(e: unknown): boolean {
  return /high demand|overload|rate limit|quota|unavailable|try again|timed out|aborted|50\d/i.test(
    message(e),
  );
}
