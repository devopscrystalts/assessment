import { createHash } from 'node:crypto';
import type {
  FrameAnalysis,
  LlmProvider,
  ProviderContext,
  SttProvider,
  TtsProvider,
  VisionProctorProvider,
  VoiceAgentProvider,
  VoiceAgentResult,
  VoiceAgentSession,
} from '../contracts';

/**
 * Mock adapters.
 *
 * These make the entire application runnable with no AI credentials and no
 * spend, which is what lets Phases 1-2 be built and tested before a single AWS
 * key exists. They are also the reference implementation every real adapter is
 * checked against by the shared contract test suite.
 *
 * Outputs are DETERMINISTIC — derived from a hash of the input rather than
 * random. A mock that returns random scores makes tests flaky and hides real
 * bugs behind "it passed last time".
 */

/** Stable pseudo-random in [0,1) derived from a string. */
function seeded(input: string): number {
  const hash = createHash('sha256').update(input).digest();
  return hash.readUInt32BE(0) / 0xffffffff;
}

function seededInt(input: string, min: number, max: number): number {
  return min + Math.floor(seeded(input) * (max - min + 1));
}

const baseCapabilities = {
  streaming: false,
  languages: ['en-IN', 'en-US', 'hi-IN'],
  regions: ['local'],
};

abstract class MockBase {
  readonly requiresCredentials = false;
  private latencyMs = 0;

  async init(config: Record<string, unknown>): Promise<void> {
    // Optional artificial latency, so timeout and fallback behaviour can be
    // exercised locally without breaking anything.
    this.latencyMs = Number(config.simulatedLatencyMs ?? 0);
  }

  protected async delay(): Promise<void> {
    if (this.latencyMs > 0) await new Promise((r) => setTimeout(r, this.latencyMs));
  }

  async healthCheck(): Promise<{ ok: boolean; latencyMs: number }> {
    return { ok: true, latencyMs: 0 };
  }

  async dispose(): Promise<void> {
    /* nothing to release */
  }
}

// ─── STT ────────────────────────────────────────────────────────────────────

export class MockSttProvider extends MockBase implements SttProvider {
  readonly kind = 'STT' as const;
  readonly adapterKey = 'mock';
  readonly capabilities = { ...baseCapabilities, streaming: true };

  async transcribeBatch(
    input: { audio: Buffer | string; mimeType: string; language?: string; diarize?: boolean },
    ctx: ProviderContext,
  ) {
    await this.delay();
    const key = typeof input.audio === 'string' ? input.audio : `buf:${input.audio.length}`;
    const durationSec = seededInt(key, 20, 90);

    const sentences = [
      'The candidate explains the approach clearly and references a real implementation.',
      'They describe the trade-offs and acknowledge the limits of the chosen design.',
      'The answer closes with a concrete example from a prior engagement.',
    ];

    let cursor = 0;
    const segments = sentences.map((text) => {
      const startMs = cursor;
      const endMs = startMs + Math.round((durationSec * 1000) / sentences.length);
      cursor = endMs;
      return {
        text,
        startMs,
        endMs,
        isFinal: true,
        confidence: 0.9,
        // Diarisation always reports one speaker here. A mock that invented a
        // second voice would fire spurious SECOND_VOICE proctoring events.
        ...(input.diarize ? { speakerId: 'spk_0' } : {}),
        words: text.split(' ').map((word, w) => ({
          word,
          startMs: startMs + w * 120,
          endMs: startMs + w * 120 + 110,
          confidence: 0.9,
        })),
      };
    });

    ctx.meter.record({ unit: 'AUDIO_SECONDS', quantity: durationSec, metadata: { adapter: 'mock' } });

    return { segments, fullText: sentences.join(' '), durationSec };
  }
}

// ─── TTS ────────────────────────────────────────────────────────────────────

export class MockTtsProvider extends MockBase implements TtsProvider {
  readonly kind = 'TTS' as const;
  readonly adapterKey = 'mock';
  readonly capabilities = baseCapabilities;

