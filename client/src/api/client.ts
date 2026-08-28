/**
 * Typed API client.
 *
 * One place that knows how to attach the bearer token and unwrap the
 * `{ data }` / `{ error }` envelope, so no component ever handles a raw fetch.
 */

export interface ApiErrorBody {
  code: string;
  message: string;
  required?: string | string[];
  details?: unknown;
}

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody,
  ) {
    super(body.message);
    this.name = 'ApiClientError';
  }

  /** True when the caller is authenticated but lacks the permission. */
  get isForbidden(): boolean {
    return this.status === 403;
  }

  get isUnauthenticated(): boolean {
    return this.status === 401;
  }
}

const BASE = '/api/assessment';

export async function apiFetch<T>(
  path: string,
  opts: RequestInit & { token?: string | null; raw?: boolean } = {},
): Promise<T> {
  const { token, headers, raw = false, ...rest } = opts;

  const res = await fetch(`${BASE}${path}`, {
    ...rest,
    headers: {
      ...(rest.body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
  });

  if (res.status === 204) return undefined as T;

  const text = await res.text();
  let payload: unknown;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    // A non-JSON body means something upstream failed — a proxy error page, a
    // crashed process. Surface it rather than throwing an opaque parse error.
    throw new ApiClientError(res.status, {
      code: 'INVALID_RESPONSE',
      message: text.slice(0, 200) || `Request failed with status ${res.status}`,
    });
  }

  if (!res.ok) {
    const body = (payload as { error?: ApiErrorBody })?.error ?? {
      code: 'UNKNOWN',
      message: `Request failed with status ${res.status}`,
    };
    throw new ApiClientError(res.status, body);
  }

  // Endpoints return { data }, but health returns a bare object. `raw` keeps
  // the whole body: a list response's `meta` is the pagination state, and
  // unwrapping to `data` would leave a pager thinking every result set was one
  // page long.
  if (raw) return payload as T;
  const envelope = payload as { data?: T };
  return (envelope?.data ?? payload) as T;
}

// ─── Endpoint types ─────────────────────────────────────────────────────────

export interface ProctoringProfile {
  id: string;
  code: string;
  name: string;
  description: string | null;
  rules: Record<string, unknown>;
  isSystem: boolean;
}

export interface ProviderConfigRow {
  id: string;
  kind: string;
  adapterKey: string;
  priority: number;
  isEnabled: boolean;
  config: Record<string, unknown>;
  hasCredentials: boolean;
}

export interface ProviderHealth {
  kind: string;
  adapterKey: string;
  ok: boolean;
  latencyMs?: number;
  error?: string;
}

export interface ReadinessReport {
  status: 'ok' | 'degraded' | 'down';
  app: string;
  checks: {
    database: { ok: boolean; latencyMs: number; version?: string; error?: string };
    providers?: ProviderHealth[];
  };
}

// ─── The exam loop ──────────────────────────────────────────────────────────

export type QuestionType =
  | 'MCQ_SINGLE'
  | 'MCQ_MULTI'
  | 'TRUE_FALSE'
  | 'MATCH_FOLLOWING'
  | 'SHORT_ANSWER'
  | 'SCENARIO'
  | 'PRACTICAL'
  | 'ORAL_VIVA';

export type AttemptStatus =
  | 'SCHEDULED'
  | 'IN_PROGRESS'
  | 'SUBMITTED'
  | 'AUTO_SUBMITTED'
  | 'EVALUATING'
  | 'PENDING_REVIEW'
  | 'COMPLETED'
  | 'ABANDONED'
  | 'VOIDED';

export interface McqOption {
  id: string;
  text: string;
}

/**
 * A question as the candidate receives it.
 *
 * There is deliberately no `correctAnswer`, `rubric` or `modelAnswer` field —
 * the server strips all three from the snapshot, and declaring them here would
 * invite a component to read a property that must never arrive.
 */
export interface PaperQuestion {
  id: string;
  sectionId: string;
  order: number;
  type: QuestionType;
  prompt: string;
  promptMedia: Record<string, unknown>;
  options: McqOption[];
  /** MATCH_FOLLOWING only: the right-hand values, shuffled. */
  matchChoices?: string[];
  maxScore: string;
  negativeMarks: string;
  timeLimitSec: number | null;
}

export interface PaperSection {
  id: string;
  title: string;
  displayOrder: number;
  durationSec: number | null;
  weight: string;
  questionIds: string[];
}

export interface Paper {
  version: number;
  builtAt: string;
  totalMaxScore: string;
  sections: PaperSection[];
  questions: PaperQuestion[];
}

export interface SavedResponse {
  questionId: string;
  answer: Record<string, unknown>;
  timeSpentSec: number;
  answeredAt: string | null;
}

export interface Attempt {
  id: string;
  userId: string;
  assessmentId: string;
  batchId: string | null;
  mode: string;
  status: AttemptStatus;
  attemptNumber: number;
  startedAt: string | null;
  submittedAt: string | null;
  expiresAt: string | null;
  paper?: Paper;
  responses?: SavedResponse[];
  /**
   * The proctoring switches in force, from the assessment's profile.
   *
   * Only the switches — the integrity weights and thresholds stay server-side,
   * because publishing how the score is calculated is publishing how to stay
   * under it. `{}` means unmonitored.
   */
  proctoring?: Record<string, boolean | number | undefined>;
  /**
   * The candidate's own mark, when the paper says they may see it.
   *
   * A withheld result carries no fields at all rather than nulls — there is no
   * way for this client to render a number it was not given, which is the
   * point.
   */
  result?: AttemptResult;
}

export type AttemptResult =
  | { visible: false; reason: 'NEVER' | 'NOT_SETTLED' }
  | {
      visible: true;
      totalScore: string | null;
      maxScore: string | null;
      percentage: string | null;
      isPassed: boolean | null;
    };

/** One question as the candidate reads it back afterwards. */
export interface ReviewedQuestion {
  questionId: string;
  order: number;
  sectionTitle: string | null;
  type: QuestionType;
  prompt: string;
  options: unknown[];
  maxScore: string;
  answer: Record<string, unknown> | null;
  transcript: string | null;
  score: string | null;
  isCorrect: boolean | null;
  feedback: string | null;
  /** Null for anything a person marks — a rubric is not an answer key. */
  correctAnswer: unknown;
}

/**
 * The paper afterwards.
 *
 * Withheld and released are different shapes, not one shape with empty fields:
 * there is no way for this client to render an answer key it was not given.
 */
export type AttemptReview =
  | { available: false; reason: 'NEVER' | 'NOT_SETTLED'; result: AttemptResult }
  | {
      available: true;
      attempt: Attempt;
      assessmentTitle: string | null;
      result: AttemptResult;
      questions: ReviewedQuestion[];
      sections: SectionScore[];
    };

/**
 * Where the marks went, section by section.
 *
 * `awaiting` is kept apart from `score` on purpose: marks nobody has awarded
 * yet are not marks that were lost, and a single figure cannot say which.
 */
export interface SectionScore {
  title: string | null;
  questionCount: number;
  marked: number;
  score: string;
  maxScore: string;
  awaiting: string;
}

export interface Heartbeat {
  attemptId: string;
  status: AttemptStatus;
  serverTime: string;
  expiresAt: string | null;
  secondsRemaining: number;
  seatHeld?: boolean;
}

/**
 * Whether this candidate may sit a paper, and when.
 *
 * OPEN means the paper is not run as cohorts at all. The rest describe a
 * candidate's standing against the sessions it does run — the server decides,
 * this only renders the answer.
 */
export type CohortAccess = 'OPEN' | 'ENROLLED' | 'SCHEDULED' | 'CLOSED' | 'NOT_ENROLLED';

export interface CohortSummary {
  id: string;
  name: string;
  startsAt: string;
  endsAt: string;
}

export interface AssessmentSummary {
  id: string;
  title: string;
  description: string | null;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  totalDurationSec: number;
  passPercentage: string;
  maxAttempts: number;
  resultVisibility: string;
  /** Present only when the list was asked with `forMe`. */
  access?: CohortAccess;
  cohort?: CohortSummary | null;
}

export type BatchStatus = 'DRAFT' | 'SCHEDULED' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED';

/** A scheduled session of a paper — who sits it, and inside which window. */
export interface BatchRow {
  id: string;
  assessmentId: string;
  name: string;
  status: BatchStatus;
  mode: 'PRACTICE' | 'OFFICIAL';
  startsAt: string;
  endsAt: string;
  maxConcurrent: number;
  maxEnrollments: number | null;
  featureOverrides: Record<string, unknown>;
  costBudget: string | null;
  createdById: string;
  createdAt: string;
  updatedAt: string;
  enrolledCount: number;
}

/** A person on a roster. Name is null when the directory could not resolve them. */
export interface EnrollmentRow {
  id: string;
  batchId: string;
  userId: string;
  invitedAt: string;
  createdAt: string;
  name: string | null;
  employeeId: string | null;
  designation: string | null;
}

export interface DirectoryPerson {
  id: string;
  name: string;
  employeeId: string | null;
  designation: string | null;
}

/**
 * The paper as an author sees it while building.
 *
 * `presentSectionQuestion` on the server deliberately omits `correctAnswer`,
 * `rubric` and `modelAnswer`: these routes are guarded by
 * `assessment.assessment.read`, which is not `assessment.question.read`.
 */
export interface SectionQuestion {
  questionId: string;
  displayOrder: number;
  type: QuestionType;
  prompt: string;
  maxScore: string;
  difficulty: number;
  isActive: boolean;
}

export interface AssessmentSection {
  id: string;
  title: string;
  displayOrder: number;
  durationSec: number | null;
  weight: string;
  questions: SectionQuestion[];
}

export interface AssessmentDetail extends AssessmentSummary {
  proctoringProfileId: string | null;
  sections: AssessmentSection[];
}

export interface Paginated<T> {
  data: T[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
}

export interface ResultRow {
  id: string;
  userId: string;
  candidateName: string | null;
  employeeId: string | null;
  assessmentId: string;
  assessmentTitle: string | null;
  attemptNumber: number;
  status: AttemptStatus;
  reviewStatus: string;
  submittedAt: string | null;
  /** Null until the attempt settles — a pending result has no final value. */
  totalScore: string | null;
  maxScore: string | null;
  percentage: string | null;
  isPassed: boolean | null;
  /**
   * Why an attempt is flagged, not just that it is.
   *
   * Recomputed server-side from the frozen events against the current profile
   * weighting, so a retuned threshold is reflected without rewriting history.
   */
  integrity: {
    score: number;
    verdict: 'CLEAN' | 'SUSPICIOUS' | 'COMPROMISED';
    requiresReview: boolean;
    breakdown: { type: string; count: number; penalty: number }[];
  };
}

export interface ResultsSummary {
  submitted: number;
  awaitingReview: number;
  completed: number;
  passed: number;
  /** Null, not 0, when nothing has completed. */
  passRate: number | null;
}

/** One sitting in progress, as an invigilator sees it. */
export interface LiveAttempt {
  attemptId: string;
  userId: string;
  candidateName: string | null;
  employeeId: string | null;
  assessmentId: string;
  assessmentTitle: string | null;
  startedAt: string | null;
  expiresAt: string | null;
  score: number;
  verdict: 'CLEAN' | 'SUSPICIOUS' | 'COMPROMISED';
  requiresReview: boolean;
  /** What drove the score, so the row says why and not only how much. */
  breakdown: { type: string; count: number; penalty: number }[];
  eventCount: number;
  lastEventAt: string | null;
  lastEventType: string | null;
}

export interface DraftResult {
  csv: string;
  report: ImportReport;
  /** Which adapter answered — shown so a draft is never mistaken for authored. */
  generatedBy: string;
  caveat: string;
}

export interface PdfExtraction {
  pages: number;
  /** What was read, as an editable CSV — the author corrects it before committing. */
  csv: string;
  report: ImportReport;
  /** Blocks the parser saw but would not guess at, rather than mis-keying them. */
  unparsed: { line: number; text: string }[];
  /**
   * What the parser made of the paper's shape.
   *
   * `expected` is the count the section header itself declares — "10 × 1 = 10
   * Marks" says ten. Showing found against expected lets an author check the
   * import against the document in their other hand in about a second.
   */
  sections: { title: string; type: string; found: number; expected: number | null }[];
}

/**
 * The shape the imported document had, with the ids of the questions that were
 * just written into it.
 *
 * Returned by the commit rather than derived in the browser from row order: the
 * server is the only place that knows which id belongs to which row, and a
 * mis-zipped array here would build a paper whose sections hold the wrong
 * questions. Empty for any file that never named a section.
 */
export interface ImportedSection {
  title: string;
  questionIds: string[];
}

export interface ImportReport {
  totalRows: number;
  validRows: number;
  results: {
    line: number;
    ok: boolean;
    errors: string[];
    summary?: { type: string; prompt: string; marks: number };
  }[];
}

/** The queue is grouped by person: the judgement being made is about someone. */
export interface ReviewGroup {
  userId: string;
  /** From the platform directory; null when it could not be resolved. */
  name: string | null;
  employeeId: string | null;
  designation: string | null;
  pendingCount: number;
  oldestSubmittedAt: string;
  attempts: ReviewAttempt[];
}

export interface ReviewAttempt {
  id: string;
  userId: string;
  assessmentId: string;
  /** Null when the paper could not be resolved — never the id dressed as a name. */
  assessmentTitle: string | null;
  status: AttemptStatus;
  attemptNumber: number;
  submittedAt: string | null;
  reviewStatus: string;
  reviewedById: string | null;
  totalScore: string | null;
  maxScore: string | null;
  percentage: string | null;
  isPassed: boolean | null;
}

/**
 * One response awaiting a mark.
 *
 * `aiEvaluation` is advisory and may be null — AI grading is off by default,
 * and even when on the model never sets a score (AI.md). The reviewer's
 * `smeScore` is the only thing that becomes a result.
 */
export interface ReviewItem {
  responseId: string;
  questionId: string;
  type: QuestionType;
  /** Which section of the paper this came from; null when the paper had none. */
  sectionTitle: string | null;
  prompt: string;
  rubric: { keyPoints?: string[]; criteria?: { id: string; label: string; weight: number }[] } | null;
  modelAnswer: string | null;
  maxScore: string;
  answer: Record<string, unknown> | null;
  transcript: string | null;
  score: string | null;
  aiEvaluation: { score?: number; confidence?: number; reasoning?: string } | null;
  smeScore: string | null;
  smeFeedback: string | null;
  reviewStatus: string;
}

/**
 * A question as its author sees it.
 *
 * Unlike `PaperQuestion` this DOES carry the answer key — these screens are
 * behind `assessment.question.*`, which is an authoring permission, and an
 * author who cannot see the key cannot check it.
 */
export interface AuthoredQuestion {
  id: string;
  bankId: string | null;
  type: QuestionType;
  prompt: string;
  options: unknown[];
  correctAnswer: unknown;
  rubric: Record<string, unknown>;
  modelAnswer: string | null;
  maxScore: string;
  negativeMarks: string;
  scoringMethod: string;
  difficulty: number;
  tags: string[];
  isActive: boolean;
  version: number;
  updatedAt: string;
}

/**
 * List endpoints keep their envelope.
 *
 * `apiFetch` unwraps `{ data }`, which for a paginated response hands back the
 * array and silently drops `meta` — so a pager built on it would think every
 * result set was one page long. These go through `apiFetchEnvelope` instead.
 */
function apiList<T>(path: string, token: string | null): Promise<Paginated<T>> {
  return apiFetch<Paginated<T>>(path, { token, raw: true });
}

function qs(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') search.set(k, String(v));
  }
  const s = search.toString();
  return s ? `?${s}` : '';
}

export const api = {
  me: (token: string | null) => apiFetch<Record<string, unknown>>('/me', { token }),

  /**
   * The signed-in view: versions, adapter names and error text.
   *
   * `/health/ready` is the load balancer's probe and is deliberately terse —
   * it is unauthenticated, so what it says is said to anybody at all.
   */
  readiness: (token: string | null) => apiFetch<ReadinessReport>('/health/status', { token }),

  proctoringProfiles: (token: string | null) =>
    apiFetch<ProctoringProfile[]>('/proctoring-profiles', { token }),

  providers: (token: string | null) => apiFetch<ProviderConfigRow[]>('/providers', { token }),

  providerHealth: (token: string | null) =>
    apiFetch<ProviderHealth[]>('/providers/health', { token }),

  // ── Authoring ──
  assessments: (
    token: string | null,
    params: {
      page?: number;
      limit?: number;
      status?: string;
      search?: string;
      /** Adds `access` and `cohort` to each row, about the caller. */
      forMe?: boolean;
    } = {},
  ) => apiList<AssessmentSummary>(`/assessments${qs(params)}`, token),

  assessment: (token: string | null, id: string) =>
    apiFetch<AssessmentDetail>(`/assessments/${id}`, { token }),

  questionBanks: (token: string | null, params: { page?: number; limit?: number; search?: string } = {}) =>
    apiList<{ id: string; name: string; description: string | null; tags: string[] }>(
      `/question-banks${qs(params)}`,
      token,
    ),

  questions: (
    token: string | null,
    params: { page?: number; limit?: number; bankId?: string; type?: string; search?: string } = {},
  ) => apiList<AuthoredQuestion>(`/questions${qs(params)}`, token),

  question: (token: string | null, id: string) =>
    apiFetch<AuthoredQuestion>(`/questions/${id}`, { token }),

  createQuestion: (token: string | null, body: unknown) =>
    apiFetch<AuthoredQuestion>('/questions', { token, method: 'POST', body: JSON.stringify(body) }),

  updateQuestion: (token: string | null, id: string, body: unknown) =>
    apiFetch<AuthoredQuestion>(`/questions/${id}`, { token, method: 'PATCH', body: JSON.stringify(body) }),

  deleteQuestion: (token: string | null, id: string) =>
    apiFetch<void>(`/questions/${id}`, { token, method: 'DELETE' }),

  createBank: (token: string | null, body: { name: string; description?: string | null; tags?: string[] }) =>
    apiFetch<{ id: string; name: string }>('/question-banks', {
      token,
      method: 'POST',
      body: JSON.stringify(body),
    }),

  createAssessment: (token: string | null, body: unknown) =>
    apiFetch<AssessmentSummary>('/assessments', { token, method: 'POST', body: JSON.stringify(body) }),

  /**
   * A whole paper in one call — the assessment, its sections and the questions
   * in each. What an imported document turns into.
   */
  createAssessmentFromSections: (
    token: string | null,
    body: {
      title: string;
      sections: { title: string; questionIds: string[] }[];
      [key: string]: unknown;
    },
  ) =>
    apiFetch<AssessmentSummary>('/assessments/from-sections', {
      token,
      method: 'POST',
      body: JSON.stringify(body),
    }),

  createSection: (token: string | null, assessmentId: string, body: { title: string; shuffle?: boolean }) =>
    apiFetch<{ id: string; title: string; displayOrder: number }>(`/assessments/${assessmentId}/sections`, {
      token,
      method: 'POST',
      body: JSON.stringify(body),
    }),

  setSectionQuestions: (token: string | null, sectionId: string, questionIds: string[]) =>
    apiFetch<unknown>(`/sections/${sectionId}/questions`, {
      token,
      method: 'PUT',
      body: JSON.stringify({ questionIds }),
    }),

  publishAssessment: (token: string | null, id: string) =>
    apiFetch<AssessmentSummary>(`/assessments/${id}/publish`, { token, method: 'POST' }),

  // ── Sessions (batches) ──
  batches: (
    token: string | null,
    params: { page?: number; limit?: number; assessmentId?: string; status?: string; search?: string } = {},
  ) => apiList<BatchRow>(`/batches${qs(params)}`, token),

  createBatch: (
    token: string | null,
    body: {
      assessmentId: string;
      name: string;
      startsAt: string;
      endsAt: string;
      status?: BatchStatus;
      mode?: 'PRACTICE' | 'OFFICIAL';
      maxConcurrent?: number;
      maxEnrollments?: number | null;
    },
  ) => apiFetch<BatchRow>('/batches', { token, method: 'POST', body: JSON.stringify(body) }),

  updateBatch: (
    token: string | null,
    id: string,
    body: Partial<{
      name: string;
      status: BatchStatus;
      mode: 'PRACTICE' | 'OFFICIAL';
      startsAt: string;
      endsAt: string;
      maxConcurrent: number;
      maxEnrollments: number | null;
    }>,
  ) => apiFetch<BatchRow>(`/batches/${id}`, { token, method: 'PATCH', body: JSON.stringify(body) }),

  enrollments: (token: string | null, batchId: string, params: { page?: number; limit?: number } = {}) =>
    apiList<EnrollmentRow>(`/batches/${batchId}/enrollments${qs(params)}`, token),

  enroll: (token: string | null, batchId: string, userIds: string[]) =>
    apiFetch<{ batchId: string; requested: number; enrolled: number; alreadyEnrolled: number }>(
      `/batches/${batchId}/enrollments`,
      { token, method: 'POST', body: JSON.stringify({ userIds }) },
    ),

  unenroll: (token: string | null, batchId: string, userId: string) =>
    apiFetch<void>(`/batches/${batchId}/enrollments/${userId}`, { token, method: 'DELETE' }),

  /** People to enrol. Guarded by `assessment.batch.update` — not a staff directory. */
  directorySearch: (token: string | null, q: string) =>
    apiFetch<DirectoryPerson[]>(`/directory/search${qs({ q })}`, { token }),

  // ── Sitting an assessment ──
  myAttempts: (token: string | null, params: { page?: number; limit?: number; status?: string } = {}) =>
    apiList<Attempt>(`/attempts${qs(params)}`, token),

  attempt: (token: string | null, id: string) => apiFetch<Attempt>(`/attempts/${id}`, { token }),

  attemptReview: (token: string | null, id: string) =>
    apiFetch<AttemptReview>(`/attempts/${id}/review`, { token }),

  startAttempt: (token: string | null, body: { assessmentId: string; batchId?: string }) =>
    apiFetch<Attempt>('/attempts', { token, method: 'POST', body: JSON.stringify(body) }),

  saveResponse: (
    token: string | null,
    attemptId: string,
    questionId: string,
    body: { answer: Record<string, unknown>; timeSpentSec?: number },
  ) =>
    apiFetch<SavedResponse>(`/attempts/${attemptId}/responses/${questionId}`, {
      token,
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  /**
   * Start the clock, after the pre-flight. Idempotent — see `beginAttempt` on
   * the server: a reload or a retried request must not restart a running clock.
   */
  beginAttempt: (token: string | null, attemptId: string) =>
    apiFetch<Attempt>(`/attempts/${attemptId}/begin`, { token, method: 'POST' }),

  heartbeat: (token: string | null, attemptId: string) =>
    apiFetch<Heartbeat>(`/attempts/${attemptId}/heartbeat`, { token, method: 'POST' }),

  submitAttempt: (token: string | null, attemptId: string) =>
    apiFetch<Attempt>(`/attempts/${attemptId}/submit`, { token, method: 'POST' }),

  // ── Reviewing ──
  reviewQueue: (token: string | null, params: { page?: number; limit?: number } = {}) =>
    apiList<ReviewGroup>(`/reviews${qs(params)}`, token),

  reviewDetail: (token: string | null, attemptId: string) =>
    apiFetch<{
      attempt: ReviewAttempt;
      candidate: { userId: string; name: string | null; employeeId: string | null } | null;
      items: ReviewItem[];
    }>(`/reviews/${attemptId}`, { token }),

  markResponse: (
    token: string | null,
    attemptId: string,
    questionId: string,
    body: { smeScore: number; smeFeedback?: string },
  ) =>
    apiFetch<ReviewItem>(`/reviews/${attemptId}/responses/${questionId}`, {
      token,
      method: 'POST',
      body: JSON.stringify(body),
    }),

  completeReview: (token: string | null, attemptId: string) =>
    apiFetch<{ attempt: ReviewAttempt }>(`/reviews/${attemptId}/complete`, { token, method: 'POST' }),

  // ── Results ──
  results: (
    token: string | null,
    params: { page?: number; limit?: number; assessmentId?: string; status?: string } = {},
  ) => apiList<ResultRow>(`/results${qs(params)}`, token),

  resultsSummary: (token: string | null, params: { assessmentId?: string } = {}) =>
    apiFetch<ResultsSummary>(`/results/summary${qs(params)}`, { token }),

  // ── Invigilating ──
  liveAttempts: (token: string | null) => apiFetch<LiveAttempt[]>('/proctoring/live', { token }),

  raiseFlag: (token: string | null, attemptId: string, note: string) =>
    apiFetch<{ score: number; verdict: string }>(`/attempts/${attemptId}/flag`, {
      token,
      method: 'POST',
      body: JSON.stringify({ note }),
    }),

  // ── Bulk import ──
  importPreview: (token: string | null, body: { csv: string; bankId?: string | null }) =>
    apiFetch<ImportReport>('/questions/import/preview', {
      token,
      method: 'POST',
      body: JSON.stringify(body),
    }),

  /**
   * The PDF goes up as the raw request body, not as multipart — the endpoint
   * takes one file and nothing else, so a form boundary would be ceremony.
   */
  /**
   * A question paper — a PDF, or the Word file it was written in.
   *
   * The type is taken from the file rather than assumed: a browser reports a
   * `.docx` as the long OpenXML type, and labelling one `application/pdf` would
   * have the server sniff its way to the right reader anyway but log a lie on
   * the way.
   */
  importPaper: (token: string | null, file: File, bankId: string | null) =>
    apiFetch<PdfExtraction>(`/questions/import/pdf${qs(bankId ? { bankId } : {})}`, {
      token,
      method: 'POST',
      body: file,
      headers: { 'content-type': file.type || 'application/octet-stream' },
    }),

  /** So the UI can hide the action rather than offer one that always fails. */
  draftStatus: (token: string | null) =>
    apiFetch<{ enabled: boolean }>('/questions/draft/status', { token }),

  draftFromText: (
    token: string | null,
    body: { text: string; count: number; bankId?: string | null },
  ) => apiFetch<DraftResult>('/questions/draft', { token, method: 'POST', body: JSON.stringify(body) }),

  draftFromPdf: (token: string | null, file: File, count: number, bankId: string | null) =>
    apiFetch<DraftResult>(`/questions/draft/pdf${qs({ count, ...(bankId ? { bankId } : {}) })}`, {
      token,
      method: 'POST',
      body: file,
      headers: { 'content-type': 'application/pdf' },
    }),

  importCommit: (token: string | null, body: { csv: string; bankId?: string | null }) =>
    apiFetch<{ imported: number; sections: ImportedSection[] }>('/questions/import', {
      token,
      method: 'POST',
      body: JSON.stringify(body),
    }),
};
