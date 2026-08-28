import { useState } from 'react';
import { Button } from '@crystal/ui';
import { Card, Notice, PageShell } from '../../components/ui';
import { SystemCheckPanel } from './SystemCheckPanel';
import type { ProctoringRules } from './useProctoring';

/**
 * The pre-flight check, shown before an assessment starts.
 *
 * It exists for two reasons, and consent is the more important one. Turning on
 * somebody's camera is not something to do silently behind a "Start" button:
 * the candidate is told what is watched, what is recorded, and what is not,
 * before anything is requested. The technical check — that the camera actually
 * works and full screen is available — is the lesser half.
 *
 * Honest about the limits, too. Overstating what proctoring detects invites
 * people to test it, and being caught overstating it undermines the results
 * that are genuine.
 */
export function ProctoringGate({
  rules,
  onReady,
  onCancel,
  starting = false,
  error,
}: {
  rules: ProctoringRules;
  /** Starts the clock. May be async — the button waits on it. */
  onReady: () => void | Promise<void>;
  onCancel: () => void;
  /** True while the server is being asked to start the clock. */
  starting?: boolean;
  error?: string;
}) {
  const needsCamera =
    rules.requireCamera === true ||
    rules.detectFacePresence === true ||
    rules.enableGazeTracking === true;
  const needsFullscreen = rules.requireFullscreen === true;

  const [checked, setChecked] = useState(false);
  const [checks, setChecks] = useState({ ran: false, blocked: false });

  // Every applicable check has to have run and none may have failed. The panel
  // decides which apply, from the profile — an unmonitored paper has one line
  // and clears in a moment, a strict one has five.
  const ready = checked && checks.ran && !checks.blocked;

  async function start() {
    if (needsFullscreen) {
      // Must be inside the click: a fullscreen request without a user gesture
      // is rejected by every browser.
      await document.documentElement.requestFullscreen().catch(() => undefined);
    }
    await onReady();
  }

  return (
    <PageShell title="Before you begin" width="narrow">
      <Card>
        <div className="stack">
          <section>
            <h2 className="rev__label">What is monitored</h2>
            <ul className="gate__list">
              <li>Leaving this browser tab, and how long for.</li>
              {rules.detectFullscreenExit ? <li>Leaving full screen.</li> : null}
              {rules.blockCopyPaste ? <li>Copying and pasting, which is disabled.</li> : null}
              {rules.detectFacePresence ? (
                <li>Whether your face stays visible to the camera.</li>
              ) : null}
              {(rules.maxFaces ?? 1) >= 1 && rules.detectFacePresence ? (
                <li>Whether more than one person appears on camera.</li>
              ) : null}
              {rules.enableGazeTracking ? (
                <li>
                  Where you are looking. Glancing away is normal and expected — what is recorded is
                  looking away for a long stretch, or doing it repeatedly. That includes keeping
                  your head down or up for a long time; a glance at your keyboard does not.
                </li>
              ) : null}
              {rules.detectDevices ? (
                <li>Whether a phone or another device is visible to the camera.</li>
              ) : null}
              {(rules.secondScreenPolicy ?? 'IGNORE') !== 'IGNORE' ? (
                <li>Whether a second display is connected.</li>
              ) : null}
            </ul>
          </section>

          {needsCamera ? (
            <Notice tone="info" title="Your camera never leaves this device">
              Face detection runs entirely in your browser. No video, image or frame is uploaded —
              only the conclusions above, as timestamped events.
            </Notice>
          ) : null}

          <Notice tone="info" title="What this is for">
            These signals are shown to a person who reviews your result. They are evidence for a
            human to weigh, not an automatic judgement — nothing here fails an assessment on its
            own.
          </Notice>

          <SystemCheckPanel rules={rules} onBlockedChange={setChecks} />

          {checks.blocked ? (
            <Notice tone="danger" title="Something needs fixing first">
              One of the checks above did not pass. Fix what it describes and run the checks again —
              the assessment cannot start until it does.
            </Notice>
          ) : null}

          <label className="row gate__consent">
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.currentTarget.checked)}
            />
            <span>
              I understand what is monitored during this assessment, and I am sitting it alone and
              unaided.
            </span>
          </label>

          {error ? (
            <Notice tone="danger" title="Could not start">
              {error}
            </Notice>
          ) : null}

          {/* Said plainly, because it is the reason this screen is no longer
              costing anybody exam time: the clock has not started yet. */}
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            Your time does not start until you press Start assessment.
          </p>

          <div className="row" style={{ justifyContent: 'flex-end', gap: 'var(--space-2)' }}>
            <Button variant="secondary" disabled={starting} onClick={onCancel}>
              Not now
            </Button>
            <Button
              variant="primary"
              disabled={!ready}
              loading={starting}
              onClick={() => void start()}
            >
              Start assessment
            </Button>
          </div>
        </div>
      </Card>
    </PageShell>
  );
}
