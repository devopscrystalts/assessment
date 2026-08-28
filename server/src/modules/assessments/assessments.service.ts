import { ForeignKeyConstraintError, UniqueConstraintError, type Transaction } from 'sequelize';
import { ApiError } from '../../middleware/errors';
import { findDirectoryNames } from '../../lib/directory';
import { withTransaction } from '../../lib/transaction';
import { AssessmentStatus, BatchStatus } from '../../../../shared/src/enums';
import { InvalidStateError } from '../../../../shared/src/errors';
import * as repo from './assessments.repository';
import {
  FROZEN_WHEN_PUBLISHED,
  presentAssessment,
  presentAssessmentDetail,
  presentBatch,
  presentEnrollment,
  presentSection,
  presentSectionQuestion,
  type AssessmentListQuery,
  type BatchListQuery,
  type CohortAccess,
  type AssessmentFromSectionsInput,
  type CreateAssessmentInput,
  type CreateBatchInput,
  type CreateSectionInput,
  type EnrollmentListQuery,
  type UpdateAssessmentInput,
  type UpdateBatchInput,
  type UpdateSectionInput,
} from './assessments.schemas';

/**
 * Authoring rules for the paper itself.
 *
 * Two rules earn their place here. The first is publish validation: everything
 * downstream — the snapshot builder, the runner, the scorer — assumes a
 * published assessment has sections, that each section has questions to draw
 * from, and that a section asking for N questions has at least N available.
 * Nothing in the schema enforces any of it, so an assessment that is impossible
 * to sit publishes cleanly and fails against a real candidate.
 *
 * The second is the freeze: once an assessment leaves DRAFT a batch may be
 * scheduled against it and attempts may be in flight. Changing the duration,
 * the pass mark or the section list under them makes two candidates' results
 * incomparable, which is the one thing a validated assessment must never be.
 */

// ─── Shared guards ──────────────────────────────────────────────────────────

/**
 * Load an assessment that may still be edited structurally.
 *
 * ARCHIVED is refused alongside PUBLISHED: an archived paper is the historical
 * record of what people sat, and editing one rewrites history rather than
 * changing a future sitting.
 */
async function loadEditableAssessment(id: string, action: string, transaction?: Transaction) {
  const row = await repo.findAssessmentById(id, transaction);
  if (!row) throw ApiError.notFound('Assessment', id);
  if (row.status !== AssessmentStatus.DRAFT) {
    throw new InvalidStateError('assessment', row.status, action);
  }
  return row;
}

async function requireProctoringProfile(id: string, transaction?: Transaction) {
  const profile = await repo.findProctoringProfileById(id, transaction);
  if (!profile) throw ApiError.notFound('Proctoring profile', id);
}

// ─── Assessments ────────────────────────────────────────────────────────────

export async function listAssessments(q: AssessmentListQuery, forUserId?: string) {
  const page = await repo.listAssessments(q);
  const rows = page.data.map(presentAssessment);

  // Only when somebody is asking about themselves. An author browsing the
  // catalogue is not a candidate, and answering "you are not in a cohort" for
  // every paper they wrote would be noise.
  if (!forUserId) return { ...page, data: rows };

  const access = await cohortAccessFor(page.data.map((a) => a.id), forUserId);
  return {
    ...page,
    data: rows.map((row) => ({ ...row, ...(access.get(row.id) ?? OPEN_ACCESS) })),
  };
}

/**
 * Whether this candidate can sit each paper, and when.
 *
 * Mirrors the rule the runner enforces (`resolveCohort` in the attempts
 * service), and exists so the answer arrives before the click rather than as a
 * refusal after it. Two sources of truth for one rule is a real risk here — the
 * runner is the one that decides, and this must never be more permissive than
 * it is.
 */
const OPEN_ACCESS = { access: 'OPEN' as const, cohort: null };

