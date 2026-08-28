import { describe, expect, it } from 'vitest';
import { Severity } from '../../../shared/src/enums';
import { computeIntegrity, shouldAutoSubmit } from './integrity';

const ev = (type: string, severity: Severity = Severity.MEDIUM) => ({ type, severity });

describe('computeIntegrity', () => {
  it('scores a clean sitting 100', () => {
    const r = computeIntegrity([]);
    expect(r.score).toBe(100);
    expect(r.verdict).toBe('CLEAN');
    expect(r.requiresReview).toBe(false);
  });

  it('caps how far one type can drag the score down', () => {
    // Fifty glances away is a twitchy candidate, not a cheating one. Uncapped
    // this would score zero — the same as devtools open.
    const many = Array.from({ length: 50 }, () => ev('GAZE_AWAY', Severity.LOW));
    const r = computeIntegrity(many);
    expect(r.score).toBe(94);
    expect(r.verdict).toBe('CLEAN');
  });

  it('counts distinct types separately', () => {
    const r = computeIntegrity([ev('TAB_BLUR'), ev('COPY_PASTE')]);
    expect(r.score).toBe(100 - 8 - 10);
    expect(r.breakdown).toHaveLength(2);
  });

  it('treats a single CRITICAL event as compromised whatever the score', () => {
    // Nothing else being clean must not average away devtools being open.
    const r = computeIntegrity([ev('DEVTOOLS_OPEN', Severity.CRITICAL)]);
    expect(r.verdict).toBe('COMPROMISED');
    expect(r.requiresReview).toBe(true);
  });

  it('flags for review below the profile threshold without condemning', () => {
    const r = computeIntegrity([ev('TAB_BLUR'), ev('TAB_BLUR'), ev('TAB_BLUR'), ev('COPY_PASTE')], {
      reviewBelow: 80,
    });
    expect(r.score).toBe(100 - 24 - 10);
    expect(r.verdict).toBe('SUSPICIOUS');
    expect(r.requiresReview).toBe(true);
  });

  it('never goes below zero', () => {
    const r = computeIntegrity([
      ev('FACE_MISMATCH', Severity.CRITICAL),
      ev('FACE_MISMATCH', Severity.CRITICAL),
      ev('FACE_MISMATCH', Severity.CRITICAL),
      ev('DEVTOOLS_OPEN', Severity.CRITICAL),
      ev('DEVTOOLS_OPEN', Severity.CRITICAL),
      ev('VIRTUAL_CAMERA', Severity.CRITICAL),
    ]);
    expect(r.score).toBe(0);
  });

  it('orders the breakdown by what actually drove the number', () => {
    const r = computeIntegrity([ev('GAZE_AWAY', Severity.LOW), ev('COPY_PASTE')]);
    expect(r.breakdown[0]?.type).toBe('COPY_PASTE');
  });

  it('honours a profile that reweights an event', () => {
    // A profile may decide a tab switch is nothing — an open-book assessment.
    const r = computeIntegrity([ev('TAB_BLUR')], { weights: { TAB_BLUR: 0 } });
    expect(r.score).toBe(100);
    expect(r.breakdown).toHaveLength(0);
  });
});

describe('shouldAutoSubmit', () => {
  it('does nothing unless the profile asked for it', () => {
    expect(shouldAutoSubmit([ev('DEVTOOLS_OPEN', Severity.CRITICAL)], {})).toBe(false);
  });

  it('ends the sitting on a critical event when the profile says so', () => {
    expect(
      shouldAutoSubmit([ev('DEVTOOLS_OPEN', Severity.CRITICAL)], { autoSubmitOnCritical: true }),
    ).toBe(true);
  });

  it('does not end a sitting for accumulated low-severity noise', () => {
    // An exam must not end because somebody's toddler walked past three times.
    const many = Array.from({ length: 40 }, () => ev('FACE_ABSENT', Severity.MEDIUM));
    expect(shouldAutoSubmit(many, { autoSubmitOnCritical: true })).toBe(false);
  });
});