  async synthesize(input: { text: string; voiceId?: string }, ctx: ProviderContext) {
    await this.delay();
    // A minimal valid silent WAV, so the browser's <audio> element can load it
    // and the whole viva flow is exercisable end to end without a real voice.
    const audio = silentWav(1);
    ctx.meter.record({
      unit: 'CHARACTERS',
      quantity: input.text.length,
      metadata: { adapter: 'mock', voiceId: input.voiceId ?? 'mock-voice' },
    });
    return { audio, mimeType: 'audio/wav', durationSec: 1 };
  }

  async listVoices() {
    return [
      { id: 'mock-voice-female', name: 'Mock Female (en-IN)', language: 'en-IN', gender: 'female' },
      { id: 'mock-voice-male', name: 'Mock Male (en-IN)', language: 'en-IN', gender: 'male' },
    ];
  }
}

/** 8 kHz mono 16-bit silence — the smallest thing a browser will accept. */
function silentWav(seconds: number): Buffer {
  const sampleRate = 8000;
  const samples = sampleRate * seconds;
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples * 2, 40);
  return buf;
}

// ─── LLM ────────────────────────────────────────────────────────────────────

export class MockLlmProvider extends MockBase implements LlmProvider {
  readonly kind = 'LLM' as const;
  readonly adapterKey = 'mock';
  readonly capabilities = { ...baseCapabilities, streaming: true };

  async complete(
    input: { system?: string; messages: { role: string; content: string }[] },
    ctx: ProviderContext,
  ) {
    await this.delay();
    const last = input.messages.at(-1)?.content ?? '';
    const text = `[mock-llm] ${last.slice(0, 160)}`;
    const usage = { inputTokens: estimateTokens(last), outputTokens: estimateTokens(text) };
    this.meterTokens(ctx, usage);
    return { text, usage, finishReason: 'stop' };
  }

  /**
   * Returns a deterministic value that satisfies the caller's Zod schema.
   *
   * Built by walking the schema and filling each field, rather than returning a
   * fixed object — so adding a field to a grading schema does not silently
   * break every test with a validation error.
   */
  async completeStructured<T>(
    input: { system?: string; messages: { role: string; content: string }[]; schema: unknown },
    ctx: ProviderContext,
  ): Promise<{ data: T; usage: { inputTokens: number; outputTokens: number } }> {
    await this.delay();
    const prompt = input.messages.map((m) => m.content).join('\n');

    const schema = input.schema as {
      safeParse: (v: unknown) => { success: boolean; data?: T };
      _def?: unknown;
    };

    const candidate = buildFromSchema(input.schema, prompt);
    const parsed = schema.safeParse(candidate);

    const usage = {
      inputTokens: estimateTokens(prompt),
      outputTokens: 64,
    };
    this.meterTokens(ctx, usage);

    if (!parsed.success) {
      throw new Error(
        'Mock LLM could not satisfy the requested schema. Extend buildFromSchema() ' +
          'in server/src/providers/adapters/mock.ts to cover the new shape.',
      );
    }
    return { data: parsed.data as T, usage };
  }

  private meterTokens(ctx: ProviderContext, usage: { inputTokens: number; outputTokens: number }) {
    ctx.meter.record({ unit: 'TOKENS_IN', quantity: usage.inputTokens, metadata: { adapter: 'mock' } });
    ctx.meter.record({ unit: 'TOKENS_OUT', quantity: usage.outputTokens, metadata: { adapter: 'mock' } });
  }
}

/** Rough token estimate. Good enough for a mock's usage accounting. */
function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * A Zod 4 refinement, as stored on `_def.checks`. The public surface exposes
 * nothing useful here — `Object.keys(check)` is empty — so the constraint has
 * to be read off the internal `_zod.def`. Verified against zod 4.4.3.
 */
interface ZodCheckDef {
  check: string;
  value?: number;
  inclusive?: boolean;
  minimum?: number;
  maximum?: number;
  /** `length_equals` carries its size here, NOT in `minimum`. Verified 4.4.3. */
  length?: number;
  format?: string;
}

function readChecks(def: unknown): ZodCheckDef[] {
  const checks = (def as { checks?: unknown[] } | undefined)?.checks;
  if (!Array.isArray(checks)) return [];
  return checks
    .map((c) => (c as { _zod?: { def?: ZodCheckDef }; def?: ZodCheckDef })?._zod?.def ?? (c as { def?: ZodCheckDef })?.def)
    .filter((d): d is ZodCheckDef => Boolean(d));
}