async function cohortAccessFor(
  assessmentIds: readonly string[],
  userId: string,
): Promise<Map<string, CohortAccess>> {
  const out = new Map<string, CohortAccess>();
  if (assessmentIds.length === 0) return out;

  const [scheduled, enrolled] = await Promise.all([
    repo.findScheduledAssessmentIds(assessmentIds),
    repo.findEnrolledBatchesForUser(assessmentIds, userId),
  ]);

  const byAssessment = new Map<string, typeof enrolled>();
  for (const batch of enrolled) {
    const list = byAssessment.get(batch.assessmentId) ?? [];
    list.push(batch);
    byAssessment.set(batch.assessmentId, list);
  }

  const now = new Date();
  for (const id of assessmentIds) {
    if (!scheduled.has(id)) {
      out.set(id, OPEN_ACCESS);
      continue;
    }

    const mine = byAssessment.get(id) ?? [];
    if (mine.length === 0) {
      out.set(id, { access: 'NOT_ENROLLED', cohort: null });
      continue;
    }

    const open = mine.find(
      (b) => b.status !== BatchStatus.COMPLETED && now >= b.startsAt && now <= b.endsAt,
    );
    const upcoming = mine.find((b) => now < b.startsAt);
    const chosen = open ?? upcoming ?? mine[mine.length - 1];

    out.set(id, {
      access: open ? 'ENROLLED' : upcoming ? 'SCHEDULED' : 'CLOSED',
      cohort: chosen
        ? {
            id: chosen.id,
            name: chosen.name,
            startsAt: chosen.startsAt.toISOString(),
            endsAt: chosen.endsAt.toISOString(),
          }
        : null,
    });
  }

  return out;
}

export async function getAssessment(id: string, { includeQuestions = false } = {}) {
  const row = await repo.findAssessmentById(id);
  if (!row) throw ApiError.notFound('Assessment', id);

  const sections = await repo.findSectionsByAssessment(id);
  const links = await repo.findLinksBySections(sections.map((s) => s.id));
  const questions = await repo.findQuestionsByIds([...new Set(links.map((l) => l.questionId))]);
  const byId = new Map(questions.map((q) => [q.id, q] as const));

  return presentAssessmentDetail(
    row,
    sections.map((section) => ({
      section,
      // `links` is already ordered by `displayOrder`, so filtering preserves the
      // authored order. A link whose question was soft-deleted resolves to
      // nothing and drops out rather than rendering as a hole in the paper.
      questions: links
        .filter((l) => l.sectionId === section.id)
        .flatMap((l) => {
          const question = byId.get(l.questionId);
          return question ? [{ question, displayOrder: l.displayOrder }] : [];
        }),
    })),
    { includeQuestions },
  );
}

export async function createAssessment(input: CreateAssessmentInput, actorId: string) {
  if (input.proctoringProfileId) await requireProctoringProfile(input.proctoringProfileId);

  const row = await repo.createAssessment({
    engine: input.engine,
    assessmentType: input.assessmentType,
    title: input.title,
    description: input.description,
    status: AssessmentStatus.DRAFT,
    proctoringProfileId: input.proctoringProfileId,
    totalDurationSec: input.totalDurationSec,
    // DECIMAL columns are `string` in TS — node-postgres returns numerics as
    // strings, and writing a number here would round-trip as one type and come
    // back as another.
    passPercentage: String(input.passPercentage),
    maxAttempts: input.maxAttempts,
    shuffleSections: input.shuffleSections,
    submissionSpec: input.submissionSpec,
    resultVisibility: input.resultVisibility,
    createdById: actorId,
  });

  return presentAssessment(row);
}

/**
 * A whole paper in one transaction: the assessment, its sections, and the
 * questions in each.
 *
 * This is what an imported document turns into. A training paper is four or five
 * named sections with ten questions in one and two in another, and rebuilding
 * that by hand — create paper, add section, open the picker, find ten of
 * twenty-seven, repeat — is both tedious and the step where the structure the
 * importer just read correctly gets lost.
 *
 * All or nothing, like the import that feeds it. A paper that exists with three
 * of its four sections is worse than no paper: the author has to work out which
 * part is missing, and a half-built draft published by accident is a candidate
 * sitting a paper that is not the one the document described.
 *
 * The questions themselves are *not* touched. They already exist in the bank and
 * belong to it, not to this paper — which is what makes a bank a bank, and what
 * lets the same question appear in next quarter's paper too.
 */
