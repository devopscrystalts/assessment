import { describe, expect, it } from 'vitest';
import { navigationFor, sectionFor, tilesFor } from './navigation';

/**
 * The sidebar is the clearest statement this application makes about who
 * somebody is, so the cases that matter are the ones where it would show a
 * trainee a screen they cannot open — or hide one they can.
 */

const trainee = new Set(['assessment.assessment.read', 'assessment.attempt.take', 'assessment.attempt.read']);
const office = new Set([
  'assessment.attempt.take',
  'assessment.attempt.read',
  'assessment.attempt.read_all',
  'assessment.question.read',
  'assessment.batch.read',
  'assessment.proctoring.read',
  'assessment.proctoring.monitor',
  'assessment.review.read',
]);

const can = (held: Set<string>) => (permission: string) => held.has(permission);

describe('navigationFor', () => {
  it('gives a trainee their own assessments and nothing about authoring', () => {
    const items = navigationFor(can(trainee)).flatMap((g) => g.items.map((i) => i.to));
    expect(items).toContain('/assessments');
    expect(items).not.toContain('/questions');
    expect(items).not.toContain('/papers');
    expect(items).not.toContain('/proctoring-profiles');
  });

  it('drops a group entirely rather than heading an empty list', () => {
    // A trainee seeing "AUTHORING" with nothing under it is worse than not
    // seeing it: it says there is something there they are missing.
    const labels = navigationFor(can(trainee)).map((g) => g.label);
    expect(labels).not.toContain('Authoring');
  });

  it('never hides the two screens everybody may open', () => {
    const items = navigationFor(can(new Set())).flatMap((g) => g.items.map((i) => i.to));
    expect(items).toEqual(['/', '/status']);
  });

  it('opens authoring and delivery to the capability office', () => {
    const items = navigationFor(can(office)).flatMap((g) => g.items.map((i) => i.to));
    expect(items).toEqual(
      expect.arrayContaining(['/questions', '/papers', '/sessions', '/live', '/reviews', '/results']),
    );
    // Provider credentials are Super Admin only, and the office is not that.
    expect(items).not.toContain('/providers');
  });
});

describe('tilesFor', () => {
  it('leaves the dashboard off its own launcher grid', () => {
    const tiles = tilesFor(navigationFor(can(office))).map((t) => t.to);
    expect(tiles).not.toContain('/');
    expect(tiles).toContain('/papers');
  });
});

describe('sectionFor', () => {
  const groups = navigationFor(can(office));

  it('names the screen the user is on', () => {
    expect(sectionFor('/papers', groups)?.title).toBe('Papers');
  });

  it('takes the longest match, not the first', () => {
    // '/' would otherwise claim every path in the application.
    expect(sectionFor('/reviews/abc', groups)?.title).toBe('Review queue');
  });

  it('files a single attempt under the list it was opened from', () => {
    // `/attempts/:id/done` and `/attempts/:id/review` have no entry of their
    // own, and a candidate reading their marked paper back should not see the
    // label above it go blank.
    expect(sectionFor('/attempts/abc/done', groups)?.title).toBe('Your assessments');
  });

  it('claims nothing for somebody who cannot sit an assessment', () => {
    // A reviewer opening an attempt holds `attempt.read`, not `.take`, so there
    // is no "Your assessments" entry to file it under — and inventing one would
    // put a screen in their sidebar that 404s.
    const reviewer = navigationFor((p) => p === 'assessment.review.read');
    expect(sectionFor('/attempts/abc/done', reviewer)).toBeUndefined();
  });
});
