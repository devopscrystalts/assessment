import { z } from 'zod';
import type { LlmProvider, ProviderContext } from '../contracts';

/**
 * Groq, over its OpenAI-compatible chat completions API.
 *
 * No vendor SDK, for the same reasons as the Gemini adapter: one POST with a
 * JSON body does not justify a second HTTP client, a second retry policy and a
 * second thing to patch.
 *
 * It exists to make the fallback chain real rather than theoretical. With only
 * one credentialled adapter registered, "switching provider is a database row"
 * is a claim; with two, a Gemini outage is demonstrably a Groq answer instead
 * of a mock one. Its free allowance is also the most generous of the options
 * that need no card, which makes it the sensible second rung rather than a
 * token gesture.
 *
 * Nothing here decides anything. It drafts and it suggests; a person accepts or
 * overrules. AI.md §1.
 */

interface GroqChoice {
  message?: { content?: string };
  finish_reason?: string;
}

interface GroqResponse {
  choices?: GroqChoice[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string; type?: string; code?: string };
}

export class GroqLlmProvider implements LlmProvider {
  readonly kind = 'LLM' as const;
  readonly adapterKey = 'groq';
  readonly requiresCredentials = true;
  readonly capabilities = {
    streaming: false,
    languages: ['en-IN', 'en-US', 'hi-IN'],
    // Groq does not offer a India region. That is a real constraint on what may
    // be sent, not a detail: AI.md keeps a trainee's own words out of a
    // third-party model, and this adapter is for drafting from supplied
    // material rather than for grading somebody's answer.
    regions: ['global'],
  };

  private apiKey = '';
  /**
   * A current production model, not a pinned dated one. Groq retires model ids
   * on a rolling basis and answers a retired one with a 404 that reads like a
   * bad request — the same trap the Gemini adapter documents. Override per
   * deployment with a `model` key in the provider config row.
   */
  private model = 'llama-3.3-70b-versatile';
  private baseUrl = 'https://api.groq.com/openai/v1';
  private timeoutMs = 45_000;

  async init(config: Record<string, unknown>, secrets: Record<string, unknown>): Promise<void> {
    const key = secrets.apiKey ?? secrets.AI_API_KEY;
    this.apiKey = typeof key === 'string' ? key : '';

    // Blank strings are not values: a config row with `model: ""` would send an
    // empty model name and get a 404 that looks like the wrong model rather
    // than a missing one.
    const model = config.model;
    if (typeof model === 'string' && model.trim() !== '') this.model = model.trim();

    const baseUrl = config.baseUrl;
    // Deliberately overridable. Several vendors — Together, Fireworks, a local
    // llama.cpp or Ollama server — speak this exact wire format, so a
    // deployment can point this adapter at one without new code.
    if (typeof baseUrl === 'string' && baseUrl.trim() !== '') {
      this.baseUrl = baseUrl.trim().replace(/\/+$/, '');
    }

    const timeout = Number(config.timeoutMs);
    if (Number.isFinite(timeout) && timeout > 0) this.timeoutMs = timeout;
  }

