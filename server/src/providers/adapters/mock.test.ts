import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MockLlmProvider } from './mock';
import type { ProviderContext, UsageMeter } from '../contracts';

/**
 * The mock LLM is what the entire grading path runs on until real credentials
 * exist, so a schema it cannot satisfy is an outage, not a test-fixture bug.
 * These tests pin the leaf constraints that grading actually uses — bounded
 * scores above all, since `buildFromSchema` previously ignored them and
 * returned 60-85 for every number.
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

const messages = [{ role: 'user' as const, content: 'Grade this answer about idempotency.' }];

/**
 * `completeStructured<T>` declares its schema as `ZodType<T>`, and Zod 4 does
 * not carry the output type through that position — so every call site infers
 * `unknown`. Inferring from the schema itself keeps the assertions below
 * type-checked; against `unknown` they would compile whatever field name they
 * named, including one the mock never returns.
 */
async function structured<S extends z.ZodType>(
  provider: MockLlmProvider,
  schema: S,
  ctx: ProviderContext,
): Promise<z.output<S>> {
  const { data } = await provider.completeStructured({ messages, schema }, ctx);
  return data as z.output<S>;
}

describe('MockLlmProvider.completeStructured', () => {
  it('satisfies the Phase 1 grading schema', async () => {
    // Mirrors the real grader: 0-100 integers, a bounded confidence, an enum
    // verdict, free-text reasoning and a list of key points.
    const gradeSchema = z.object({
      score: z.int().min(0).max(100),
      confidence: z.int().min(0).max(100),
      verdict: z.enum(['CORRECT', 'PARTIAL', 'INCORRECT']),
      reasoning: z.string().min(1),
      keyPointsHit: z.array(z.string()),
    });

    const provider = new MockLlmProvider();
    await provider.init({});
    const { ctx } = testContext();

    const data = await structured(provider, gradeSchema, ctx);

    expect(gradeSchema.safeParse(data).success).toBe(true);
    expect(data.score).toBeGreaterThanOrEqual(0);
    expect(data.score).toBeLessThanOrEqual(100);
    expect(['CORRECT', 'PARTIAL', 'INCORRECT']).toContain(data.verdict);
  });

  it('respects a tight numeric ceiling — the case that used to throw', async () => {
    // A 0-5 rubric band. The old builder returned 60-85 here and blew up.
    const schema = z.object({ band: z.int().min(0).max(5) });

    const provider = new MockLlmProvider();
    await provider.init({});
    const { ctx } = testContext();

    const data = await structured(provider, schema, ctx);
    expect(data.band).toBeGreaterThanOrEqual(0);
    expect(data.band).toBeLessThanOrEqual(5);
  });

  it('respects a 0-1 confidence range', async () => {
    const schema = z.object({ confidence: z.number().min(0).max(1) });

    const provider = new MockLlmProvider();
    await provider.init({});
    const { ctx } = testContext();

    const data = await structured(provider, schema, ctx);
    expect(data.confidence).toBeGreaterThanOrEqual(0);
    expect(data.confidence).toBeLessThanOrEqual(1);
  });

  it('honours string length and format constraints', async () => {
    const schema = z.object({
      id: z.uuid(),
      email: z.email(),
      summary: z.string().min(20).max(40),
    });

    const provider = new MockLlmProvider();
    await provider.init({});
    const { ctx } = testContext();

    const data = await structured(provider, schema, ctx);
    expect(schema.safeParse(data).success).toBe(true);
    expect(data.summary.length).toBeGreaterThanOrEqual(20);
    expect(data.summary.length).toBeLessThanOrEqual(40);
  });

  it('handles literals, unions, optionals and nested arrays of objects', async () => {
    const schema = z.object({
      kind: z.literal('GRADE'),
      either: z.union([z.string(), z.number()]),
      note: z.string().optional(),
      missing: z.string().nullable(),
      items: z.array(z.object({ label: z.string(), weight: z.int().min(1).max(3) })),
    });

    const provider = new MockLlmProvider();
    await provider.init({});
    const { ctx } = testContext();

    const data = await structured(provider, schema, ctx);
    expect(schema.safeParse(data).success).toBe(true);
    expect(data.kind).toBe('GRADE');
    expect(data.items[0]?.weight).toBeGreaterThanOrEqual(1);
    expect(data.items[0]?.weight).toBeLessThanOrEqual(3);
  });

  it('is deterministic — the same prompt and schema give the same grade', async () => {
    const schema = z.object({ score: z.int().min(0).max(100) });

    const provider = new MockLlmProvider();
    await provider.init({});

    const a = await structured(provider, schema, testContext().ctx);
    const b = await structured(provider, schema, testContext().ctx);

    expect(a.score).toBe(b.score);
  });

  it('meters both token directions — an unmetered call is an invisible cost', async () => {
    const schema = z.object({ score: z.int().min(0).max(100) });

    const provider = new MockLlmProvider();
    await provider.init({});
    const { ctx, recorded } = testContext();

    await provider.completeStructured({ messages, schema }, ctx);

    expect(recorded.map((r) => r.unit)).toEqual(['TOKENS_IN', 'TOKENS_OUT']);
    expect(recorded.every((r) => r.quantity > 0)).toBe(true);
  });
});

describe('buildFromSchema — array lengths', () => {
  /**
   * These are the shapes a question-drafting schema actually uses. A mock that
   * always returned one element failed `.length(4)` and reported the whole
   * provider chain as down — which is how the gap was found.
   */
  const llm = new MockLlmProvider();
  const ctx = { meter: { record: () => undefined, flush: async () => undefined } } as never;

  it('produces exactly the length an exact constraint asks for', async () => {
    const schema = z.object({ options: z.array(z.string()).length(4) });
    const out = await llm.completeStructured({ messages: [{ role: 'user', content: 'x' }], schema }, ctx);
    expect((out.data as { options: string[] }).options).toHaveLength(4);
  });

  it('respects a minimum', async () => {
    const schema = z.object({ items: z.array(z.string()).min(3) });
    const out = await llm.completeStructured({ messages: [{ role: 'user', content: 'x' }], schema }, ctx);
    expect((out.data as { items: string[] }).items.length).toBeGreaterThanOrEqual(3);
  });

  it('respects a maximum', async () => {
    const schema = z.object({ items: z.array(z.string()).max(2) });
    const out = await llm.completeStructured({ messages: [{ role: 'user', content: 'x' }], schema }, ctx);
    expect((out.data as { items: string[] }).items.length).toBeLessThanOrEqual(2);
  });

  it('still satisfies a plain unconstrained array', async () => {
    const schema = z.object({ items: z.array(z.string()) });
    const out = await llm.completeStructured({ messages: [{ role: 'user', content: 'x' }], schema }, ctx);
    expect(Array.isArray((out.data as { items: string[] }).items)).toBe(true);
  });
});

describe('buildFromSchema — exact string length', () => {
  // Same `length_equals` shape as arrays, and it was silently broken the same
  // way: the size lives in `length`, never in `minimum`.
  const llm = new MockLlmProvider();
  const ctx = { meter: { record: () => undefined, flush: async () => undefined } } as never;

  it('produces a string of exactly the required length', async () => {
    const schema = z.object({ code: z.string().length(6) });
    const out = await llm.completeStructured({ messages: [{ role: 'user', content: 'x' }], schema }, ctx);
    expect((out.data as { code: string }).code).toHaveLength(6);
  });
});
