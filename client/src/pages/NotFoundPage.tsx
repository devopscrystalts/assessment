import { PageShell } from '../components/ui';

/**
 * A path the user cannot reach must render a 404, never a blank shell — the
 * kit's go-live checklist tests this with a restricted account.
 */
export function NotFoundPage() {
  return (
    <PageShell title="Not found" subtitle="This page does not exist, or you do not have access to it." />
  );
}
