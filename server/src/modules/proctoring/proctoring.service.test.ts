import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AttemptStatus, type ProctorEventType, Severity } from '../../../../shared/src/enums';

/**
 * Ingest, at the service layer.
 *
 * The rules being pinned here are the wiring ones — the kind that a test of
 * `computeIntegrity` in isolation cannot see. A profile's configured weights
 * were accepted by the admin screen, stored, displayed back, and then ignored
 * at scoring time, because the service simply never passed them on. Every
 * assertion below is about a value surviving the trip between two modules.
 */

vi.mock('../../lib/transaction', () => ({
  withTransaction: <T>(fn: (t: unknown) => Promise<T>) => fn({}),
}));

vi.mock('./proctoring.repository', () => ({
  findAttemptById: vi.fn(),
  insertEvents: vi.fn(),
  listEvents: vi.fn(),
  listLiveAttempts: vi.fn(),
  listEventsForAttempts: vi.fn(),
  findAssessmentsByIds: vi.fn(),
  updateAttemptIntegrity: vi.fn(),
  findRulesForAttempt: vi.fn(),
}));

// The directory reaches `core` through the shared Sequelize instance, which
// throws at import when no DATABASE_URL is set. Mocking it keeps this a unit
// test — a rule about event severity should not need a database to run.
vi.mock('../../lib/directory', () => ({
  findDirectoryNames: vi.fn(async () => new Map()),
}));

const repo = await import('./proctoring.repository');
const directory = await import('../../lib/directory');
const service = await import('./proctoring.service');

const ATTEMPT_ID = '9f000000-0000-4000-8000-000000000101';
const CANDIDATE = '00000000-0000-4000-8000-000000000006';
const SUPERVISOR = '00000000-0000-4000-8000-000000000002';
const ASSESSMENT_ID = 'a0000000-0000-4000-8000-000000000001';

function event(type: ProctorEventType, severity: Severity = Severity.MEDIUM) {
  return { type, severity, occurredAt: new Date().toISOString() };
}

beforeEach(() => {
  // Cleared first: `mock.calls[0]` otherwise reads the previous test's ingest,
  // which is how a passing assertion can be about the wrong call entirely.
  vi.clearAllMocks();
  vi.mocked(repo.findAttemptById).mockResolvedValue({
    id: ATTEMPT_ID,
    userId: CANDIDATE,
    assessmentId: 'a0000000-0000-4000-8000-000000000001',
    status: AttemptStatus.IN_PROGRESS,
  } as Awaited<ReturnType<typeof repo.findAttemptById>>);
  vi.mocked(repo.insertEvents).mockResolvedValue(undefined as never);
  vi.mocked(repo.updateAttemptIntegrity).mockResolvedValue(undefined as never);
  vi.mocked(repo.findRulesForAttempt).mockResolvedValue({});
  vi.mocked(repo.listEvents).mockResolvedValue([]);
  vi.mocked(repo.listLiveAttempts).mockResolvedValue([]);
  vi.mocked(repo.listEventsForAttempts).mockResolvedValue([]);
  vi.mocked(repo.findAssessmentsByIds).mockResolvedValue([]);
  vi.mocked(directory.findDirectoryNames).mockResolvedValue(new Map());
});

/** A live attempt row, shaped as the repository returns it. */
function liveAttempt(overrides: Record<string, unknown> = {}) {
  return {
    id: ATTEMPT_ID,
    userId: CANDIDATE,
    assessmentId: ASSESSMENT_ID,
    status: AttemptStatus.IN_PROGRESS,
    startedAt: new Date('2026-08-16T09:00:00Z'),
    expiresAt: new Date('2026-08-16T09:20:00Z'),
    ...overrides,
  } as unknown as Awaited<ReturnType<typeof repo.listLiveAttempts>>[number];
}

