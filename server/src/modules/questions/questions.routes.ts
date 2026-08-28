import express, { Router } from 'express';
import { requirePermission } from '@crystal/auth/server';
import { ApiError, asyncHandler } from '../../middleware/errors';
import { query, uuidParam } from '../../lib/validate';
import { uuidSchema } from '../../../../shared/src/schemas/common';
import * as service from './questions.service';
import { IMPORT_TEMPLATE } from './questions.import';
import {
  draftSchema,
  importSchema,
  bankListQuerySchema,
  createBankSchema,
  createQuestionSchema,
  questionListQuerySchema,
  updateBankSchema,
  updateQuestionSchema,
} from './questions.schemas';

/**
 * Question bank and question authoring.
 *
 * Banks are guarded by the question permissions rather than a set of their own:
 * a bank is a folder for questions, and a caller who may create questions but
 * not the folder to file them in cannot finish the job. Permission keys are
 * permanent (RBAC.md §3 rule P5), so inventing `assessment.bank.*` here would
 * commit us to it forever.
 */

export const questionRouter: Router = Router();

const canRead = requirePermission('assessment.question.read');
const canCreate = requirePermission('assessment.question.create');
const canUpdate = requirePermission('assessment.question.update');
const canDelete = requirePermission('assessment.question.delete');

// ─── Question banks ─────────────────────────────────────────────────────────

questionRouter.get(
  '/question-banks',
  canRead,
  asyncHandler(async (req, res) => {
    res.json(await service.listBanks(query(req, bankListQuerySchema)));
  }),
);

questionRouter.post(
  '/question-banks',
  canCreate,
  asyncHandler(async (req, res) => {
    const body = createBankSchema.parse(req.body);
    res.status(201).json({ data: await service.createBank(body, req.user.id) });
  }),
);

questionRouter.patch(
  '/question-banks/:id',
  canUpdate,
  asyncHandler(async (req, res) => {
    const id = uuidParam(req);
    const body = updateBankSchema.parse(req.body);
    res.json({ data: await service.updateBank(id, body) });
  }),
);

questionRouter.delete(
  '/question-banks/:id',
  canDelete,
  asyncHandler(async (req, res) => {
    await service.removeBank(uuidParam(req));
    res.status(204).end();
  }),
);

// ─── Questions ──────────────────────────────────────────────────────────────

questionRouter.get(
  '/questions',
  canRead,
  asyncHandler(async (req, res) => {
    res.json(await service.listQuestions(query(req, questionListQuerySchema)));
  }),
);

// ─── Bulk import ────────────────────────────────────────────────────────────
//
// Registered before `/questions/:id`. Express matches in declaration order, so
// with the parameterised route first, `GET /questions/import/template` binds
// `id` to the literal "import" and fails as an invalid UUID.

questionRouter.get(
  '/questions/import/template',
  canRead,
  asyncHandler(async (_req, res) => {
    // Served rather than documented: an author who can download a filled-in
    // example does not have to infer the format from a table in a wiki.
    res.type('text/csv').send(IMPORT_TEMPLATE);
  }),
);

/**
 * The paper itself, as a raw body — a PDF or the Word file it was written in.
 *
 * `express.raw` rather than a multipart parser: this endpoint takes exactly one
 * file and nothing else, so multipart would add a dependency, a temp-file path
 * and a cleanup obligation to avoid sending a `Content-Type` header. The limit
 * is per-route — the global JSON limit is 2 MB and a question paper is bigger.
 *
 * The path is still `/import/pdf`. Renaming it would break a URL that is
 * already in use for no gain: which kind of document arrived is decided by
 * sniffing the bytes, not by the path or the header, so the endpoint was never
 * really about PDFs.
 */
questionRouter.post(
  '/questions/import/pdf',
  canCreate,
  express.raw({
    type: [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/octet-stream',
    ],
    limit: '20mb',
  }),
  asyncHandler(async (req, res) => {
    const body = req.body as Buffer | undefined;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      throw ApiError.badRequest(
        'Send the paper as the request body, with Content-Type: application/pdf for a PDF or ' +
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document for a Word file.',
      );
    }
    const bankId = typeof req.query.bankId === 'string' ? uuidSchema.parse(req.query.bankId) : null;
    res.json({ data: await service.previewPdfImport(new Uint8Array(body), bankId) });
  }),
);

/**
 * Draft questions from material, guarded by `assessment.question.generate` —
 * the permission the manifest already declares for exactly this ("Use AI to
 * draft questions from supplied material"). Nothing is written; the result goes
 * through the ordinary import preview and commit.
 */
questionRouter.post(
  '/questions/draft',
  requirePermission('assessment.question.generate'),
  asyncHandler(async (req, res) => {
    const body = draftSchema.parse(req.body);
    res.json({
      data: await service.draftFromMaterial({
        text: body.text,
        count: body.count,
        bankId: body.bankId ?? null,
      }),
    });
  }),
);

questionRouter.post(
  '/questions/draft/pdf',
  requirePermission('assessment.question.generate'),
  express.raw({ type: ['application/pdf', 'application/octet-stream'], limit: '20mb' }),
  asyncHandler(async (req, res) => {
    const body = req.body as Buffer | undefined;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      throw ApiError.badRequest('Send the PDF as the request body with Content-Type: application/pdf.');
    }
    const count = Number(req.query.count);
    res.json({
      data: await service.draftFromMaterial({
        pdf: new Uint8Array(body),
        count: Number.isFinite(count) && count > 0 ? Math.min(20, Math.trunc(count)) : 8,
        bankId: typeof req.query.bankId === 'string' ? uuidSchema.parse(req.query.bankId) : null,
      }),
    });
  }),
);

/** So the UI can hide the button rather than offer something that always fails. */
questionRouter.get(
  '/questions/draft/status',
  canRead,
  asyncHandler(async (_req, res) => {
    res.json({ data: { enabled: service.isDraftingEnabled() } });
  }),
);

questionRouter.post(
  '/questions/import/preview',
  canCreate,
  asyncHandler(async (req, res) => {
    const body = importSchema.parse(req.body);
    res.json({ data: await service.previewImport(body.csv, body.bankId ?? null) });
  }),
);

questionRouter.post(
  '/questions/import',
  canCreate,
  asyncHandler(async (req, res) => {
    const body = importSchema.parse(req.body);
    res.status(201).json({ data: await service.commitImport(body.csv, body.bankId ?? null, req.user.id) });
  }),
);

// ─── Single questions ───────────────────────────────────────────────────────

questionRouter.get(
  '/questions/:id',
  canRead,
  asyncHandler(async (req, res) => {
    res.json({ data: await service.getQuestion(uuidParam(req)) });
  }),
);

questionRouter.post(
  '/questions',
  canCreate,
  asyncHandler(async (req, res) => {
    const body = createQuestionSchema.parse(req.body);
    res.status(201).json({ data: await service.createQuestion(body, req.user.id) });
  }),
);

questionRouter.patch(
  '/questions/:id',
  canUpdate,
  asyncHandler(async (req, res) => {
    const id = uuidParam(req);
    const body = updateQuestionSchema.parse(req.body);
    res.json({ data: await service.updateQuestion(id, body) });
  }),
);

questionRouter.delete(
  '/questions/:id',
  canDelete,
  asyncHandler(async (req, res) => {
    await service.removeQuestion(uuidParam(req));
    res.status(204).end();
  }),
);
