'use strict';

/**
 * The four system proctoring profiles.
 *
 * Policy as data: an administrator retunes thresholds without a deploy. The
 * shape is validated by `proctoringRulesSchema` in shared/ before anything acts
 * on it, so a typo disables a check loudly rather than silently.
 *
 * The cost story lives in this table. LIGHT performs every check in the browser
 * and makes ZERO server calls; STANDARD and STRICT start paying per attempt the
 * moment `record_media` or `face_match_interval_sec` is on.
 */

const SCHEMA = process.env.DATABASE_SCHEMA || 'assessment';

const PROFILES = [
  {
    code: 'NONE',
    name: 'None',
    description: 'No proctoring. Practice mode and self-assessment.',
    rules: {
      detectTabBlur: false,
      allowedTabSwitches: 999,
      reviewBelowIntegrityScore: 0,
    },
  },
  {
    code: 'LIGHT',
    name: 'Light',
    description:
      'Browser-only integrity checks. No server calls, so it costs nothing to run at any volume.',
    rules: {
      detectTabBlur: true,
      detectFullscreenExit: true,
      detectDevtools: true,
      blockCopyPaste: true,
      allowedTabSwitches: 3,
      autoSubmitOnCritical: false,
      reviewBelowIntegrityScore: 0,
    },
  },
  {
    code: 'STANDARD',
    name: 'Standard',
    description:
      "Camera on, with face presence, gaze and every browser signal. All of it runs in the candidate's browser, so it costs nothing per attempt. The Assessment Engine default.",
    rules: {
      requireCamera: true,
      requireFullscreen: true,
      // ── Not switched on, because nothing implements them ──────────────
      //
      // The schema can express screen capture, media recording, identity
      // matching and voice analysis, and this release does none of them. A
      // profile that claims a capability the engine does not have is worse than
      // one that admits the gap: it is read by a capability lead choosing a
      // tier, and it contradicts what the candidate is promised on the consent
      // screen ("no video, image or frame is uploaded"). Identity matching in
      // particular is gated on the three questions in docs/DATA-RETENTION.md §5
      // being answered by name, which is a decision rather than a task.
      requireScreenShare: false,
      requireMic: false,
      requireIdentityCheck: false,
      recordMedia: false,
      faceMatchIntervalSec: 0,
      snapshotIntervalSec: 0,
      detectTabBlur: true,
      detectFullscreenExit: true,
      detectDevtools: true,
      blockCopyPaste: true,
      detectFacePresence: true,
      enableHeadPose: true,
      enableGazeTracking: true,
      maxFaces: 1,
      allowedTabSwitches: 0,
      gazeAwayGraceMs: 3000,
      faceAbsentGraceMs: 5000,
      // Six glances a minute is ordinary; the seventh is a pattern. Looking
      // down is not counted at all, because on a typed exam that is the
      // keyboard.
      gazeGlancesAllowed: 6,
      gazeWindowSec: 60,
      headYawDeg: 25,
      eyeAwayRatio: 0.6,
      countLookingDown: false,
      // Measured against this candidate's own resting posture, not against
      // zero: a laptop camera sits above the part of the screen they read, so
      // an attentive person already sits a dozen degrees below level. Glancing
      // at the keyboard stays free; a head held down for four seconds is a
      // different act.
      gazeDownDeg: 22,
      gazeUpDeg: 18,
      verticalGraceMs: 4000,
      // The one signal with no innocent reading in a closed-book sitting.
      detectDevices: true,
      // Recorded, not blocked: an employee at their own desk very likely has
      // two monitors and is not cheating. Evidence for a reviewer.
      secondScreenPolicy: 'RECORD',
      autoSubmitOnCritical: false,
      reviewBelowIntegrityScore: 70,
    },
  },
  {
    code: 'STRICT',
    name: 'Strict',
    description:
      'Maximum rigor for certification: tighter gaze thresholds, one screen only, mandatory review of flags, and auto-submit on a critical violation.',
    rules: {
      requireCamera: true,
      requireFullscreen: true,
      // ── Not switched on, because nothing implements them ──────────────
      //
      // The schema can express screen capture, media recording, identity
      // matching and voice analysis, and this release does none of them. A
      // profile that claims a capability the engine does not have is worse than
      // one that admits the gap: it is read by a capability lead choosing a
      // tier, and it contradicts what the candidate is promised on the consent
      // screen ("no video, image or frame is uploaded"). Identity matching in
      // particular is gated on the three questions in docs/DATA-RETENTION.md §5
      // being answered by name, which is a decision rather than a task.
      requireScreenShare: false,
      requireMic: false,
      requireIdentityCheck: false,
      recordMedia: false,
      faceMatchIntervalSec: 0,
      snapshotIntervalSec: 0,
      enableVoiceAnalysis: false,
      detectTabBlur: true,
      detectFullscreenExit: true,
      detectDevtools: true,
      blockCopyPaste: true,
      detectFacePresence: true,
      enableHeadPose: true,
      enableGazeTracking: true,
      maxFaces: 1,
      allowedTabSwitches: 0,
      gazeAwayGraceMs: 2000,
      faceAbsentGraceMs: 3000,
      gazeGlancesAllowed: 3,
      gazeWindowSec: 60,
      headYawDeg: 20,
      eyeAwayRatio: 0.5,
      gazeDownDeg: 18,
      gazeUpDeg: 15,
      verticalGraceMs: 3000,
      detectDevices: true,
      // Certification is sat in a controlled setting, so looking down at a lap
      // is worth recording here where it would be noise on a desk-based paper.
      countLookingDown: true,
      // One screen. This is the tier a trainee sits for a qualification, and
      // the exam does not start with a second monitor attached.
      secondScreenPolicy: 'BLOCK',
      autoSubmitOnCritical: true,
      reviewBelowIntegrityScore: 85,
    },
  },
];

module.exports = {
  async up(queryInterface) {
    // Idempotent: re-running the seeder must not duplicate or clobber an
    // administrator's tuning. ON CONFLICT DO NOTHING, never DO UPDATE.
    for (const p of PROFILES) {
      await queryInterface.sequelize.query(
        `INSERT INTO ${SCHEMA}.proctoring_profiles (code, name, description, rules, is_system)
         VALUES (:code, :name, :description, CAST(:rules AS jsonb), true)
         ON CONFLICT (code) DO NOTHING`,
        {
          replacements: {
            code: p.code,
            name: p.name,
            description: p.description,
            rules: JSON.stringify(p.rules),
          },
        },
      );
    }
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(
      `DELETE FROM ${SCHEMA}.proctoring_profiles WHERE is_system = true`,
    );
  },
};
