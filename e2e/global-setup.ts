import { IDENTITIES } from './fixtures';

const API = 'http://localhost:4005/api/assessment';

/**
 * Closes any sitting a previous run left open.
 *
 * A candidate may hold one live attempt at a time and one attempt per paper —
 * both correct rules, and both mean a run that failed mid-exam blocks the next
 * one from starting. Rather than weaken the product's rules to suit the tests,
 * the residue is cleared before each run.
 *
 * Everything here goes through the public API with a dev token, so the suite
 * stays independent of how the database happens to be hosted.
 */
async function devToken(email: string): Promise<string> {
  const res = await fetch(`${API}/dev/token?as=${encodeURIComponent(email)}`, { method: 'POST' });
  if (!res.ok) {
    throw new Error(
      `Dev sign-in failed (${res.status}). Is the server running? Start it with \`npm run dev\` in PowerShell.`,
    );
  }
  const body = (await res.json()) as { accessToken: string };
  return body.accessToken;
}

export default async function globalSetup(): Promise<void> {
  for (const email of Object.values(IDENTITIES)) {
    const token = await devToken(email);
    const headers = { Authorization: `Bearer ${token}` };

    const res = await fetch(`${API}/attempts?status=IN_PROGRESS&limit=50`, { headers });
    if (!res.ok) continue; // No permission to sit assessments — nothing to clear.

    const { data } = (await res.json()) as { data: { id: string }[] };
    for (const attempt of data) {
      await fetch(`${API}/attempts/${attempt.id}/submit`, { method: 'POST', headers });
    }
  }
}
