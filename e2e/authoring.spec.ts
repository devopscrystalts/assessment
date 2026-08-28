import { expect, test } from './fixtures';
import { RUN, gotoApp, signIn } from './fixtures';

/**
 * The authoring half, driven the way an author drives it.
 *
 * These assert what a person can *see and do*, not what a component renders.
 * The paper builder in particular exists because composing and publishing a
 * paper was previously reachable only by hand-written HTTP — so the test that
 * matters is that somebody with a keyboard can get from a question bank to a
 * published paper without curl.
 */

test('signs in without a login screen and lands on the dashboard', async ({ page }) => {
  await signIn(page, 'author');
  await gotoApp(page, './');

  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  // The dev banner is the honest signal that this is not a real session.
  await expect(page.getByText(/Development sign-in/i)).toBeVisible();
});

test('an author builds and publishes a paper that marks itself', async ({ page }) => {
  const prompt = `${RUN} Which service stores objects?`;
  const paperTitle = `${RUN} Instant paper`;

  // ── Write a question ──
  await signIn(page, 'author');
  await gotoApp(page, './questions');
  await page.getByRole('button', { name: 'New question' }).click();

  await page.locator('#q-type').selectOption('MCQ_SINGLE');
  await page.locator('#q-prompt').fill(prompt);
  await page.getByPlaceholder('Option A').fill('Amazon S3');
  await page.getByPlaceholder('Option B').fill('Amazon EC2');
  // One answer is right, so the control is a radio.
  await page.getByRole('radio').first().check();

  await page.getByRole('button', { name: 'Create question' }).click();
  await expect(page.getByText(prompt)).toBeVisible();

  // The list states who marks it — the distinction the MCQ-first path turns on.
  await expect(
    // Filtered by literal text: prompts carry `?` and `.`, and every spec in a
    // run shares the same RUN marker, so a regex here matches too much.
    page.getByRole('row').filter({ hasText: prompt }).getByText('Automatic'),
  ).toBeVisible();

  // ── Build a paper from it ──
  await gotoApp(page, './papers');
  await page.getByRole('button', { name: 'New paper' }).first().click();

  await page.locator('#p-title').fill(paperTitle);
  await page.locator('#p-minutes').fill('10');
  await page.getByRole('button', { name: 'Create' }).click();

  await page.getByRole('button', { name: 'Add a section' }).click();
  await page.getByRole('button', { name: 'Choose questions' }).first().click();

  await page.getByRole('checkbox', { name: prompt }).check();
  await page.getByRole('button', { name: /Use 1 question/ }).click();

  // ── The promise this screen exists to make ──
  await expect(page.getByText('Marks itself')).toBeVisible();
  await expect(
    page.getByText(/candidates get their result the moment they hand in/i),
  ).toBeVisible();

  // ── Publish ──
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText(/This paper is published/i)).toBeVisible();
});