describe('ingestEvents', () => {
  it('scores a profile by the weights it actually configured', async () => {
    vi.mocked(repo.findRulesForAttempt).mockResolvedValue({
      severityWeights: { TAB_BLUR: 40 },
    });
    vi.mocked(repo.listEvents).mockResolvedValue([
      event('TAB_BLUR'),
    ] as unknown as Awaited<ReturnType<typeof repo.listEvents>>);

    const result = await service.ingestEvents(ATTEMPT_ID, [event('TAB_BLUR')], {
      userId: CANDIDATE,
    });

    // 100 - 40, not 100 - 8: the default weight for TAB_BLUR is 8, so the
    // default silently winning is exactly what this catches.
    expect(result.score).toBe(60);
  });

  it('falls back to the contract weights when a profile sets none', async () => {
    vi.mocked(repo.listEvents).mockResolvedValue([
      event('TAB_BLUR'),
    ] as unknown as Awaited<ReturnType<typeof repo.listEvents>>);

    const result = await service.ingestEvents(ATTEMPT_ID, [event('TAB_BLUR')], {
      userId: CANDIDATE,
    });

    expect(result.score).toBe(92);
  });

  it('refuses a browser that downgrades its own violation', async () => {
    // The exploit this closes: the candidate's tab holds a valid token for its
    // own attempt, so it can post DEVTOOLS_OPEN as INFO and walk away from both
    // the COMPROMISED verdict and STRICT's auto-submit.
    await service.ingestEvents(
      ATTEMPT_ID,
      [{ type: 'DEVTOOLS_OPEN', severity: Severity.INFO, occurredAt: new Date().toISOString() }],
      { userId: CANDIDATE },
    );

    const written = vi.mocked(repo.insertEvents).mock.calls[0]?.[0];
    expect(written?.[0]?.severity).toBe(Severity.CRITICAL);
  });

  it('keeps an escalation, which only a more capable detector would send', async () => {
    await service.ingestEvents(
      ATTEMPT_ID,
      [{ type: 'GAZE_AWAY', severity: Severity.HIGH, occurredAt: new Date().toISOString() }],
      { userId: CANDIDATE },
    );

    const written = vi.mocked(repo.insertEvents).mock.calls[0]?.[0];
    expect(written?.[0]?.severity).toBe(Severity.HIGH);
  });

  it('assigns the contract severity when the browser proposes none', async () => {
    await service.ingestEvents(
      ATTEMPT_ID,
      [{ type: 'DEVTOOLS_OPEN', occurredAt: new Date().toISOString() }],
      { userId: CANDIDATE },
    );

    const written = vi.mocked(repo.insertEvents).mock.calls[0]?.[0];
    expect(written?.[0]?.severity).toBe(Severity.CRITICAL);
  });

  it('ends the sitting on a critical event only where the profile asked', async () => {
    vi.mocked(repo.findRulesForAttempt).mockResolvedValue({ autoSubmitOnCritical: true });
    vi.mocked(repo.listEvents).mockResolvedValue([
      event('DEVTOOLS_OPEN', Severity.CRITICAL),
    ] as unknown as Awaited<ReturnType<typeof repo.listEvents>>);

    const result = await service.ingestEvents(ATTEMPT_ID, [event('DEVTOOLS_OPEN')], {
      userId: CANDIDATE,
    });

    expect(result.autoSubmit).toBe(true);
    expect(result.verdict).toBe('COMPROMISED');
  });

  it('does not end the sitting where the profile did not ask', async () => {
    vi.mocked(repo.listEvents).mockResolvedValue([
      event('DEVTOOLS_OPEN', Severity.CRITICAL),
    ] as unknown as Awaited<ReturnType<typeof repo.listEvents>>);

    const result = await service.ingestEvents(ATTEMPT_ID, [event('DEVTOOLS_OPEN')], {
      userId: CANDIDATE,
    });

    expect(result.autoSubmit).toBe(false);
    // Still compromised — not ending the exam is not the same as forgiving it.
    expect(result.verdict).toBe('COMPROMISED');
  });

  it('shows a candidate nothing about somebody else’s attempt', async () => {
    await expect(
      service.ingestEvents(ATTEMPT_ID, [event('TAB_BLUR')], { userId: 'someone-else' }),
    ).rejects.toThrow(/not found/i);
  });
});

