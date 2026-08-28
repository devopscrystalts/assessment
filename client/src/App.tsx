import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth, useAccess } from '@crystal/auth/react';
import { Button } from '@crystal/ui';
import { AppShell } from './components/AppShell';
import { DevSignIn } from './components/DevSignIn';
import { LoadingBlock } from './components/ui';
import { DashboardPage } from './pages/DashboardPage';
import { NotFoundPage } from './pages/NotFoundPage';

/**
 * Application shell.
 *
 * There is deliberately no login route. Identity comes from the platform
 * (INTEGRATION.md §2); the dev sign-in below is a shim that disappears with
 * crystal-shim at integration.
 *
 * Every route but the landing page is split out. Most users only ever touch two
 * or three of them, and the exam runner in particular drags in the proctoring
 * stack — which a reviewer opening the queue should never have to download. The
 * dashboard stays eager because it is what boot lands on, and a spinner on the
 * first paint is a worse trade than the bytes.
 */

const MyAssessmentsPage = lazy(() =>
  import('./features/exam/MyAssessmentsPage').then((m) => ({ default: m.MyAssessmentsPage })),
);
const ExamPage = lazy(() =>
  import('./features/exam/ExamPage').then((m) => ({ default: m.ExamPage })),
);
const AttemptDonePage = lazy(() =>
  import('./features/exam/AttemptDonePage').then((m) => ({ default: m.AttemptDonePage })),
);
const AttemptReviewPage = lazy(() =>
  import('./features/exam/AttemptReviewPage').then((m) => ({ default: m.AttemptReviewPage })),
);
const AuthoringPage = lazy(() =>
  import('./features/authoring/AuthoringPage').then((m) => ({ default: m.AuthoringPage })),
);
const PapersPage = lazy(() =>
  import('./features/authoring/PapersPage').then((m) => ({ default: m.PapersPage })),
);
const SessionsPage = lazy(() =>
  import('./features/authoring/SessionsPage').then((m) => ({ default: m.SessionsPage })),
);
const ReviewQueuePage = lazy(() =>
  import('./features/review/ReviewPage').then((m) => ({ default: m.ReviewQueuePage })),
);
const ReviewAttemptPage = lazy(() =>
  import('./features/review/ReviewPage').then((m) => ({ default: m.ReviewAttemptPage })),
);
const LivePage = lazy(() =>
  import('./features/proctoring/LivePage').then((m) => ({ default: m.LivePage })),
);
const ResultsPage = lazy(() =>
  import('./features/results/ResultsPage').then((m) => ({ default: m.ResultsPage })),
);
const ProctoringProfilesPage = lazy(() =>
  import('./pages/ProctoringProfilesPage').then((m) => ({ default: m.ProctoringProfilesPage })),
);
const ProvidersPage = lazy(() =>
  import('./pages/ProvidersPage').then((m) => ({ default: m.ProvidersPage })),
);
const SystemStatusPage = lazy(() =>
  import('./pages/SystemStatusPage').then((m) => ({ default: m.SystemStatusPage })),
);

/**
 * The exam runner, and only the exam runner.
 *
 * `/attempts/:id` is deliberately chrome-free — a candidate under time pressure
 * should not be one stray click away from navigating out of a live paper — while
 * `/attempts/:id/done` and `/attempts/:id/review` are ordinary screens and keep
 * the shell.
 */
const RUNNER = /^\/attempts\/[^/]+$/;

