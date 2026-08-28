import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { GeminiLlmProvider, stripFence, toGeminiSchema } from './gemini';
import { z } from 'zod';

/**
 * The adapter is tested against a stubbed `fetch` rather than the real API: a
 * test that needs a key and a network is a test nobody runs. What matters here
 * is the shape of what we send and how we behave when the response is not what
 * we hoped — both of which are exactly what bit other teams (AI.md §7).
 */

const meter = { record: vi.fn(), flush: vi.fn() };
const ctx = { meter } as unknown as Parameters<GeminiLlmProvider['complete']>[1];

function reply(body: unknown, ok = true) {
  return vi.fn().mockResolvedValue({ ok, status: ok ? 200 : 400, json: async () => body });
}

const textResponse = {
  candidates: [{ content: { parts: [{ text: 'hello' }] }, finishReason: 'STOP' }],
  usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 4 },
};

let provider: GeminiLlmProvider;

beforeEach(async () => {
  vi.clearAllMocks();
  provider = new GeminiLlmProvider();
  await provider.init({}, { apiKey: 'test-key' });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('init', () => {
  it('treats a blank model as absent rather than sending an empty name', async () => {
    // `??` would let "" through and the request goes out with no model, which
    // the API answers 404 — reading like a wrong model, not a missing one.
    const fetchMock = reply(textResponse);
    vi.stubGlobal('fetch', fetchMock);

    const p = new GeminiLlmProvider();
    await p.init({ model: '   ' }, { apiKey: 'k' });
    await p.complete({ messages: [{ role: 'user', content: 'hi' }] }, ctx);

    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('gemini-flash-latest');
  });

  it('uses a model a config row does name', async () => {
    const fetchMock = reply(textResponse);
    vi.stubGlobal('fetch', fetchMock);

    const p = new GeminiLlmProvider();
    await p.init({ model: 'gemini-flash-lite-latest' }, { apiKey: 'k' });
    await p.complete({ messages: [{ role: 'user', content: 'hi' }] }, ctx);

    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('gemini-flash-lite-latest');
  });

  it('refuses to call without a key rather than sending an unauthenticated request', async () => {
    const p = new GeminiLlmProvider();
    await p.init({}, {});
    await expect(p.complete({ messages: [{ role: 'user', content: 'hi' }] }, ctx)).rejects.toThrow(
      /no API key/i,
    );
  });
});

describe('complete', () => {
  it('maps the assistant turn to Gemini’s "model" role', async () => {
    const fetchMock = reply(textResponse);
    vi.stubGlobal('fetch', fetchMock);

    await provider.complete(
      {
        messages: [
          { role: 'user', content: 'q' },
          { role: 'assistant', content: 'a' },
        ],
      },
      ctx,
    );

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.contents.map((c: { role: string }) => c.role)).toEqual(['user', 'model']);
  });

  it('asks for more output budget than it wants back', async () => {
    // Gemini bills its own reasoning against maxOutputTokens, so asking for the
    // answer length returns the thinking instead of the answer.
    const fetchMock = reply(textResponse);
    vi.stubGlobal('fetch', fetchMock);

    await provider.complete({ messages: [{ role: 'user', content: 'q' }], maxTokens: 100 }, ctx);

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.generationConfig.maxOutputTokens).toBeGreaterThan(100);
  });

  it('meters both token directions', async () => {
    vi.stubGlobal('fetch', reply(textResponse));
    await provider.complete({ messages: [{ role: 'user', content: 'q' }] }, ctx);

    expect(meter.record).toHaveBeenCalledWith(
      expect.objectContaining({ unit: 'TOKENS_IN', quantity: 12 }),
    );
    expect(meter.record).toHaveBeenCalledWith(
      expect.objectContaining({ unit: 'TOKENS_OUT', quantity: 4 }),
    );
  });

  it('surfaces the provider’s own error message', async () => {
    vi.stubGlobal('fetch', reply({ error: { message: 'API key not valid' } }, false));
    await expect(provider.complete({ messages: [{ role: 'user', content: 'q' }] }, ctx)).rejects.toThrow(
      /API key not valid/,
    );
  });
});