test('an imported paper is built with the sections the document had', async ({ page }) => {
  // The whole point of carrying `section` through the import: what the business
  // has is a paper of named sections, not a heap of questions. Driven through
  // the screen because the last bug on this path — a Word file pasted into the
  // CSV box as raw zip bytes — passed every API test there was.
  const paperTitle = `${RUN} Imported paper`;
  const mcq = `${RUN} Which node starts a workflow?`;
  const short = `${RUN} Explain what a step is for.`;

  await signIn(page, 'author');
  await gotoApp(page, './questions');
  await page.getByRole('button', { name: 'Import' }).click();

  await page.getByRole('textbox', { name: 'Question rows as CSV' }).fill(
    [
      'type,prompt,options,correct,marks,negative_marks,difficulty,rubric,tags,section',
      `MCQ_SINGLE,"${mcq}",Trigger|Report,1,1,0,3,,,Section 1: Objective`,
      `SHORT_ANSWER,"${short}",,,4,0,3,a unit of the flow,,Section 2: Short Answer`,
    ].join('\n'),
  );

  await page.getByRole('button', { name: 'Check the rows' }).click();
  await page.getByRole('button', { name: /Add 2 questions/ }).click();

  // The questions are saved at this point; the paper is offered, not assumed.
  await expect(page.getByText(/2 questions added/i)).toBeVisible();
  await expect(page.getByRole('button', { name: 'No, just the questions' })).toBeVisible();

  await page.locator('#i-title').fill(paperTitle);
  await page.getByRole('button', { name: 'Build the paper' }).click();

  // Lands on Papers, because a draft nobody can find is barely a draft.
  await expect(page.getByText(paperTitle)).toBeVisible();
  // A draft, so its own card offers Build rather than View — the paper is not
  // sittable until a person has read what the import made.
  await page
    .locator('.card')
    .filter({ hasText: paperTitle })
    .getByRole('button', { name: 'Build' })
    .click();

  await expect(page.getByText('Section 1: Objective')).toBeVisible();
  await expect(page.getByText('Section 2: Short Answer')).toBeVisible();
  await expect(page.getByText(mcq)).toBeVisible();
  await expect(page.getByText(short)).toBeVisible();
});

test('a paper carrying free text says results will wait for a person', async ({ page }) => {
  const prompt = `${RUN} Explain S3 durability.`;
  const paperTitle = `${RUN} Reviewed paper`;

  await signIn(page, 'author');
  await gotoApp(page, './questions');
  await page.getByRole('button', { name: 'New question' }).click();
  await page.locator('#q-type').selectOption('SHORT_ANSWER');
  await page.locator('#q-prompt').fill(prompt);
  await page.locator('#q-rubric').fill('eleven nines\ndurability is not availability');
  await page.getByRole('button', { name: 'Create question' }).click();
  await expect(page.getByText(prompt)).toBeVisible();

  await gotoApp(page, './papers');
  await page.getByRole('button', { name: 'New paper' }).first().click();
  await page.locator('#p-title').fill(paperTitle);
  await page.getByRole('button', { name: 'Create' }).click();

  await page.getByRole('button', { name: 'Add a section' }).click();
  await page.getByRole('button', { name: 'Choose questions' }).first().click();
  await page.getByRole('checkbox', { name: prompt }).check();
  await page.getByRole('button', { name: /Use 1 question/ }).click();

  // Said before publishing, because after a batch has sat the paper this is
  // expensive to discover.
  await expect(page.getByText(/need a person/i)).toBeVisible();
  await expect(page.getByText(/held until a reviewer signs it/i)).toBeVisible();
});

/**
 * A candidate must not be able to read the paper before sitting it.
 *
 * This is a leak that hid behind a permission everybody holds:
 * `assessment.assessment.read` is what lists the papers a trainee may sit, and
 * the authoring screen was gated on it — so a trainee could open a published
 * paper and study every question the night before. The assertion is on the
 * outcome, not the guard: no route in, no tile to it, and no question text.
 */
test('a trainee cannot read a paper before sitting it', async ({ page }) => {
  await signIn(page, 'trainee');
  await gotoApp(page, './papers');

  // A route the user cannot reach must 404, not render an empty page.
  await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New paper' })).toHaveCount(0);
  // The seeded paper's wording, from any of the screens behind that route.
  await expect(page.getByText(/scanned documents/i)).toHaveCount(0);

  // Nor a way in from the dashboard: a capability somebody lacks is absent,
  // not disabled (RBAC.md §5).
  await gotoApp(page, './');
  await expect(page.getByRole('link', { name: /Papers/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Proctoring profiles/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Sessions/ })).toHaveCount(0);

  // The thresholds are the marking scheme for integrity, and this is the person
  // being marked by it.
  await gotoApp(page, './proctoring-profiles');
  await expect(page.getByText(/Auto-submit|integrity score|violation/i)).toHaveCount(0);
});