  async healthCheck(): Promise<{ ok: boolean; latencyMs?: number; error?: string }> {
    if (!this.apiKey) return { ok: false, error: 'No API key configured' };
    const started = Date.now();
    try {
      // A real completion, not the model list. A list endpoint advertises models
      // a given key may not be entitled to use, so a green check there would
      // mean nothing.
      await this.post([{ role: 'user', content: 'ping' }], { maxTokens: 1 });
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
    const res = await this.call(toGroqMessages(input.system, input.messages), {
      maxTokens: input.maxTokens ?? 1024,
    });

    const usage = readUsage(res);
    this.meter(ctx, usage);

    return {
      text: res.choices?.[0]?.message?.content ?? '',
      usage,
      finishReason: res.choices?.[0]?.finish_reason ?? 'stop',
    };
  }

  /**
   * Structured output, constrained by the caller's Zod schema.
   *
   * Groq supports OpenAI's `json_schema` response format, which constrains
   * generation rather than merely requesting JSON — the same distinction that
   * turned the Gemini path from unreliable to reliable. The result is still
   * validated with `safeParse`: a model told to follow a schema follows it
   * almost always, and "almost always" is not a contract.
   */
  async completeStructured<T>(
    input: {
      system?: string;
      messages: { role: string; content: string }[];
      schema: unknown;
      maxTokens?: number;
    },
    ctx: ProviderContext,
  ): Promise<{ data: T; usage: { inputTokens: number; outputTokens: number } }> {
    const jsonSchema = toOpenAiSchema(input.schema);

    const res = await this.call(toGroqMessages(input.system, input.messages), {
      maxTokens: input.maxTokens ?? 2048,
      // Falls back to plain JSON mode when the schema cannot be expressed. A
      // schema we cannot convert is a reason to ask less precisely, not a
      // reason to fail the call.
      responseFormat: jsonSchema
        ? { type: 'json_schema', json_schema: { name: 'response', strict: true, schema: jsonSchema } }
        : { type: 'json_object' },
    });

    const usage = readUsage(res);
    // Metered before the parse can throw: a malformed response still consumed
    // tokens, and an unmetered call is an invisible cost.
    this.meter(ctx, usage);

    const raw = res.choices?.[0]?.message?.content ?? '';
    const schema = input.schema as { safeParse: (v: unknown) => { success: boolean; data?: T } };
    const parsed = schema.safeParse(JSON.parse(stripFence(raw)));
    if (!parsed.success) {
      throw new Error('Groq returned JSON that does not match the requested schema.');
    }
    return { data: parsed.data as T, usage };
  }

  private meter(ctx: ProviderContext, usage: { inputTokens: number; outputTokens: number }) {
    const metadata = { adapter: this.adapterKey, model: this.model };
    ctx.meter.record({ unit: 'TOKENS_IN', quantity: usage.inputTokens, metadata });
    ctx.meter.record({ unit: 'TOKENS_OUT', quantity: usage.outputTokens, metadata });
  }

  private async call(
    messages: { role: string; content: string }[],
    opts: { maxTokens: number; responseFormat?: unknown },
  ): Promise<GroqResponse> {
    try {
      return await this.post(messages, opts);
    } catch (e) {
      // One retry, and only for the errors that mean "ask again shortly". A free
      // tier is rate limited per minute as well as per day, so a burst of
      // drafting hits 429 routinely — without this the chain walks down to the
      // mock adapter and hands an author "[mock] prompt".
      if (!isTransient(e)) throw e;
      await new Promise((r) => setTimeout(r, 1200));
      return this.post(messages, opts);
    }
  }

  private async post(
    messages: { role: string; content: string }[],
    opts: { maxTokens: number; responseFormat?: unknown },
  ): Promise<GroqResponse> {
    if (!this.apiKey) throw new Error('Groq adapter has no API key');

    // The registry applies its own per-call timeout, but an adapter that can
    // hang forever still ties up a connection until then.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), this.timeoutMs);

    try {
      const res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        signal: abort.signal,
        body: JSON.stringify({
          model: this.model,
          messages,
          // Low, because everything asked of this model is analytical: drafting
          // a question from supplied material, or proposing a mark.
          temperature: 0.1,
          max_tokens: opts.maxTokens,
          ...(opts.responseFormat ? { response_format: opts.responseFormat } : {}),
        }),
      });

      const body = (await res.json().catch(() => ({}))) as GroqResponse;
      if (!res.ok || body.error) {
        // The status is included because Groq's message alone often omits it,
        // and `isTransient` below reads the text to decide whether to retry.
        throw new Error(body.error?.message ?? `Groq responded ${res.status}`);
      }
      return body;
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * A Zod schema as an OpenAI-style `json_schema`.
 *
 * Strict mode requires `additionalProperties: false` on every object and every
 * property listed in `required` — including the optional ones, which strict
 * mode expects to be expressed as nullable instead. Zod emits neither, so both
 * are applied here.
 *
 * Returns undefined when conversion fails: a schema we cannot express is a
 * reason to fall back to plain JSON mode, not a reason to fail the call.
 */
export function toOpenAiSchema(schema: unknown): unknown {
  try {
    return tighten(z.toJSONSchema(schema as z.ZodType, { io: 'output' }));
  } catch {
    return undefined;
  }
}

function tighten(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(tighten);
  if (node === null || typeof node !== 'object') return node;

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    // `properties` keys are user-chosen names, not schema keywords: recurse into
    // the values and leave the names alone.
    out[key] =
      key === 'properties' && value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, tighten(v)]))
        : tighten(value);
  }

  if (out.type === 'object' && out.properties && typeof out.properties === 'object') {
    out.additionalProperties = false;
    // Strict mode rejects a schema whose `required` omits any declared property.
    out.required = Object.keys(out.properties as Record<string, unknown>);
  }
  return out;
}

function toGroqMessages(system: string | undefined, messages: { role: string; content: string }[]) {
  // OpenAI's wire format carries the system prompt as the first message rather
  // than a separate field.
  const mapped = messages.map((m) => ({
    role: m.role === 'model' ? 'assistant' : m.role === 'assistant' ? 'assistant' : 'user',
    content: m.content,
  }));
  return system ? [{ role: 'system', content: system }, ...mapped] : mapped;
}

function readUsage(res: GroqResponse): { inputTokens: number; outputTokens: number } {
  return {
    inputTokens: res.usage?.prompt_tokens ?? 0,
    outputTokens: res.usage?.completion_tokens ?? 0,
  };
}

/**
 * Models fence JSON even when told not to. Stripping it is cheaper than failing
 * a whole drafting run on three backticks.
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

/** Overload and rate limiting — worth one more go. A 401 or a 400 is not. */
export function isTransient(e: unknown): boolean {
  return /rate limit|rate_limit|overload|capacity|unavailable|try again|timed out|aborted|429|50\d/i.test(
    message(e),
  );
}