describe('completeStructured', () => {
  const schema = z.object({ score: z.number().int(), reason: z.string() });

  it('parses a fenced JSON reply', async () => {
    // Models fence JSON even when told not to.
    vi.stubGlobal(
      'fetch',
      reply({
        candidates: [{ content: { parts: [{ text: '```json\n{"score":4,"reason":"ok"}\n```' }] } }],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 9 },
      }),
    );

    const out = await provider.completeStructured({ messages: [{ role: 'user', content: 'q' }], schema }, ctx);
    expect(out.data).toEqual({ score: 4, reason: 'ok' });
  });

  it('requests JSON mode', async () => {
    const fetchMock = reply({
      candidates: [{ content: { parts: [{ text: '{"score":1,"reason":"x"}' }] } }],
      usageMetadata: {},
    });
    vi.stubGlobal('fetch', fetchMock);

    await provider.completeStructured({ messages: [{ role: 'user', content: 'q' }], schema }, ctx);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.generationConfig.responseMimeType).toBe('application/json');
  });

  it('rejects a reply that does not match the schema', async () => {
    vi.stubGlobal(
      'fetch',
      reply({
        candidates: [{ content: { parts: [{ text: '{"score":"four","reason":"ok"}' }] } }],
        usageMetadata: {},
      }),
    );

    await expect(
      provider.completeStructured({ messages: [{ role: 'user', content: 'q' }], schema }, ctx),
    ).rejects.toThrow(/does not match/i);
  });

  it('still meters a reply it then rejects', async () => {
    // The tokens were spent whether or not the answer was usable.
    vi.stubGlobal(
      'fetch',
      reply({
        candidates: [{ content: { parts: [{ text: '{"nope":true}' }] } }],
        usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3 },
      }),
    );

    await expect(
      provider.completeStructured({ messages: [{ role: 'user', content: 'q' }], schema }, ctx),
    ).rejects.toThrow();
    expect(meter.record).toHaveBeenCalledWith(
      expect.objectContaining({ unit: 'TOKENS_IN', quantity: 7 }),
    );
  });
});

describe('healthCheck', () => {
  it('fails clearly when no key is configured', async () => {
    const p = new GeminiLlmProvider();
    await p.init({}, {});
    expect(await p.healthCheck()).toMatchObject({ ok: false, error: expect.stringMatching(/key/i) });
  });

  it('calls generateContent, not the model list', async () => {
    // The list endpoint advertises models a key cannot actually use, so a green
    // check there would mean nothing.
    const fetchMock = reply(textResponse);
    vi.stubGlobal('fetch', fetchMock);

    const result = await provider.healthCheck();
    expect(result.ok).toBe(true);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(':generateContent');
  });
});

describe('stripFence', () => {
  it('leaves unfenced JSON alone', () => {
    expect(stripFence('{"a":1}')).toBe('{"a":1}');
  });
  it('removes a json fence', () => {
    expect(stripFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
  });
  it('removes a bare fence', () => {
    expect(stripFence('```\n{"a":1}\n```')).toBe('{"a":1}');
  });
});

describe('toGeminiSchema', () => {
  /**
   * Gemini answers an unsupported schema key with
   * `400 Request contains an invalid argument` and names nothing — so this
   * conversion is the difference between working structured output and an
   * error that looks like a bad prompt.
   */
  it('drops the length and range constraints Gemini rejects', () => {
    const schema = z.object({
      prompt: z.string().min(10).max(200),
      marks: z.number().int().min(1).max(20),
    });
    const out = JSON.stringify(toGeminiSchema(schema));

    expect(out).not.toMatch(/minLength|maxLength|minimum|maximum|exclusive/);
    expect(out).not.toMatch(/\$schema|additionalProperties/);
  });

  it('keeps the shape the model needs to generate against', () => {
    const schema = z.object({
      questions: z.array(z.object({ prompt: z.string(), marks: z.number().int() })).min(2).max(2),
    });
    const out = toGeminiSchema(schema) as Record<string, unknown>;
    const props = out.properties as Record<string, Record<string, unknown>>;

    expect(out.type).toBe('object');
    expect(out.required).toEqual(['questions']);
    expect(props.questions?.type).toBe('array');
    // Item counts ARE supported, and they are what makes "exactly two" hold.
    expect(props.questions?.minItems).toBe(2);
    expect(props.questions?.maxItems).toBe(2);
  });

  it('keeps enum values, which constrain the answer usefully', () => {
    const schema = z.object({ type: z.enum(['MCQ_SINGLE', 'TRUE_FALSE']) });
    const out = JSON.stringify(toGeminiSchema(schema));
    expect(out).toContain('MCQ_SINGLE');
  });

  it('does not filter property names against the allowlist', () => {
    // `properties` maps user-chosen names to schemas. Treating those names as
    // schema keywords would delete any field not called "type" or "items".
    const schema = z.object({ items: z.string(), format: z.string(), banana: z.string() });
    const props = (toGeminiSchema(schema) as { properties: Record<string, unknown> }).properties;
    expect(Object.keys(props).sort()).toEqual(['banana', 'format', 'items']);
  });
});
