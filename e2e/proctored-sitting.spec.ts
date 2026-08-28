import { expect, test } from './fixtures';
import { gotoApp, passProctoringGate, signIn } from './fixtures';

/**
 * The seeded papers, sat as a candidate meets them.
 *
 * These deliberately use the *demo content* rather than papers the test builds
 * for itself. A seeder that produces papers with no proctoring profile attached
 * is invisible to every other test here — they create their own papers — and it
 * is exactly what shipped: both demo papers ran completely unmonitored, and the
 * first person to notice was the one testing the demo.
 *
 * Camera access comes from the fake device configured in playwright.config.ts.
 *
 * Consequence of using seeded content: these consume real attempts, and
 * "Solution Design Review" allows exactly one. So the suite is only repeatable
 * against a freshly seeded database, which is why `npm run test:e2e` resets
 * first. `test:e2e:only` skips the reset for a quick re-run of a passing spec.
 *
 * Order no longer matters, and the last test here is the proof. Clicking Start
 * creates the attempt but leaves it SCHEDULED with no clock, so a candidate who
 * meets the gate and walks away has spent nothing: no time, and no attempt.
 */

test('the browser-only paper needs no camera at all', async ({ page }) => {
  // Light is what an author gets by default, so this is the common path — and
  // it must not put a camera permission in front of somebody who does not need
  // one.
  await signIn(page, 'trainee');
  await gotoApp(page, './assessments');

  const card = page.locator('.acard', { hasText: 'Solution Design Review' });
  await card.getByRole('button', { name: /start/i }).click();

  await expect(page.getByRole('heading', { name: 'Before you begin' })).toBeVisible();
  // One check, not five: a gate showing green ticks for things it never tested
  // teaches candidates that the gate means nothing.
  await expect(page.locator('.check__row')).toHaveCount(1);
  await expect(page.getByText(/Camera is working/i)).toHaveCount(0);

  await passProctoringGate(page);
  await expect(page.getByText(/blast radius/i).first()).toBeVisible({ timeout: 20_000 });

  // The chip renders nothing at all when a sitting is unmonitored, so its
  // presence is how we know the browser signals are actually running.
  await expect(page.locator('.proctor-chip')).toBeVisible();

  await page.getByRole('button', { name: 'Submit assessment' }).click();
  await page
    .getByLabel('Submit your assessment?')
    .getByRole('button', { name: 'Submit', exact: true })
    .click();
});

test('the camera-proctored paper asks consent and refuses to start without a face', async ({
  page,
}) => {
  await signIn(page, 'trainee');
  await gotoApp(page, './assessments');

  const card = page.locator('.acard', { hasText: 'Cloud Foundations Check' });
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: /start/i }).click();

  // Consent before the camera, not after.
  await expect(page.getByRole('heading', { name: 'Before you begin' })).toBeVisible();

  const monitored = (await page.locator('.gate__list li').allTextContents()).join(' | ');
  expect(monitored).toMatch(/leaving this browser tab/i);
  expect(monitored).toMatch(/full screen/i);
  expect(monitored).toMatch(/copying and pasting/i);
  expect(monitored).toMatch(/face stays visible/i);
  expect(monitored).toMatch(/more than one person/i);
  expect(monitored).toMatch(/where you are looking/i);
  expect(monitored).toMatch(/phone or another device/i);

  // The promise that makes this acceptable at all.
  await expect(page.getByText(/never leaves this device/i)).toBeVisible();

  // Overstating what proctoring sees is how a candidate learns to distrust all
  // of it, so the two things it cannot do are on the screen.
  await expect(
    page.getByText(/screen sharing and browser extensions cannot be detected/i),
  ).toBeVisible();

  // Start is refused until the candidate has actually agreed.
  await expect(page.getByRole('button', { name: 'Start assessment' })).toBeDisabled();

  // No camera is open yet. Lighting the webcam while somebody is still reading
  // the consent text is exactly what makes proctoring feel like surveillance,
  // so the preview cannot exist before they have asked for the checks.
  await expect(page.locator('.selfview')).toHaveCount(0);

  // No camera is open yet. Lighting the webcam while somebody is still reading
  // the consent text is exactly what makes proctoring feel like surveillance,
  // so the preview cannot exist before they have asked for the checks.
  await expect(page.locator('.selfview')).toHaveCount(0);

  // Chromium's fake camera is a test pattern, so there is genuinely no face in
  // front of it — which is exactly the case the gate exists to catch. A real
  // candidate with the lens covered, or sitting out of frame, hits this same
  // path, and starting anyway would produce an attempt nobody was watching.
  await page.getByRole('button', { name: /Run the checks/i }).click();
  await expect(page.locator('.check__row--fail')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/No face detected/i)).toBeVisible();

  // And now it does. Somebody told to sit in view needs to see what the lens
  // sees, or they are correcting their position blind and running the check
  // twice to find out whether it worked.
  await expect(page.locator('.selfview--inline video')).toBeVisible();

  // And now it does. A candidate told to sit in view needs to see what the lens
  // sees, or they are fixing their position blind and running the check twice.
  await expect(page.locator('.selfview--inline video')).toBeVisible();

  await page.locator('.gate__consent input').check();
  // Consent given, checks failed: still refused. The consent box is not an
  // override.
  await expect(page.getByRole('button', { name: 'Start assessment' })).toBeDisabled();

  // And it says so, which is the point of the whole SCHEDULED state.
  await expect(page.getByText(/time does not start until you press/i)).toBeVisible();

  // Walk away. The attempt exists but was never begun, so it must have cost the
  // candidate nothing — not one of their two permitted attempts, and not a
  // minute of the twenty they will get when they do start.
  await page.getByRole('button', { name: 'Not now' }).click();

  await expect(card).toBeVisible();
  await expect(card).toContainText('0 of 2');
  await expect(card.getByRole('button', { name: /start/i })).toBeEnabled();
});