export async function createAssessmentFromSections(
  input: AssessmentFromSectionsInput,
  actorId: string,
) {
  if (input.proctoringProfileId) await requireProctoringProfile(input.proctoringProfileId);

  // Checked before anything is written, and across the whole paper rather than
  // per section: the same question in two sections is a candidate answering it
  // twice for separate marks, and it is far easier to explain here than after
  // somebody notices their score.
  const all = input.sections.flatMap((s) => s.questionIds);
  const duplicated = [...new Set(all.filter((id, i) => all.indexOf(id) !== i))];
  if (duplicated.length > 0) {
    throw ApiError.badRequest('A question may appear in the paper only once', { duplicated });
  }

  return withTransaction(async (t) => {
    const found = await repo.findQuestionsByIds(all, t);
    const known = new Set(found.map((q) => q.id));
    const missing = all.filter((id) => !known.has(id));
    if (missing.length > 0) {
      throw ApiError.badRequest('One or more questions do not exist', { missing });
    }

    const assessment = await repo.createAssessment(
      {
        engine: input.engine,
        assessmentType: input.assessmentType,
        title: input.title,
        description: input.description,
        status: AssessmentStatus.DRAFT,
        proctoringProfileId: input.proctoringProfileId,
        totalDurationSec: input.totalDurationSec,
        passPercentage: String(input.passPercentage),
        maxAttempts: input.maxAttempts,
        shuffleSections: input.shuffleSections,
        submissionSpec: input.submissionSpec,
        resultVisibility: input.resultVisibility,
        createdById: actorId,
      },
      t,
    );

    for (const [index, section] of input.sections.entries()) {
      const row = await repo.createSection(
        {
          assessmentId: assessment.id,
          title: section.title,
          // The order the document had. A paper whose sections came back
          // shuffled would be a strange thing to hand somebody who has just
          // watched it read their own document correctly.
          displayOrder: index,
          weight: '1',
        },
        t,
      );

      await repo.createSectionQuestions(
        section.questionIds.map((questionId, order) => ({
          sectionId: row.id,
          questionId,
          displayOrder: order,
        })),
        t,
      );
    }

    return presentAssessment(assessment);
  });
}

export async function updateAssessment(id: string, input: UpdateAssessmentInput) {
  const row = await repo.findAssessmentById(id);
  if (!row) throw ApiError.notFound('Assessment', id);

  if (row.status !== AssessmentStatus.DRAFT) {
    const frozen = FROZEN_WHEN_PUBLISHED.filter((field) => input[field] !== undefined);
    if (frozen.length > 0) {
      throw new InvalidStateError('assessment', row.status, `change ${frozen.join(', ')} on`);
    }
  }

  if (input.proctoringProfileId) await requireProctoringProfile(input.proctoringProfileId);

  if (input.engine !== undefined) row.engine = input.engine;
  if (input.assessmentType !== undefined) row.assessmentType = input.assessmentType;
  if (input.title !== undefined) row.title = input.title;
  if (input.description !== undefined) row.description = input.description;
  if (input.proctoringProfileId !== undefined) row.proctoringProfileId = input.proctoringProfileId;
  if (input.totalDurationSec !== undefined) row.totalDurationSec = input.totalDurationSec;
  if (input.passPercentage !== undefined) row.passPercentage = String(input.passPercentage);
  if (input.maxAttempts !== undefined) row.maxAttempts = input.maxAttempts;
  if (input.shuffleSections !== undefined) row.shuffleSections = input.shuffleSections;
  if (input.submissionSpec !== undefined) row.submissionSpec = input.submissionSpec;
  if (input.resultVisibility !== undefined) row.resultVisibility = input.resultVisibility;

  await row.save();
  return presentAssessment(row);
}

export async function removeAssessment(id: string) {
  const row = await repo.findAssessmentById(id);
  if (!row) throw ApiError.notFound('Assessment', id);

  const attempts = await repo.countAttemptsForAssessment(id);
  if (attempts > 0) {
    throw ApiError.conflict(
      `This assessment has ${attempts} recorded attempt(s) and cannot be deleted. ` +
        'Archive it instead — it stops being schedulable while the attempts sat against it ' +
        'remain readable.',
      { attempts },
    );
  }

  // The count is the whole guard here. A paranoid `destroy()` is an UPDATE of
  // `deleted_at`, so the ON DELETE RESTRICT on `attempts.assessment_id` never
  // fires and cannot catch an attempt created between the count and the write.
  await row.destroy();
}

// ─── Publishing ─────────────────────────────────────────────────────────────

/** One problem per fixable mistake, so an author sees the whole list at once. */
export interface PublishProblem {
  code: string;
  message: string;
  sectionId?: string;
}

/**
 * Every reason this assessment cannot be sat, not just the first.
 *
 * Structural parameter types rather than model instances: the service never
 * imports a model, and this is the one function worth unit-testing in isolation.
 */
