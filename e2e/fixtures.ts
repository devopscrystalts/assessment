import { test as base, type Page } from '@playwright/test';

/**
 * Signing in, without a login screen.
 *
 * There is none and there never will be one — Crystal One owns identity. What
 * the dev shim keeps is the *identity* in `sessionStorage`; the token itself is
 * held in memory and re-minted on boot. So a test signs in by seeding that key
 * before the app's first script runs, exactly as a reload does.
 */

export const IDENTITIES = {
  author: 'capability.office@crystalts.com',
  manager: 'manager@crystalts.com',
  trainee: 'trainee@crystalts.com',
  leadership: 'leadership@crystalts.com',
} as const;

export type Identity = keyof typeof IDENTITIES;

export async function signIn(page: Page, who: Identity): Promise<void> {
  await page.addInitScript(
    (email) => window.sessionStorage.setItem('cap.devUser', email),
    IDENTITIES[who],
  );
}

/**
 * Navigate, then wait until the app is actually interactive.
 *
 * Boot is asynchronous: the shell is probed, then dev auth, then a token is
 * minted. Until that finishes the page renders "Signing you in…", and a click
 * that lands during the re-render is accepted by the DOM and dropped by React —
 * which looks exactly like a broken button. Waiting for a control that only
 * exists once authenticated removes the race rather than sleeping past it.
 */
export async function gotoApp(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.getByRole('button', { name: 'Switch user' }).waitFor({ state: 'visible' });
}

/**
 * Clears the pre-flight consent screen, if the paper is proctored.
 *
 * Papers now default to the Light profile, so a candidate meets consent before
 * the runner — which is the product behaving correctly, not an obstacle. It is
 * conditional rather than assumed because an author may still choose None, and
 * a test that hangs waiting for a gate that will never appear reports the wrong
 * failure.
 */
export async function passProctoringGate(page: Page): Promise<void> {
  // Waited for, not sampled. `isVisible()` answers about this instant, and the
  // instant after clicking Start is before React has rendered the gate — so the
  // check returned false, the helper returned early, and the failure surfaced
  // later as a question that never appeared.
  const gate = page.getByRole('heading', { name: 'Before you begin' });
  const appeared = await gate
    .waitFor({ state: 'visible', timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  if (!appeared) return;

  // The system check must run and pass before Start is enabled. Its slowest
  // step samples the camera for a couple of seconds and, on a camera paper,
  // downloads the face model, so the wait is generous.
  await page.getByRole('button', { name: /Run the checks/i }).click();
  await page
    .getByRole('button', { name: /Run the checks again/i })
    .waitFor({ timeout: 30_000 })
    .catch(() => undefined);

  await page.locator('.gate__consent input').check();
  await page.getByRole('button', { name: 'Start assessment' }).click();
}

export const test = base.extend<{ as: (who: Identity) => Promise<void> }>({
  as: async ({ page }, use) => {
    await use(async (who: Identity) => {
      await signIn(page, who);
    });
  },
});

export { expect } from '@playwright/test';

/** A run-unique marker, so a failed run never collides with the next one. */
export const RUN = `e2e-${Date.now().toString(36)}`;