describe('listLive', () => {
  it('says nothing when nobody is sitting anything', async () => {
    // And asks the database nothing further: an empty board is the common case
    // and must not cost three round trips to discover.
    await expect(service.listLive()).resolves.toEqual([]);
    expect(repo.listEventsForAttempts).not.toHaveBeenCalled();
    expect(directory.findDirectoryNames).not.toHaveBeenCalled();
  });

  it('names the candidate and the paper', async () => {
    vi.mocked(repo.listLiveAttempts).mockResolvedValue([liveAttempt()]);
    vi.mocked(repo.findAssessmentsByIds).mockResolvedValue([
      { id: ASSESSMENT_ID, title: 'Cloud Foundations Check' },
    ] as unknown as Awaited<ReturnType<typeof repo.findAssessmentsByIds>>);
    vi.mocked(directory.findDirectoryNames).mockResolvedValue(
      new Map([[CANDIDATE, { name: 'Dev Trainee', employeeId: 'CTS0006', designation: null }]]),
    );

    const [row] = await service.listLive();

    expect(row?.candidateName).toBe('Dev Trainee');
    expect(row?.employeeId).toBe('CTS0006');
    expect(row?.assessmentTitle).toBe('Cloud Foundations Check');
  });

  it('leaves an unresolvable name null rather than showing a UUID', async () => {
    // Every dev identity shares a prefix, so a truncated id is worse than
    // useless on this screen — it looks like a name and identifies nobody.
    vi.mocked(repo.listLiveAttempts).mockResolvedValue([liveAttempt()]);

    const [row] = await service.listLive();

    expect(row?.candidateName).toBeNull();
    expect(row?.assessmentTitle).toBeNull();
  });

  it('says why, not only how much', async () => {
    vi.mocked(repo.listLiveAttempts).mockResolvedValue([liveAttempt()]);
    vi.mocked(repo.listEventsForAttempts).mockResolvedValue([
      { attemptId: ATTEMPT_ID, type: 'TAB_BLUR', severity: Severity.MEDIUM, occurredAt: new Date() },
      { attemptId: ATTEMPT_ID, type: 'TAB_BLUR', severity: Severity.MEDIUM, occurredAt: new Date() },
    ] as unknown as Awaited<ReturnType<typeof repo.listEventsForAttempts>>);

    const [row] = await service.listLive();

    expect(row?.score).toBe(84);
    expect(row?.breakdown).toEqual([{ type: 'TAB_BLUR', count: 2, penalty: 16 }]);
    expect(row?.lastEventType).toBe('TAB_BLUR');
  });

  it('keeps each sitting’s events to itself', async () => {
    // One shared query feeds every row, so the bug this guards against is a
    // candidate inheriting somebody else's flags — and being watched for them.
    const other = '9f000000-0000-4000-8000-000000000102';
    vi.mocked(repo.listLiveAttempts).mockResolvedValue([
      liveAttempt(),
      liveAttempt({ id: other, userId: 'someone-else' }),
    ]);
    vi.mocked(repo.listEventsForAttempts).mockResolvedValue([
      { attemptId: other, type: 'DEVTOOLS_OPEN', severity: Severity.CRITICAL, occurredAt: new Date() },
    ] as unknown as Awaited<ReturnType<typeof repo.listEventsForAttempts>>);

    const rows = await service.listLive();

    expect(rows[0]?.eventCount).toBe(0);
    expect(rows[0]?.verdict).toBe('CLEAN');
    expect(rows[1]?.verdict).toBe('COMPROMISED');
  });
});

describe('raiseManualFlag', () => {
  it('records who raised it, and what they said', async () => {
    await service.raiseManualFlag(ATTEMPT_ID, 'Second person in the room.', SUPERVISOR);

    const written = vi.mocked(repo.insertEvents).mock.calls[0]?.[0]?.[0];
    expect(written?.type).toBe('MANUAL_FLAG');
    expect(written?.details).toMatchObject({
      note: 'Second person in the room.',
      raisedBy: SUPERVISOR,
    });
  });

  it('does not attribute it to the candidate’s browser', async () => {
    // A supervisor's note appearing as a browser report would make the evidence
    // trail say the candidate's own tab accused them.
    await service.raiseManualFlag(ATTEMPT_ID, 'Looked at a second screen.', SUPERVISOR);

    const written = vi.mocked(repo.insertEvents).mock.calls[0]?.[0]?.[0];
    expect(written?.source).toBe('server');
  });

  it('never ends the sitting, even where the profile auto-submits', async () => {
    // MANUAL_FLAG is HIGH, not CRITICAL, but the guarantee is stronger than the
    // arithmetic: whether to stop an exam is a decision a person makes in the
    // room, not a consequence the system applies behind them.
    vi.mocked(repo.findRulesForAttempt).mockResolvedValue({ autoSubmitOnCritical: true });
    vi.mocked(repo.listEvents).mockResolvedValue([
      event('DEVTOOLS_OPEN', Severity.CRITICAL),
    ] as unknown as Awaited<ReturnType<typeof repo.listEvents>>);

    const result = await service.raiseManualFlag(ATTEMPT_ID, 'Noted.', SUPERVISOR);

    expect(result.autoSubmit).toBe(false);
  });

  it('refuses to flag an attempt that does not exist', async () => {
    vi.mocked(repo.findAttemptById).mockResolvedValue(null);

    await expect(service.raiseManualFlag(ATTEMPT_ID, 'Noted.', SUPERVISOR)).rejects.toThrow(
      /not found/i,
    );
  });
});