function collectPublishProblems(
  assessment: { totalDurationSec: number },
  sections: { id: string; title: string; questionCount: number | null }[],
  links: { sectionId: string }[],
): PublishProblem[] {
  const problems: PublishProblem[] = [];

  if (sections.length === 0) {
    problems.push({
      code: 'NO_SECTIONS',
      message: 'An assessment needs at least one section before it can be published',
    });
  }

  for (const section of sections) {
    const linked = links.filter((l) => l.sectionId === section.id).length;

    if (linked === 0) {
      problems.push({
        code: 'SECTION_HAS_NO_QUESTIONS',
        sectionId: section.id,
        message: `Section "${section.title}" has no questions linked to it`,
      });
      continue;
    }

    // `questionCount` draws N at random from the pool. Asking for more than the
    // pool holds is unsatisfiable, and the runner would silently serve a short
    // paper — a different exam for the candidate who happens to sit it.
    if (section.questionCount !== null && section.questionCount > linked) {
      problems.push({
        code: 'QUESTION_COUNT_EXCEEDS_POOL',
        sectionId: section.id,
        message:
          `Section "${section.title}" draws ${section.questionCount} questions ` +
          `but only ${linked} are linked to it`,
      });
    }
  }

  if (assessment.totalDurationSec <= 0) {
    problems.push({
      code: 'DURATION_NOT_POSITIVE',
      message: 'totalDurationSec must be greater than zero',
    });
  }

  return problems;
}

export async function publishAssessment(id: string) {
  return withTransaction(async (t) => {
    const row = await repo.findAssessmentById(id, t);
    if (!row) throw ApiError.notFound('Assessment', id);
    if (row.status !== AssessmentStatus.DRAFT) {
      throw new InvalidStateError('assessment', row.status, 'publish');
    }

    const sections = await repo.findSectionsByAssessment(id, t);
    const links = await repo.findLinksBySections(
      sections.map((s) => s.id),
      t,
    );

    const problems = collectPublishProblems(row, sections, links);
    if (problems.length > 0) {
      throw ApiError.badRequest(
        `This assessment is not ready to publish — ${problems.length} problem(s) found.`,
        problems,
      );
    }

    row.status = AssessmentStatus.PUBLISHED;
    await row.save({ transaction: t });
    return presentAssessment(row);
  });
}

export async function archiveAssessment(id: string) {
  const row = await repo.findAssessmentById(id);
  if (!row) throw ApiError.notFound('Assessment', id);
  if (row.status !== AssessmentStatus.PUBLISHED) {
    throw new InvalidStateError('assessment', row.status, 'archive');
  }

  row.status = AssessmentStatus.ARCHIVED;
  await row.save();
  return presentAssessment(row);
}

// ─── Sections ───────────────────────────────────────────────────────────────

export async function addSection(assessmentId: string, input: CreateSectionInput) {
  return withTransaction(async (t) => {
    await loadEditableAssessment(assessmentId, 'add a section to', t);

    const displayOrder =
      input.displayOrder ?? (await repo.highestSectionOrder(assessmentId, t)) + 1;

    try {
      const row = await repo.createSection(
        {
          assessmentId,
          title: input.title,
          displayOrder,
          durationSec: input.durationSec,
          questionCount: input.questionCount,
          shuffle: input.shuffle,
          weight: String(input.weight),
        },
        t,
      );
      return presentSection(row);
    } catch (e) {
      throw asDisplayOrderConflict(e, displayOrder);
    }
  });
}

export async function updateSection(sectionId: string, input: UpdateSectionInput) {
  return withTransaction(async (t) => {
    const section = await repo.findSectionById(sectionId, t);
    if (!section) throw ApiError.notFound('Section', sectionId);
    await loadEditableAssessment(section.assessmentId, 'change a section of', t);

    if (input.title !== undefined) section.title = input.title;
    if (input.displayOrder !== undefined) section.displayOrder = input.displayOrder;
    if (input.durationSec !== undefined) section.durationSec = input.durationSec;
    if (input.questionCount !== undefined) section.questionCount = input.questionCount;
    if (input.shuffle !== undefined) section.shuffle = input.shuffle;
    if (input.weight !== undefined) section.weight = String(input.weight);

    try {
      await section.save({ transaction: t });
    } catch (e) {
      throw asDisplayOrderConflict(e, section.displayOrder);
    }
    return presentSection(section);
  });
}

/**
 * `sections_assessment_order_unique` covers soft-deleted rows too, so a
 * collision can be with a section the author cannot even see. Saying which slot
 * is taken is the difference between a fixable message and a mystery 500.
 */
