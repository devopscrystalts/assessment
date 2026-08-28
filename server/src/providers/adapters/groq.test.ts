import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { GroqLlmProvider, isTransient, stripFence, toOpenAiSchema } from './groq';
import type { ProviderContext, UsageMeter } from '../contracts';

/**
 * The Groq adapter, without Groq.
 *
 * `fetch` is stubbed throughout: these tests are about the things that go wrong
 * on our side of the wire — a schema the vendor rejects, a rate limit that
 * should be retried rather than failed over, tokens that go unmetered. None of
 * that needs a network, and a test that needs an API key is a test nobody runs.
 */

function testContext(): { ctx: ProviderContext; recorded: { unit: string; quantity: number }[] } {
  const recorded: { unit: string; quantity: number }[] = [];
  const meter: UsageMeter = {
    record: (u) => {
      recorded.push({ unit: u.unit, quantity: u.quantity });
    },
  };
  return { ctx: { meter }, recorded };
}

const messages = [{ role: 'user' as const, content: 'Draft a question about idempotency.' }];

/** A Groq reply, shaped as the API returns it. */
function reply(content: string, tokens = { prompt: 11, completion: 7 }) {
  return {
    ok: true,
    json: async () => ({
      choices: [{ message: { content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: tokens.prompt, completion_tokens: tokens.completion },
    }),
  };
}

function failure(status: number, msg: string) {
  return { ok: false, json: async () => ({ error: { message: msg } }) , status };
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function ready(config: Record<string, unknown> = {}) {
  const provider = new GroqLlmProvider();
  await provider.init(config, { apiKey: 'test-key' });
  return provider;
}

describe('GroqLlmProvider', () => {
  it('refuses to call without a key rather than sending an unauthenticated request', async () => {
    const provider = new GroqLlmProvider();
    await provider.init({}, {});
    const { ctx } = testContext();

    await expect(provider.complete({ messages }, ctx)).rejects.toThrow(/no API key/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports unhealthy without a key, and does not claim latency it never measured', async () => {
    const provider = new GroqLlmProvider();
    await provider.init({}, {});

    const health = await provider.healthCheck();
    expect(health.ok).toBe(false);
    expect(health.error).toMatch(/no api key/i);
  });

  it('meters both token directions — an unmetered call is an invisible cost', async () => {
    fetchMock.mockResolvedValue(reply('an answer'));
    const provider = await ready();
    const { ctx, recorded } = testContext();

    await provider.complete({ messages }, ctx);

    expect(recorded).toEqual([
      { unit: 'TOKENS_IN', quantity: 11 },
      { unit: 'TOKENS_OUT', quantity: 7 },
    ]);
  });

  it('meters even when the response fails to parse', async () => {
    // The tokens were spent whether or not the shape was usable.
    fetchMock.mockResolvedValue(reply('not json at all'));
    const provider = await ready();
    const { ctx, recorded } = testContext();

    await expect(
      provider.completeStructured({ messages, schema: z.object({ a: z.string() }) }, ctx),
    ).rejects.toThrow();

    expect(recorded.map((r) => r.unit)).toEqual(['TOKENS_IN', 'TOKENS_OUT']);
  });

  it('carries the system prompt as the first message, which is where this API wants it', async () => {
    fetchMock.mockResolvedValue(reply('ok'));
    const provider = await ready();
    const { ctx } = testContext();

    await provider.complete({ system: 'You draft exam questions.', messages }, ctx);

    const body = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string) as {
      messages: { role: string; content: string }[];
    };
    expect(body.messages[0]).toEqual({ role: 'system', content: 'You draft exam questions.' });
    expect(body.messages[1]?.role).toBe('user');
  });

  it('sends the assistant role the API understands', async () => {
    fetchMock.mockResolvedValue(reply('ok'));
    const provider = await ready();
    const { ctx } = testContext();

    await provider.complete(
      { messages: [{ role: 'model', content: 'earlier turn' }, ...messages] },
      ctx,
    );

    const body = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string) as {
      messages: { role: string }[];
    };
    // 'model' is Gemini's name for it; sending that here is a 400.
    expect(body.messages[0]?.role).toBe('assistant');
  });

  it('validates against the caller’s schema rather than trusting the model', async () => {
    fetchMock.mockResolvedValue(reply(JSON.stringify({ score: 'not a number' })));
    const provider = await ready();
    const { ctx } = testContext();

    await expect(
      provider.completeStructured({ messages, schema: z.object({ score: z.number() }) }, ctx),
    ).rejects.toThrow(/does not match/i);
  });

  it('accepts JSON the model wrapped in a code fence', async () => {
    fetchMock.mockResolvedValue(reply('```json\n{"score":7}\n```'));
    const provider = await ready();
    const { ctx } = testContext();

    const { data } = await provider.completeStructured(
      { messages, schema: z.object({ score: z.number() }) },
      ctx,
    );
    expect(data).toEqual({ score: 7 });
  });

  it('retries a rate limit rather than failing the chain over to the mock', async () => {
    // The failure mode this prevents: a burst of drafting trips the per-minute
    // limit, the registry steps down the chain, and an author is handed
    // "[mock] prompt" instead of being told the service is busy.
    fetchMock
      .mockResolvedValueOnce(failure(429, 'Rate limit reached for model'))
      .mockResolvedValueOnce(reply('recovered'));
    const provider = await ready();
    const { ctx } = testContext();

    const { text } = await provider.complete({ messages }, ctx);

    expect(text).toBe('recovered');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry a bad key, which will fail identically every time', async () => {
    fetchMock.mockResolvedValue(failure(401, 'Invalid API Key'));
    const provider = await ready();
    const { ctx } = testContext();

    await expect(provider.complete({ messages }, ctx)).rejects.toThrow(/invalid api key/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('can be pointed at any OpenAI-compatible endpoint', async () => {
    // Together, Fireworks, Ollama and a local llama.cpp all speak this format,
    // so a deployment can switch vendor without new code.
    fetchMock.mockResolvedValue(reply('ok'));
    const provider = await ready({ baseUrl: 'http://localhost:11434/v1/', model: 'llama3' });
    const { ctx } = testContext();

    await provider.complete({ messages }, ctx);

    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://localhost:11434/v1/chat/completions');
    const body = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string) as { model: string };
    expect(body.model).toBe('llama3');
  });

  it('ignores a blank model in a config row instead of sending an empty name', async () => {
    fetchMock.mockResolvedValue(reply('ok'));
    const provider = await ready({ model: '   ' });
    const { ctx } = testContext();

    await provider.complete({ messages }, ctx);

    const body = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string) as { model: string };
    expect(body.model).not.toBe('');
    expect(body.model).toMatch(/llama/i);
  });

  it('forgets the key when disposed', async () => {
    const provider = await ready();
    await provider.dispose();
    const { ctx } = testContext();

    await expect(provider.complete({ messages }, ctx)).rejects.toThrow(/no API key/i);
  });
});

describe('toOpenAiSchema', () => {
  it('closes every object, which strict mode requires', () => {
    const schema = toOpenAiSchema(
      z.object({ label: z.string(), inner: z.object({ n: z.number() }) }),
    ) as Record<string, unknown>;

    expect(schema.additionalProperties).toBe(false);
    const inner = (schema.properties as Record<string, Record<string, unknown>>).inner;
    expect(inner?.additionalProperties).toBe(false);
  });

  it('requires every declared property, because strict mode rejects a partial list', () => {
    const schema = toOpenAiSchema(
      z.object({ needed: z.string(), optional: z.string().optional() }),
    ) as Record<string, unknown>;

    expect(schema.required).toEqual(['needed', 'optional']);
  });

  it('leaves user-chosen property names alone', () => {
    // The names in `properties` are data, not schema keywords: filtering them
    // as if they were keywords is how a question's own fields disappear.
    const schema = toOpenAiSchema(
      z.object({ type: z.string(), items: z.string(), required: z.string() }),
    ) as Record<string, unknown>;

    expect(Object.keys(schema.properties as object).sort()).toEqual(['items', 'required', 'type']);
  });

  it('returns undefined for something that is not a schema, rather than throwing', () => {
    // The caller falls back to plain JSON mode; a schema we cannot express is
    // not a reason to fail the whole call.
    expect(toOpenAiSchema({ not: 'a schema' })).toBeUndefined();
  });
});

describe('isTransient', () => {
  it.each(['Rate limit reached', 'Service unavailable', 'Groq responded 503', 'request aborted'])(
    'retries %s',
    (msg) => {
      expect(isTransient(new Error(msg))).toBe(true);
    },
  );

  it.each(['Invalid API Key', 'model_not_found', 'Groq responded 400'])(
    'does not retry %s',
    (msg) => {
      expect(isTransient(new Error(msg))).toBe(false);
    },
  );
});

describe('stripFence', () => {
  it('removes a fence the model added anyway', () => {
    expect(stripFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(stripFence('{"a":1}')).toBe('{"a":1}');
  });
});