export default function App() {
  const { user, status, error, isDevMode, signOut } = useAuth();
  const { can } = useAccess();
  const { pathname } = useLocation();

  if (status === 'loading') {
    return <CentredMessage>Signing you in…</CentredMessage>;
  }

  if (status === 'error') {
    return (
      <CentredMessage>
        <strong>Could not sign in</strong>
        <p style={{ color: 'var(--text-muted)' }}>{error}</p>
      </CentredMessage>
    );
  }

  if (status === 'unauthenticated' || !user) {
    // In production the provider has already redirected to the platform login,
    // so this only renders locally, where the shell is not running.
    return isDevMode ? <DevSignIn /> : <CentredMessage>Redirecting to sign in…</CentredMessage>;
  }

  // One boundary around the whole table rather than per route: the chunk for a
  // page arrives in well under a frame on a local network, and a fallback per
  // route means a different placeholder shape on every navigation.
  const routes = (
    <Suspense
      fallback={
        <div className="page">
          <LoadingBlock rows={4} label="Loading" />
        </div>
      }
    >
      <Routes>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/status" element={<SystemStatusPage />} />
        <Route
          path="/assessments"
          element={can('assessment.attempt.take') ? <MyAssessmentsPage /> : <NotFoundPage />}
        />
        <Route
          path="/attempts/:attemptId"
          element={can('assessment.attempt.take') ? <ExamPage /> : <NotFoundPage />}
        />
        <Route
          path="/results"
          element={can('assessment.attempt.read_all') ? <ResultsPage /> : <NotFoundPage />}
        />
        <Route
          path="/live"
          element={can('assessment.proctoring.monitor') ? <LivePage /> : <NotFoundPage />}
        />
        <Route
          path="/reviews"
          element={can('assessment.review.read') ? <ReviewQueuePage /> : <NotFoundPage />}
        />
        <Route
          path="/reviews/:attemptId"
          element={can('assessment.review.read') ? <ReviewAttemptPage /> : <NotFoundPage />}
        />
        <Route
          path="/questions"
          element={can('assessment.question.read') ? <AuthoringPage /> : <NotFoundPage />}
        />
        {/* `question.read`, not `assessment.read`. Every trainee holds the
              latter — it is what lists the papers they may sit — and this screen
              shows what is *on* a paper. Gating it on the read permission
              everybody has let a candidate study the paper before sitting it. */}
        <Route
          path="/papers"
          element={can('assessment.question.read') ? <PapersPage /> : <NotFoundPage />}
        />
        <Route
          path="/sessions"
          element={can('assessment.batch.read') ? <SessionsPage /> : <NotFoundPage />}
        />
        <Route
          path="/attempts/:attemptId/done"
          element={can('assessment.attempt.take') ? <AttemptDonePage /> : <NotFoundPage />}
        />
        {/* `attempt.read`, not `.take`: a reviewer or a manager reading back a
              settled attempt is not sitting one. The server decides whose
              attempt may be opened and whether the answers are released. */}
        <Route
          path="/attempts/:attemptId/review"
          element={can('assessment.attempt.read') ? <AttemptReviewPage /> : <NotFoundPage />}
        />
        <Route
          path="/proctoring-profiles"
          element={
            can('assessment.proctoring.read') ? (
              <ProctoringProfilesPage />
            ) : (
              <Navigate to="/" replace />
            )
          }
        />
        <Route
          path="/providers"
          element={
            can('assessment.provider.manage') ? <ProvidersPage /> : <Navigate to="/" replace />
          }
        />
        {/* A route the user cannot reach must 404, not render an empty page —
            the kit's go-live checklist tests exactly this. */}
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Suspense>
  );

  return (
    <>
      {isDevMode ? (
        <div className="cr-dev-banner">
          <span>
            Development sign-in — this is not a real Crystal One session. Signed in as{' '}
            <strong>{user.name}</strong> ({user.roles.join(', ')})
          </span>
          <Button size="sm" variant="secondary" onClick={signOut}>
            Switch user
          </Button>
        </div>
      ) : null}

      {RUNNER.test(pathname) ? routes : <AppShell>{routes}</AppShell>}
    </>
  );
}

function CentredMessage({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        display: 'grid',
        placeItems: 'center',
        minHeight: '100vh',
        textAlign: 'center',
        padding: 'var(--space-8)',
      }}
    >
      <div>{children}</div>
    </div>
  );
}
