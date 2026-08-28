import { Router } from 'express';
import { requirePermission } from '@crystal/auth/server';
import { asyncHandler } from '../../middleware/errors';
import { query, uuidParam } from '../../lib/validate';
import { searchDirectory } from '../../lib/directory';
import * as service from './assessments.service';
import {
  assessmentListQuerySchema,
  batchListQuerySchema,
  directorySearchSchema,
  assessmentFromSectionsSchema,
  createAssessmentSchema,
  createBatchSchema,
  createSectionSchema,
  enrollUsersSchema,
  enrollmentListQuerySchema,
  setSectionQuestionsSchema,
  updateAssessmentSchema,
  updateBatchSchema,
  updateSectionSchema,
} from './assessments.schemas';

/**
 * Assessment authoring: papers, their sections, and the batches people sit them
 * in.
 *
 * Sections are guarded by `assessment.assessment.update` rather than keys of
 * their own — a section is part of the paper, and a caller who may edit the
 * assessment but not its sections cannot finish the job. Permission keys are
 * permanent (RBAC.md §3 rule P5), so inventing `assessment.section.*` here would
 * commit us to it forever.
 *
 * Archiving takes `assessment.assessment.publish` for the same reason: it is the
 * other half of the release lifecycle, and withdrawing a live paper is not
 * something a caller who only holds `update` should be able to do.
 */

export const assessmentRouter: Router = Router();

const canRead = requirePermission('assessment.assessment.read');
const canCreate = requirePermission('assessment.assessment.create');
const canUpdate = requirePermission('assessment.assessment.update');
const canDelete = requirePermission('assessment.assessment.delete');
const canPublish = requirePermission('assessment.assessment.publish');

const canReadBatch = requirePermission('assessment.batch.read');
const canCreateBatch = requirePermission('assessment.batch.create');
const canUpdateBatch = requirePermission('assessment.batch.update');

// ─── Assessments ────────────────────────────────────────────────────────────

assessmentRouter.get(
  '/assessments',
  canRead,
  asyncHandler(async (req, res) => {
    // `forMe=true` asks "which of these can I sit, and when", which only makes
    // sense about yourself — so it is always the caller, never an id in the
    // query. A parameter naming somebody else would be an enrolment oracle.
    const q = query(req, assessmentListQuerySchema);
    res.json(await service.listAssessments(q, q.forMe ? req.user.id : undefined));
  }),
);

assessmentRouter.get(
  '/assessments/:id',
  canRead,
  asyncHandler(async (req, res) => {
    // Everybody who may see the catalogue may read a paper's shape. Its
    // questions are a separate resource with a separate key, and a candidate
    // holds `assessment.read` — so without this check a trainee can study the
    // paper before sitting it.
    const includeQuestions = req.user.can('assessment.question.read');
    res.json({ data: await service.getAssessment(uuidParam(req), { includeQuestions }) });
  }),
);

assessmentRouter.post(
  '/assessments',
  canCreate,
  asyncHandler(async (req, res) => {
    const body = createAssessmentSchema.parse(req.body);
    res.status(201).json({ data: await service.createAssessment(body, req.user.id) });
  }),
);

/**
 * A whole paper in one call — what an imported document becomes.
 *
 * Mounted before `/assessments/:id` would matter if this were a GET; it is a
 * POST to a distinct path, so ordering is not load-bearing here. It takes both
 * `create` and `assessment.question.read`: it names questions from the bank, and
 * a caller who cannot read the bank should not be able to confirm by id which
 * questions are in it.
 */
assessmentRouter.post(
  '/assessments/from-sections',
  canCreate,
  requirePermission('assessment.question.read'),
  asyncHandler(async (req, res) => {
    const body = assessmentFromSectionsSchema.parse(req.body);
    res.status(201).json({ data: await service.createAssessmentFromSections(body, req.user.id) });
  }),
);

assessmentRouter.patch(
  '/assessments/:id',
  canUpdate,
  asyncHandler(async (req, res) => {
    const id = uuidParam(req);
    const body = updateAssessmentSchema.parse(req.body);
    res.json({ data: await service.updateAssessment(id, body) });
  }),
);