/** Numeric bounds a mocked value must land inside to survive `safeParse`. */
function numericRange(def: unknown): { min: number; max: number; int: boolean } {
  // Defaults are mid-range so a mocked grade never reads as a suspicious 0 or 100.
  let min = 60;
  let max = 85;
  let sawLower = false;
  let sawUpper = false;
  // `z.int()` records its integer constraint as a format, not a check.
  let int = (def as { format?: string } | undefined)?.format === 'safeint';

  for (const c of readChecks(def)) {
    if (c.check === 'greater_than' && typeof c.value === 'number') {
      min = c.inclusive ? c.value : c.value + 1;
      sawLower = true;
    } else if (c.check === 'less_than' && typeof c.value === 'number') {
      max = c.inclusive ? c.value : c.value - 1;
      sawUpper = true;
    } else if (c.check === 'number_format') {
      if (c.format === 'safeint' || c.format === 'int32') int = true;
    } else if (c.check === 'multiple_of') {
      int = true;
    }
  }

  // A schema bounded on one side only still has to respect that side: an
  // unbounded `.max(5)` must not keep the default floor of 60.
  if (sawUpper && !sawLower) min = Math.min(min, max);
  if (sawLower && !sawUpper) max = Math.max(max, min);
  if (min > max) min = max;
  return { min, max, int };
}

/** A string that satisfies the schema's length and format constraints. */
function buildString(def: unknown, seed: string): string {
  const label = seed.split(':').pop() ?? 'value';
  let min = 0;
  let max = Number.POSITIVE_INFINITY;
  let format: string | undefined = (def as { format?: string } | undefined)?.format;

  for (const c of readChecks(def)) {
    if (c.check === 'min_length' && typeof c.minimum === 'number') min = c.minimum;
    else if (c.check === 'max_length' && typeof c.maximum === 'number') max = c.maximum;
    else if (c.check === 'length_equals' && typeof c.length === 'number') {
      min = c.length;
      max = c.length;
    } else if (c.check === 'string_format' && c.format) format = c.format;
  }

  // Formats have to be produced exactly; padding or truncating one breaks it.
  switch (format) {
    case 'uuid':
    case 'guid': {
      const h = createHash('sha256').update(seed).digest('hex');
      // Version 4 / variant 8 nibbles pinned so it passes a strict UUID check.
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
    }
    case 'email':
      return `mock.${seededInt(seed, 1000, 9999)}@example.com`;
    case 'url':
      return `https://example.com/${label}`;
    case 'datetime':
    case 'date':
    case 'iso_datetime':
      return new Date(0).toISOString();
    default:
      break;
  }

  let out = `[mock] ${label}`;
  if (out.length > max) out = out.slice(0, max);
  // Pad deterministically rather than with spaces, which `.trim()`-style
  // refinements would reject.
  while (out.length < min) out += `-${label}`;
  if (out.length > max) out = out.slice(0, max);
  return out;
}

/**
 * Produce a value matching a Zod schema, deterministically from `seed`.
 *
 * Reads Zod 4's `_def.type` (the `_def.typeName` of Zod 3 is gone), and — the
 * part that actually matters for grading — honours the range and format checks
 * on the leaves. A mock that returns 72 for a `z.number().max(5)` score fails
 * `safeParse` and takes the whole grading path down with it.
 */
