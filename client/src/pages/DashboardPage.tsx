import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useAccess, useAuth } from '@crystal/auth/react';
import { AppIcon } from '@crystal/ui';
import { api } from '../api/client';
import { EmptyState, PageShell, Tile } from '../components/ui';
import { navigationFor, tilesFor } from '../navigation';

/**
 * Landing page.
 *
 * The tiles follow DESIGN-SYSTEM.md §5 — the same square, icon-led launcher
 * card the Crystal One shell uses for applications, applied one level down to
 * the capabilities inside this one. Matching it is deliberate: a user arriving
 * from the shell's grid meets the same shape, so the application reads as part
 * of the platform rather than as a different product behind a shared login.
 *
 * What is *not* copied from the shell is its dashboard chrome — the gradient
 * field and frosted surfaces belong to the front door. Inside an application the
 * kit is explicit: the page background is a flat `--bg`, surfaces are white, and
 * the accent is a garnish. See the note on `.tile` in app.css.
 *
 * Only what the signed-in user can actually reach is rendered. A capability they
 * lack is absent entirely — not greyed out, not showing a lock (RBAC.md §5).
 */
export function DashboardPage() {
  const { user } = useAuth();
  const { can } = useAccess();

  // The same list the sidebar renders, so a screen can never be reachable from
  // one and invisible in the other.
  const tiles = tilesFor(navigationFor(can));

  return (
    <PageShell title={greeting(user?.name)} subtitle={summary(tiles.length)}>
      <ProgrammeStats />

      {tiles.length === 0 ? (
        <EmptyState icon="◔" title="Nothing is available to you here yet">
          Your roles do not grant any Assessment Engine capability. Ask an administrator to grant
          access.
        </EmptyState>
      ) : (
        // Flex with justify-content: center, not CSS Grid. Grid packs a short
        // final row into the leftmost tracks, so seven tiles leave the last
        // three hard left under the first three — which reads as a bug (§5 Grid).
        <div className="tilegrid">
          {tiles.map((tile) => (
            <Link key={tile.to} className="tile-card" to={tile.to} title={tile.description}>
              <span className="tile-card__icon" aria-hidden="true">
                <AppIcon name={tile.icon} size={30} />
              </span>
              {/* Name and action are one block, set closer to each other than
                  either is to the icon: three evenly spaced elements read as a
                  list, two groups read as a composition (§5). */}
              <span className="tile-card__block">
                <span className="tile-card__name">{tile.title}</span>
                <span className="tile-card__chip">
                  Open <span aria-hidden="true">→</span>
                </span>
              </span>
            </Link>
          ))}
        </div>
      )}
    </PageShell>
  );
}

/**
 * The state of the programme, for whoever is accountable for it.
 *
 * Every figure is gated on the permission that guards the endpoint behind it,
 * so a tile is never rendered for somebody whose request would 403. A trainee
 * sees no row at all rather than an empty one — their own history already lives
 * on their assessments page, and a dashboard of dashes is worse than none.
 */
function ProgrammeStats() {
  const { token } = useAuth();
  const { can } = useAccess();

  const canReadAll = can('assessment.attempt.read_all');
  const canReview = can('assessment.review.read');
  // The count is of every published paper, which is a programme figure. To a
  // candidate who may sit one of the twelve it is not their number, so it is
  // gated on the authoring read rather than the catalogue read they hold.
  const canReadPapers = can('assessment.question.read');

  const summary = useQuery({
    queryKey: ['results', 'summary'],
    queryFn: () => api.resultsSummary(token),
    enabled: canReadAll,
    staleTime: 30_000,
  });

  const papers = useQuery({
    queryKey: ['assessments', { status: 'PUBLISHED', limit: 1 }],
    // One row, because only `meta.total` is wanted: asking for the page to
    // count it is how a dashboard quietly becomes the slowest screen.
    queryFn: () => api.assessments(token, { status: 'PUBLISHED', limit: 1 }),
    enabled: canReadPapers,
    staleTime: 30_000,
  });

  const queue = useQuery({
    queryKey: ['reviews', { limit: 1 }],
    queryFn: () => api.reviewQueue(token, { limit: 1 }),
    enabled: canReview && !canReadAll,
    staleTime: 30_000,
  });

  if (!canReadAll && !canReview && !canReadPapers) return null;

  const s = summary.data;
  const awaiting = canReadAll ? s?.awaitingReview : queue.data?.meta.total;

  return (
    <div className="tiles">
      {canReadPapers ? (
        <Tile
          label="Papers published"
          value={papers.data ? String(papers.data.meta.total) : '—'}
          note="Available for people to sit"
        />
      ) : null}

      {canReadAll ? (
        <Tile
          label="Attempts handed in"
          value={s ? String(s.submitted) : '—'}
          note={s ? `${s.completed} settled` : undefined}
        />
      ) : null}

      {canReadAll || canReview ? (
        <Tile
          label="Awaiting a signature"
          value={awaiting === undefined ? '—' : String(awaiting)}
          tone={awaiting !== undefined && awaiting > 0 ? 'warning' : undefined}
          note={
            awaiting !== undefined && awaiting > 0
              ? 'No result is released until signed'
              : 'Nothing is waiting'
          }
        />
      ) : null}

      {canReadAll ? (
        <Tile
          label="Pass rate"
          // Null, not zero: "nobody has finished" and "everybody failed" are
          // very different things to put in front of a director.
          value={s === undefined || s.passRate === null ? '—' : `${s.passRate}%`}
          note={
            s && s.completed > 0
              ? `${s.passed} of ${s.completed} completed`
              : 'No completed attempts yet'
          }
        />
      ) : null}
    </div>
  );
}

/** Matches the shell's greeting, so entering the app does not feel like a jump. */
function greeting(name: string | undefined): string {
  const hour = new Date().getHours();
  const part = hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';
  return name ? `Good ${part}, ${name.split(' ')[0]}` : `Good ${part}`;
}

function summary(count: number): string {
  if (count === 0) return 'Nothing is available to you here yet.';
  return `You have access to ${count} ${count === 1 ? 'area' : 'areas'} of the Assessment Engine.`;
}