function asDisplayOrderConflict(e: unknown, displayOrder: number): unknown {
  if (e instanceof UniqueConstraintError) {
    return ApiError.conflict(
      `Display order ${displayOrder} is already taken by another section of this assessment ` +
        '(including one that was deleted). Choose a different order.',
      { displayOrder },
    );
  }
  return e;
}

export async function removeSection(sectionId: string) {
  return withTransaction(async (t) => {
    const section = await repo.findSectionById(sectionId, t);
    if (!section) throw ApiError.notFound('Section', sectionId);
    await loadEditableAssessment(section.assessmentId, 'remove a section from', t);

    // Soft delete. The `section_questions` rows survive with it — the FK's
    // CASCADE only fires on a hard delete — so restoring the section restores
    // the question list it was authored with.
    await section.destroy({ transaction: t });
  });
}

export async function replaceSectionQuestions(sectionId: string, questionIds: string[]) {
  return withTransaction(async (t) => {
    const section = await repo.findSectionById(sectionId, t);
    if (!section) throw ApiError.notFound('Section', sectionId);
    await loadEditableAssessment(section.assessmentId, 'change the questions of', t);

    // `section_questions_unique (section_id, question_id)` would reject this as
    // a 500 mid-insert, after the delete has already emptied the section.
    const duplicated = [...new Set(questionIds.filter((id, i) => questionIds.indexOf(id) !== i))];
    if (duplicated.length > 0) {
      throw ApiError.badRequest('A question may appear in a section only once', { duplicated });
    }

    const found = await repo.findQuestionsByIds(questionIds, t);
    const byId = new Map(found.map((q) => [q.id, q] as const));
    const missing = questionIds.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      throw ApiError.badRequest('One or more questions do not exist', { missing });
    }

    await repo.deleteSectionQuestions(sectionId, t);
    // `display_order` is the array index: the client sends the order it wants by
    // sending the list in that order, and cannot desynchronise the two.
    await repo.createSectionQuestions(
      questionIds.map((questionId, index) => ({ sectionId, questionId, displayOrder: index })),
      t,
    );

    return {
      ...presentSection(section),
      questions: questionIds.flatMap((id, index) => {
        const question = byId.get(id);
        return question ? [presentSectionQuestion(question, index)] : [];
      }),
    };
  });
}

// ─── Batches ────────────────────────────────────────────────────────────────

export async function listBatches(q: BatchListQuery) {
  const page = await repo.listBatches(q);
  const counts = await repo.countEnrollmentsByBatch(page.data.map((b) => b.id));
  return {
    ...page,
    data: page.data.map((row) => ({
      ...presentBatch(row),
      // The one fact that decides whether a cohort is ready to run, so it
      // belongs on the row rather than behind a click into each one.
      enrolledCount: counts.get(row.id) ?? 0,
    })),
  };
}

export async function createBatch(input: CreateBatchInput, actorId: string) {
  const assessment = await repo.findAssessmentById(input.assessmentId);
  if (!assessment) throw ApiError.notFound('Assessment', input.assessmentId);

  const row = await repo.createBatch({
    assessmentId: input.assessmentId,
    name: input.name,
    status: input.status,
    mode: input.mode,
    startsAt: new Date(input.startsAt),
    endsAt: new Date(input.endsAt),
    maxConcurrent: input.maxConcurrent,
    maxEnrollments: input.maxEnrollments,
    featureOverrides: input.featureOverrides,
    costBudget: input.costBudget === null ? null : String(input.costBudget),
    createdById: actorId,
  });

  return presentBatch(row);
}

export async function updateBatch(id: string, input: UpdateBatchInput) {
  const row = await repo.findBatchById(id);
  if (!row) throw ApiError.notFound('Batch', id);

  // `batches_window_valid CHECK (ends_at > starts_at)` is checked against the
  // merged row: a patch moving only `endsAt` is still capable of inverting the
  // window, and the constraint violation would surface as a 500.
  const startsAt = input.startsAt === undefined ? row.startsAt : new Date(input.startsAt);
  const endsAt = input.endsAt === undefined ? row.endsAt : new Date(input.endsAt);
  if (endsAt <= startsAt) {
    throw ApiError.badRequest('endsAt must be after startsAt', {
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
    });
  }

  if (input.name !== undefined) row.name = input.name;
  if (input.status !== undefined) row.status = input.status;
  if (input.mode !== undefined) row.mode = input.mode;
  row.startsAt = startsAt;
  row.endsAt = endsAt;
  // Seat ceilings are stored, never enforced here: the attempt runner owns the
  // leases that make `maxConcurrent` real.
  if (input.maxConcurrent !== undefined) row.maxConcurrent = input.maxConcurrent;
  if (input.maxEnrollments !== undefined) row.maxEnrollments = input.maxEnrollments;
  if (input.featureOverrides !== undefined) row.featureOverrides = input.featureOverrides;
  if (input.costBudget !== undefined) {
    row.costBudget = input.costBudget === null ? null : String(input.costBudget);
  }

  await row.save();
  return presentBatch(row);
}