function buildFromSchema(schema: unknown, seed: string): unknown {
  const def = (schema as { _def?: Record<string, unknown> })?._def;
  const typeName =
    (def?.typeName as string | undefined) ??
    (def?.type as string | undefined) ??
    (schema as { type?: string })?.type;

  switch (typeName) {
    case 'ZodObject':
    case 'object': {
      const shape =
        typeof (schema as { shape?: unknown }).shape === 'function'
          ? ((schema as { shape: () => Record<string, unknown> }).shape())
          : ((schema as { shape?: Record<string, unknown> }).shape ??
            (def?.shape as Record<string, unknown> | undefined) ??
            {});
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(shape)) {
        out[key] = buildFromSchema(child, `${seed}:${key}`);
      }
      return out;
    }
    case 'ZodArray':
    case 'array': {
      const element = (schema as { element?: unknown }).element ?? def?.element ?? def?.type;
      // Honour the length constraints, rather than always returning one item.
      // `z.array(z.string()).length(4)` is exactly the shape a question-drafting
      // schema uses for MCQ options, and a one-element array fails it — which
      // surfaced as the whole provider chain reporting failure.
      let count = 1;
      let max = Number.POSITIVE_INFINITY;
      for (const c of readChecks(def)) {
        if (c.check === 'min_length' && typeof c.minimum === 'number') count = Math.max(count, c.minimum);
        else if (c.check === 'max_length' && typeof c.maximum === 'number') max = c.maximum;
        else if (c.check === 'length_equals' && typeof c.length === 'number') {
          count = c.length;
          max = c.length;
        }
      }
      if (count > max) count = max;
      return Array.from({ length: Math.max(0, count) }, (_, i) =>
        buildFromSchema(element, `${seed}:${i}`),
      );
    }
    case 'ZodString':
    case 'string':
      return buildString(def, seed);
    case 'ZodNumber':
    case 'number': {
      const { min, max, int } = numericRange(def);
      if (int) return seededInt(seed, Math.ceil(min), Math.floor(max));
      return min + seeded(seed) * (max - min);
    }
    case 'ZodBoolean':
    case 'boolean':
      return seeded(seed) > 0.35;
    case 'ZodLiteral':
    case 'literal': {
      // Zod 4 stores literals as an array; Zod 3 exposed a single `value`.
      const values = (def?.values as unknown[] | undefined) ?? [];
      return values.length > 0 ? values[0] : (schema as { value?: unknown }).value;
    }
    case 'ZodEnum':
    case 'enum': {
      const entries = def?.entries as Record<string, string> | undefined;
      const values =
        (def?.values as readonly string[] | undefined) ??
        (schema as { options?: readonly string[] }).options ??
        (entries ? Object.values(entries) : []);
      const list = [...values];
      return list[seededInt(seed, 0, Math.max(0, list.length - 1))] ?? null;
    }
    case 'ZodUnion':
    case 'union':
    case 'ZodDiscriminatedUnion':
    case 'discriminated_union': {
      const options =
        (def?.options as unknown[] | undefined) ??
        (schema as { options?: unknown[] }).options ??
        [];
      // First branch, not a seeded pick: a discriminated union's branches have
      // different required fields, and a stable choice keeps tests readable.
      return options.length > 0 ? buildFromSchema(options[0], seed) : null;
    }
    case 'ZodRecord':
    case 'record': {
      const valueType = def?.valueType ?? (schema as { valueType?: unknown }).valueType;
      return { mock: buildFromSchema(valueType, `${seed}:mock`) };
    }
    case 'ZodTuple':
    case 'tuple': {
      const items = (def?.items as unknown[] | undefined) ?? [];
      return items.map((item, i) => buildFromSchema(item, `${seed}:${i}`));
    }
    case 'ZodOptional':
    case 'optional':
    case 'ZodNullable':
    case 'nullable':
    case 'ZodDefault':
    case 'default':
    case 'ZodNonOptional':
    case 'nonoptional':
    case 'ZodReadonly':
    case 'readonly': {
      const inner = def?.innerType ?? (schema as { unwrap?: () => unknown }).unwrap?.();
      return inner ? buildFromSchema(inner, seed) : null;
    }
    case 'ZodPipe':
    case 'pipe': {
      // Build for the *input* side; the pipe transforms it on the way out.
      const inner = def?.in ?? def?.out;
      return inner ? buildFromSchema(inner, seed) : null;
    }
    case 'ZodNull':
    case 'null':
      return null;
    default:
      return `[mock] ${seed}`;
  }
}

// ─── Voice agent ────────────────────────────────────────────────────────────

export class MockVoiceAgentProvider extends MockBase implements VoiceAgentProvider {
  readonly kind = 'VOICE_AGENT' as const;
  readonly adapterKey = 'mock';
  readonly capabilities = baseCapabilities;

  private readonly sessions = new Map<
    string,
    { attemptId: string; turns: VoiceAgentResult['transcript']; startedAt: number }
  >();
  private readonly listeners = new Map<string, ((e: never) => void)[]>();

