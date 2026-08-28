import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Retention is a promise made in a privacy notice, so the window it actually
 * enforces is worth asserting rather than assuming. The failure mode is silent:
 * a sweep that computes the wrong cutoff either keeps everything forever or
 * deletes evidence somebody still needs, and neither shows up as an error.
 */

vi.mock('../../config', () => ({ config: { proctoringRetentionDays: 183 } }));
vi.mock('./proctoring.repository', () => ({ deleteEventsBefore: vi.fn() }));

import { config } from '../../config';
import * as repo from './proctoring.repository';
import { RETENTION_BATCH, purgeExpiredEvents } from './proctoring.retention';

const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(repo.deleteEventsBefore).mockResolvedValue(0);
});

describe('purgeExpiredEvents', () => {
  it('deletes exactly what is older than the configured window', async () => {
    vi.mocked(repo.deleteEventsBefore).mockResolvedValue(12);

    const { deleted, before } = await purgeExpiredEvents();

    expect(deleted).toBe(12);
    const expected = Date.now() - 183 * DAY_MS;
    // A second of slack for the clock between the call and the assertion.
    expect(Math.abs(before.getTime() - expected)).toBeLessThan(1000);
  });

  it('follows the configured retention rather than a hardcoded six months', async () => {
    // Retention is an institutional policy: the same engine may be operated
    // under 30 days by one tenant and a year by another.
    vi.mocked(config).proctoringRetentionDays = 30;

    const { before } = await purgeExpiredEvents();

    expect(Math.abs(before.getTime() - (Date.now() - 30 * DAY_MS))).toBeLessThan(1000);
    vi.mocked(config).proctoringRetentionDays = 183;
  });

  it('bounds each pass, so the first sweep cannot lock the table', async () => {
    await purgeExpiredEvents();
    expect(repo.deleteEventsBefore).toHaveBeenCalledWith(expect.any(Date), RETENTION_BATCH);
  });
});
