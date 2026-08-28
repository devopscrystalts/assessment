import { Badge } from '@crystal/ui';
import { Card, PageShell } from '../components/ui';
import { api, type ProctoringProfile } from '../api/client';
import { useApi } from '../hooks/useApi';

/**
 * The four proctoring tiers, with their cost implication made explicit.
 *
 * Every column here describes something the engine actually does. It used to
 * carry "Recording: Yes" and "Identity check: every 60s" for STANDARD, read
 * straight from flags that no code path has ever implemented — on a screen used
 * to *choose* a tier, and in direct contradiction of what the candidate is
 * promised on the consent gate. The flags are off now (see the migration that
 * turned them off), and what is not built is named below the table rather than
 * left for somebody to discover after they have promised it to a client.
 *
 * The distinction that matters operationally: every tier currently performs its
 * checks in the candidate's browser and makes no per-attempt server call, so
 * rigor costs nothing to run at any volume. The cost column is computed rather
 * than hardcoded, so the day media capture or identity matching is switched on,
 * it says so by itself.
 */
export function ProctoringProfilesPage() {
  const { data, error, loading } = useApi<ProctoringProfile[]>((t) => api.proctoringProfiles(t));

  if (loading) return <PageShell title="Proctoring profiles" subtitle="Loading…" />;
  if (error) {
    return (
      <PageShell title="Proctoring profiles">
        <Card>
          <p style={{ color: 'var(--danger)', margin: 0 }}>{error.message}</p>
        </Card>
      </PageShell>
    );
  }

  return (
    <PageShell
      title="Proctoring profiles"
      subtitle="Rigor tiers, stored as data so thresholds can be tuned without a deploy."
    >
      <Card>
        <div style={{ overflowX: 'auto' }}>
          <table className="cr-table">
            <thead>
              <tr>
                <th scope="col">Profile</th>
                <th scope="col">Cost per attempt</th>
                <th scope="col">Camera</th>
                <th scope="col">Face and gaze</th>
                <th scope="col">Second screen</th>
                <th scope="col">Tab switches allowed</th>
                <th scope="col">Sent for review below</th>
              </tr>
            </thead>
            <tbody>
              {(data ?? []).map((p) => {
                const r = p.rules as Record<string, unknown>;
                const records = r.recordMedia === true;
                const faceEvery = Number(r.faceMatchIntervalSec ?? 0);
                // Anything that records media or calls out for a face match
                // costs money per attempt; everything else is browser-side.
                const costly = records || faceEvery > 0;

                return (
                  <tr key={p.id}>
                    <td>
                      <strong>{p.name}</strong>
                      <br />
                      <span style={{ color: 'var(--text-subtle)', fontSize: 12 }}>{p.code}</span>
                    </td>
                    <td>
                      {costly ? (
                        <Badge tone="warning">Chargeable</Badge>
                      ) : (
                        <Badge tone="success">Free</Badge>
                      )}
                    </td>
                    <td>{yesNo(r.requireCamera)}</td>
                    <td>{watching(r)}</td>
                    <td>{SECOND_SCREEN[String(r.secondScreenPolicy ?? 'IGNORE')] ?? 'Ignored'}</td>
                    <td className="cr-num">{String(r.allowedTabSwitches ?? '—')}</td>
                    <td className="cr-num">
                      {Number(r.reviewBelowIntegrityScore ?? 0) > 0
                        ? String(r.reviewBelowIntegrityScore)
                        : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="muted check__limits">
          <strong>Not in this release.</strong> The profile schema can also express screen capture,
          media recording, microphone access, voice analysis and identity matching against a
          reference photograph. None of them is implemented, so all five are switched off on every
          profile — nothing is ever uploaded from a candidate's machine, which is also what their
          consent screen says. Identity matching in particular stays unbuilt until the questions in
          the data-retention policy are answered by name: a face template is a biometric identifier
          in a way that "looked away for 18 seconds" is not.
        </p>
      </Card>
    </PageShell>
  );
}

const SECOND_SCREEN: Record<string, string> = {
  IGNORE: 'Ignored',
  RECORD: 'Recorded as evidence',
  WARN: 'Candidate warned',
  BLOCK: 'Refuses to start',
};

/** What the camera is actually used for, rather than four separate ticks. */
function watching(r: Record<string, unknown>): string {
  const parts: string[] = [];
  if (r.detectFacePresence === true) parts.push('presence');
  if (r.enableGazeTracking === true) parts.push('gaze');
  if (r.enableHeadPose === true) parts.push('head pose');
  return parts.length > 0 ? parts.join(', ') : '—';
}

/** Colour is never the only signal, so this returns a word, not a tick. */
function yesNo(v: unknown) {
  return v === true ? 'Yes' : 'No';
}