  async startSession(
    input: { attemptId: string; script: { questions: { prompt: string }[] }; maxDurationSec: number },
  ): Promise<VoiceAgentSession> {
    await this.delay();
    const sessionId = `mock-${input.attemptId}`;
    this.sessions.set(sessionId, { attemptId: input.attemptId, turns: [], startedAt: Date.now() });

    return {
      sessionId,
      joinInfo: {
        transport: 'turn-based',
        sessionId,
        firstPrompt: {
          text: input.script.questions[0]?.prompt ?? 'Tell me about your experience.',
          audioUrl: `data:audio/wav;base64,${silentWav(1).toString('base64')}`,
        },
      },
      expiresAt: new Date(Date.now() + input.maxDurationSec * 1000),
    };
  }

  async endSession(sessionId: string, ctx: ProviderContext): Promise<VoiceAgentResult> {
    const session = this.sessions.get(sessionId);
    const durationSec = session ? Math.round((Date.now() - session.startedAt) / 1000) : 0;
    this.sessions.delete(sessionId);

    ctx.meter.record({ unit: 'AUDIO_SECONDS', quantity: durationSec, metadata: { adapter: 'mock' } });

    return {
      transcript: session?.turns ?? [],
      durationSec,
      // Null on purpose: exercises the caller's fallback that derives delivery
      // metrics from word timings when a provider cannot supply them.
      deliveryMetrics: null,
      usage: { inputTokens: 0, outputTokens: 0, audioSeconds: durationSec },
    };
  }

  onEvent(sessionId: string, cb: (e: never) => void): void {
    const list = this.listeners.get(sessionId) ?? [];
    list.push(cb);
    this.listeners.set(sessionId, list);
  }
}

// ─── Vision proctoring ──────────────────────────────────────────────────────

export class MockVisionProctorProvider extends MockBase implements VisionProctorProvider {
  readonly kind = 'VISION_PROCTOR' as const;
  readonly adapterKey = 'mock';
  readonly capabilities = baseCapabilities;

  async enrollFace(input: { userId: string; image: Buffer }, ctx: ProviderContext) {
    await this.delay();
    ctx.meter.record({ unit: 'IMAGES', quantity: 1, metadata: { adapter: 'mock', op: 'enroll' } });
    return {
      // 512-d unit-ish vector derived from the user id, so the same user always
      // enrols to the same embedding and similarity is reproducible.
      embedding: Array.from({ length: 512 }, (_, i) => seeded(`${input.userId}:${i}`) - 0.5),
      quality: 0.95,
      modelVersion: 'mock-v1',
      externalRef: `mock-face-${input.userId}`,
    };
  }

  async analyzeFrame(
    input: { image: Buffer; checks: string[]; referenceExternalRef?: string },
    ctx: ProviderContext,
  ): Promise<FrameAnalysis> {
    await this.delay();
    ctx.meter.record({ unit: 'IMAGES', quantity: 1, metadata: { adapter: 'mock', op: 'analyze' } });

    // Always the compliant case. A mock that randomly reported mismatches or
    // extra faces would generate false integrity violations against real
    // candidates during development.
    return {
      faceCount: 1,
      ...(input.checks.includes('IDENTITY')
        ? { identity: { similarity: 0.94, matched: true, threshold: 0.8 } }
        : {}),
      ...(input.checks.includes('HEAD_POSE') ? { headPose: { yaw: 2, pitch: -1, roll: 0 } } : {}),
      ...(input.checks.includes('GAZE')
        ? { gaze: { x: 0.5, y: 0.5, isLookingAtScreen: true } }
        : {}),
      ...(input.checks.includes('LIVENESS') ? { liveness: { score: 0.97, isLive: true } } : {}),
      processingMs: 5,
    };
  }

  async analyzeAudioWindow(_input: { audio: Buffer; sampleRate: number }, ctx: ProviderContext) {
    ctx.meter.record({ unit: 'REQUESTS', quantity: 1, metadata: { adapter: 'mock' } });
    return {
      speakerCount: 1,
      decibels: -30,
      backgroundNoiseLevel: 0.1,
      secondVoiceDetected: false,
    };
  }
}
