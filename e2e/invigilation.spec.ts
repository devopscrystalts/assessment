import { expect, test } from './fixtures';
import { RUN, gotoApp, passProctoringGate, signIn } from './fixtures';

/**
 * Watching a sitting while it happens.
 *
 * The whole value of the live board is that it is *live* — a row must appear
 * for a candidate who is still in the exam, not after they hand in. So this
 * test deliberately leaves the sitting open and looks at it from a second
 * browser context, which is exactly how an invigilator uses it.
 *
 * Two candidate contexts are never mixed: a supervisor's session must not be
 * able to affect the exam it is watching, and running them in one context would
 * let a shared token hide it if it did.
 */

test('an invigilator sees a sitting in progress and can put a note on the record', async ({
  browser,
}) => {
  const prompt = `${RUN} invigilation — which service stores objects?`;
  const paperTitle = `${RUN} Watched paper`;

  // ── An author publishes something to sit ──
  const authorCtx = await browser.newContext();
  const author = await authorCtx.newPage();
  await signIn(author, 'author');

  await gotoApp(author, './questions');
  await author.getByRole('button', { name: 'New question' }).click();
  await author.locator('#q-type').selectOption('MCQ_SINGLE');
  await author.locator('#q-prompt').fill(prompt);
  await author.locator('#q-marks').fill('4');
  await author.getByPlaceholder('Option A').fill('Amazon S3');
  await author.getByPlaceholder('Option B').fill('Amazon EC2');
  await author.getByRole('radio').first().check();
  await author.getByRole('button', { name: 'Create question' }).click();
  await expect(author.getByText(prompt)).toBeVisible();

  await gotoApp(author, './papers');
  await author.getByRole('button', { name: 'New paper' }).first().click();
  await author.locator('#p-title').fill(paperTitle);
  await author.locator('#p-minutes').fill('30');
  await author.getByRole('button', { name: 'Create' }).click();
  await author.getByRole('button', { name: 'Add a section' }).click();
  await author.getByRole('button', { name: 'Choose questions' }).first().click();
  await author.getByRole('checkbox', { name: prompt }).check();
  await author.getByRole('button', { name: /Use 1 question/ }).click();
  await author.getByRole('button', { name: 'Publish' }).click();
  await expect(author.getByText(/This paper is published/i)).toBeVisible();

  // ── A candidate starts it, and stays in it ──
  const traineeCtx = await browser.newContext();
  const trainee = await traineeCtx.newPage();
  await signIn(trainee, 'trainee');
  await gotoApp(trainee, './assessments');

  const card = trainee.locator('.acard', { hasText: paperTitle });
  await card.getByRole('button', { name: /start/i }).click();
  await passProctoringGate(trainee);
  await expect(trainee.getByText(prompt)).toBeVisible();

  // ── The invigilator watches ──
  const supervisorCtx = await browser.newContext();
  const supervisor = await supervisorCtx.newPage();
  await signIn(supervisor, 'author'); // capability office holds proctoring.monitor
  await gotoApp(supervisor, './live');

  const row = supervisor.locator('tr', { hasText: paperTitle });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect(row).toContainText('Dev Trainee');

  // ── and can record what they saw ──
  await row.getByRole('button', { name: 'Add a note' }).click();
  await supervisor
    .getByLabel('What you observed')
    .fill('Second person visible behind the candidate for about a minute.');
  await supervisor.getByRole('button', { name: 'Add to the record' }).click();

  // The flag lands as evidence: the integrity score moves, and the row stays.
  await expect(row).toContainText(/supervisor note/i, { timeout: 15_000 });
  // A note never ends somebody's exam — the candidate is still in it.
  await expect(trainee.getByText(prompt)).toBeVisible();

  await trainee.getByRole('button', { name: 'Submit assessment' }).click();
  await trainee
    .getByLabel('Submit your assessment?')
    .getByRole('button', { name: 'Submit', exact: true })
    .click();

  await authorCtx.close();
  await traineeCtx.close();
  await supervisorCtx.close();
});