// ─── Enrollments ────────────────────────────────────────────────────────────

/**
 * Bulk enrol, idempotently.
 *
 * Re-enrolling somebody is a no-op, not a conflict: the caller is usually a
 * spreadsheet paste or a group sync, and failing the whole request because one
 * of two hundred people was already on the list is useless behaviour.
 */
export async function enrollUsers(batchId: string, userIds: string[]) {
  return withTransaction(async (t) => {
    const batch = await repo.findBatchById(batchId, t);
    if (!batch) throw ApiError.notFound('Batch', batchId);

    const requested = [...new Set(userIds)];
    const existing = await repo.findEnrollments(batchId, requested, t);
    const already = new Set(existing.map((e) => e.userId));
    const toCreate = requested.filter((userId) => !already.has(userId));

    // `maxEnrollments` is an authoring-side cap on the roster, not a seat
    // ceiling — nothing else in the system reads it, so this endpoint is the
    // only place it can mean anything.
    if (batch.maxEnrollments !== null && toCreate.length > 0) {
      const total = await repo.countEnrollments(batchId, t);
      if (total + toCreate.length > batch.maxEnrollments) {
        throw ApiError.conflict(
          `This batch allows ${batch.maxEnrollments} enrollment(s); it already has ${total} ` +
            `and ${toCreate.length} more were requested.`,
          { maxEnrollments: batch.maxEnrollments, enrolled: total, requested: toCreate.length },
        );
      }
    }

    try {
      await repo.createEnrollments(
        toCreate.map((userId) => ({ batchId, userId })),
        t,
      );
    } catch (e) {
      // `batch_enrollments.user_id` references `core.users(id)`. This
      // application may only SELECT from `core` and has no User model, so an id
      // for somebody who does not exist can only be caught by the FK.
      if (e instanceof ForeignKeyConstraintError) {
        throw ApiError.badRequest(
          'One or more user ids are not Crystal One users and could not be enrolled.',
        );
      }
      throw e;
    }

    return {
      batchId,
      requested: requested.length,
      enrolled: toCreate.length,
      alreadyEnrolled: already.size,
    };
  });
}

/**
 * Take somebody off a roster.
 *
 * Refused once they have sat in this batch: the attempt points at the batch, and
 * removing the enrolment would leave a sitting with nobody enrolled for it — a
 * roster that no longer explains its own results. Voiding the attempt is the
 * honest way to undo that, and it is a different decision.
 */
export async function removeEnrollment(batchId: string, userId: string) {
  return withTransaction(async (t) => {
    const batch = await repo.findBatchById(batchId, t);
    if (!batch) throw ApiError.notFound('Batch', batchId);

    const sat = await repo.countAttemptsInBatch(batchId, userId, t);
    if (sat > 0) {
      throw ApiError.conflict(
        'This person has already sat in this session, so they cannot be removed from it.',
        { batchId, userId, attempts: sat },
      );
    }

    const removed = await repo.deleteEnrollment(batchId, userId, t);
    if (removed === 0) throw ApiError.notFound('Enrollment', userId);
    return { batchId, userId };
  });
}

/**
 * The roster, with names.
 *
 * A list of UUIDs is not a roster anybody can check. Names come from
 * `core.v_employee_directory` (DATABASE.md §9) and are null when the directory
 * cannot answer — never the id dressed up as a name.
 */
export async function listEnrollments(batchId: string, q: EnrollmentListQuery) {
  const batch = await repo.findBatchById(batchId);
  if (!batch) throw ApiError.notFound('Batch', batchId);

  const page = await repo.listEnrollments(batchId, q);
  const people = await findDirectoryNames(page.data.map((e) => e.userId));

  return {
    ...page,
    data: page.data.map((row) => {
      const person = people.get(row.userId);
      return {
        ...presentEnrollment(row),
        name: person?.name ?? null,
        employeeId: person?.employeeId ?? null,
        designation: person?.designation ?? null,
      };
    }),
  };
}