assessmentRouter.delete(
  '/assessments/:id',
  canDelete,
  asyncHandler(async (req, res) => {
    await service.removeAssessment(uuidParam(req));
    res.status(204).end();
  }),
);

assessmentRouter.post(
  '/assessments/:id/publish',
  canPublish,
  asyncHandler(async (req, res) => {
    res.json({ data: await service.publishAssessment(uuidParam(req)) });
  }),
);

assessmentRouter.post(
  '/assessments/:id/archive',
  canPublish,
  asyncHandler(async (req, res) => {
    res.json({ data: await service.archiveAssessment(uuidParam(req)) });
  }),
);

// ─── Sections ───────────────────────────────────────────────────────────────

assessmentRouter.post(
  '/assessments/:id/sections',
  canUpdate,
  asyncHandler(async (req, res) => {
    const assessmentId = uuidParam(req);
    const body = createSectionSchema.parse(req.body);
    res.status(201).json({ data: await service.addSection(assessmentId, body) });
  }),
);

assessmentRouter.patch(
  '/sections/:id',
  canUpdate,
  asyncHandler(async (req, res) => {
    const id = uuidParam(req);
    const body = updateSectionSchema.parse(req.body);
    res.json({ data: await service.updateSection(id, body) });
  }),
);

assessmentRouter.delete(
  '/sections/:id',
  canUpdate,
  asyncHandler(async (req, res) => {
    await service.removeSection(uuidParam(req));
    res.status(204).end();
  }),
);

assessmentRouter.put(
  '/sections/:id/questions',
  canUpdate,
  asyncHandler(async (req, res) => {
    const id = uuidParam(req);
    const body = setSectionQuestionsSchema.parse(req.body);
    res.json({ data: await service.replaceSectionQuestions(id, body.questionIds) });
  }),
);

// ─── Batches ────────────────────────────────────────────────────────────────

assessmentRouter.get(
  '/batches',
  canReadBatch,
  asyncHandler(async (req, res) => {
    res.json(await service.listBatches(query(req, batchListQuerySchema)));
  }),
);

assessmentRouter.post(
  '/batches',
  canCreateBatch,
  asyncHandler(async (req, res) => {
    const body = createBatchSchema.parse(req.body);
    res.status(201).json({ data: await service.createBatch(body, req.user.id) });
  }),
);

assessmentRouter.patch(
  '/batches/:id',
  canUpdateBatch,
  asyncHandler(async (req, res) => {
    const id = uuidParam(req);
    const body = updateBatchSchema.parse(req.body);
    res.json({ data: await service.updateBatch(id, body) });
  }),
);

// Enrolment edits the batch's roster rather than creating a resource of its
// own, so it is guarded by `batch.update`, not `batch.create`.
assessmentRouter.post(
  '/batches/:id/enrollments',
  canUpdateBatch,
  asyncHandler(async (req, res) => {
    const id = uuidParam(req);
    const body = enrollUsersSchema.parse(req.body);
    res.status(201).json({ data: await service.enrollUsers(id, body.userIds) });
  }),
);

assessmentRouter.get(
  '/batches/:id/enrollments',
  canReadBatch,
  asyncHandler(async (req, res) => {
    const id = uuidParam(req);
    res.json(await service.listEnrollments(id, query(req, enrollmentListQuerySchema)));
  }),
);

// Keyed by the person, not by an enrolment id: the caller is looking at a
// roster of people and knows who to take off it, not which row that is.
assessmentRouter.delete(
  '/batches/:id/enrollments/:userId',
  canUpdateBatch,
  asyncHandler(async (req, res) => {
    await service.removeEnrollment(uuidParam(req), uuidParam(req, 'userId'));
    res.status(204).end();
  }),
);

/**
 * People to enrol, read from the platform directory.
 *
 * It sits in this module rather than one of its own because enrolling somebody
 * is the only reason this application needs to look a person up by name — and
 * it is guarded by the permission that allows that, not by a read permission.
 * A staff directory is not something an assessment engine should publish to
 * anybody who can see a batch.
 */
assessmentRouter.get(
  '/directory/search',
  canUpdateBatch,
  asyncHandler(async (req, res) => {
    const { q, limit } = directorySearchSchema.parse(req.query);
    res.json({ data: await searchDirectory(q, limit) });
  }),
);
