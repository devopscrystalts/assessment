import { expect, test } from './fixtures';
import { RUN, gotoApp, passProctoringGate, signIn } from './fixtures';
import type { Page } from '@playwright/test';

/**
 * The whole loop through the browser: author → publish → sit → result.
 *
 * Deliberately one test rather than several. The interesting failures live
 * *between* the roles — a paper that publishes but never appears in a
 * candidate's list, an answer that saves but does not count — and splitting
 * this into per-role tests with shared fixtures hides exactly those.
 *
 * The paper is MCQ-only on purpose: an all-auto-markable paper is the one that
 * settles the moment it is handed in, which is the demo path and the thing most
 * worth protecting from regression.
 */

test('an MCQ paper is authored, sat, and returns a result immediately', async ({ browser }) => {
  const prompt = `${RUN} loop — which service stores objects?`;
  const second = `${RUN} loop — a bucket is private until access is granted.`;
  const paperTitle = `${RUN} Loop paper`;

  // ── The author ──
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

  // A second question, so the paper has two sections and the candidate can be
  // told where the marks went rather than only how many.
  await author.getByRole('button', { name: 'New question' }).click();
  await author.locator('#q-type').selectOption('TRUE_FALSE');
  await author.locator('#q-prompt').fill(second);
  await author.locator('#q-marks').fill('2');
  await author.getByRole('radio', { name: 'True' }).check();
  await author.getByRole('button', { name: 'Create question' }).click();
  await expect(author.getByText(second)).toBeVisible();

  await gotoApp(author, './papers');
  await author.getByRole('button', { name: 'New paper' }).first().click();
  await author.locator('#p-title').fill(paperTitle);
  await author.locator('#p-minutes').fill('30');
  await author.getByRole('button', { name: 'Create' }).click();
  await author.getByRole('button', { name: 'Add a section' }).click();
  await author.getByRole('button', { name: 'Choose questions' }).first().click();
  await author.getByRole('checkbox', { name: prompt }).check();
  await author.getByRole('button', { name: /Use 1 question/ }).click();

  await author.getByRole('button', { name: 'Add a section' }).click();
  await author.getByRole('button', { name: 'Choose questions' }).nth(1).click();
  await author.getByRole('checkbox', { name: second }).check();
  await author.getByRole('button', { name: /Use 1 question/ }).click();

  await expect(author.getByText('Marks itself')).toBeVisible();
  await author.getByRole('button', { name: 'Publish' }).click();
  await expect(author.getByText(/This paper is published/i)).toBeVisible();

  // ── The candidate ──
  const traineeCtx = await browser.newContext();
  const trainee = await traineeCtx.newPage();
  await signIn(trainee, 'trainee');
  await gotoApp(trainee, './assessments');

  const paperCard = trainee.locator('.acard', { hasText: paperTitle });
  await expect(paperCard).toBeVisible();
  await paperCard.getByRole('button', { name: /start/i }).click();

  // Consent first: the candidate is told what is watched before anything is.
  await expect(trainee.getByRole('heading', { name: 'Before you begin' })).toBeVisible();
  await passProctoringGate(trainee);

  // The runner is open on the frozen paper.
  await expect(trainee.getByText(prompt)).toBeVisible();
  // The answer key must not be anywhere in what the candidate was sent.
  await expect(trainee.locator('body')).not.toContainText('correctAnswer');

  await trainee.getByRole('radio').first().check();
  await trainee.getByRole('button', { name: 'Submit assessment' }).click();
  // Scoped to the confirmation: the exam bar carries a Submit of its own, and
  // an unscoped match is ambiguous between "open the dialog" and "hand in".
  await trainee
    .getByLabel('Submit your assessment?')
    .getByRole('button', { name: 'Submit', exact: true })
    .click();

  // ── Settled, with no human in the loop ──
  await expect(trainee.getByText(/100(\.0+)?%|passed/i).first()).toBeVisible({ timeout: 20_000 });
  await expectNoReviewWait(trainee);

  // ── And only now, the answer key ──
  // The paper is served stripped while it is being sat and released afterwards,
  // under the same condition that releases the mark. The offer appears on the
  // hand-in screen precisely because the result did.
  await trainee.getByRole('button', { name: /See the paper and answers/i }).click();
  await expect(trainee.getByRole('heading', { name: paperTitle })).toBeVisible();
  await expect(trainee.getByText(prompt)).toBeVisible();
  await expect(trainee.getByText('Correct answer').first()).toBeVisible();
  await expect(trainee.getByText('Correct', { exact: true }).first()).toBeVisible();

  // Where the marks went. A total says whether they passed; this says what to
  // work on, and it is the reason a paper is written in sections at all.
  await expect(trainee.getByText('By section')).toBeVisible();
  const breakdown = trainee.locator('.cr-table').filter({ hasText: 'Section 1' });
  await expect(breakdown).toContainText('Section 2');
  // Nothing outstanding on an all-auto paper: every mark was decided at hand-in.
  await expect(breakdown.getByText('—')).toHaveCount(2);

  await authorCtx.close();
  await traineeCtx.close();
});

/**
 * An all-auto paper must not tell the candidate to wait for a marker. That
 * copy appearing here would mean grading routed it to a queue that will never
 * be cleared, because nothing on the paper needs a person.
 */
async function expectNoReviewWait(page: Page): Promise<void> {
  await expect(page.getByText(/waiting for (a )?review/i)).toHaveCount(0);
}
