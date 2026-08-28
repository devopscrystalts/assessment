'use strict';

/**
 * Stop the system profiles claiming capabilities the engine does not have.
 *
 * `recordMedia`, `requireScreenShare`, `requireMic`, `requireIdentityCheck`,
 * `faceMatchIntervalSec`, `snapshotIntervalSec` and `enableVoiceAnalysis` were
 * all set on STANDARD and STRICT, and **nothing reads any of them**. No code
 * path opens a microphone, requests screen capture, writes a frame to storage or
 * compares a face against a reference image; `snapshot_key` and the `recordings`
 * table have never been written to.
 *
 * That is not a harmless placeholder. The proctoring profiles screen renders
 * these flags to whoever is choosing a rigor tier — it said "Recording: Yes,
 * Identity check: every 60s" — while the candidate's consent screen promises
 * that "no video, image or frame is uploaded". Both cannot be true, and the one
 * a candidate is shown is the one that is.
 *
 * Identity matching is additionally gated on the three questions in
 * `docs/DATA-RETENTION.md` §5 being answered by name. A face template is a
 * biometric identifier in the BIPA sense in a way that "looked away for 18
 * seconds" is not, so switching it on is a decision for the business, not a
 * default to inherit.
 *
 * When any of these is built, the migration that builds it turns its flag back
 * on. The merge is `existing || new` — the right operand wins — because unlike
 * the gaze migration this one is *overriding* values rather than filling in
 * absent ones. Scoped to `is_system = true`: a tenant that has deliberately
 * configured its own profile is not touched.
 */

const SCHEMA = process.env.DATABASE_SCHEMA || 'assessment';

/** What the engine actually does today. */
const OFF = {
  requireScreenShare: false,
  requireMic: false,
  requireIdentityCheck: false,
  recordMedia: false,
  enableVoiceAnalysis: false,
  faceMatchIntervalSec: 0,
  snapshotIntervalSec: 0,
};

/** What they were, so `down` restores the previous state exactly. */
const PREVIOUS = {
  STANDARD: {
    requireScreenShare: true,
    requireMic: true,
    requireIdentityCheck: true,
    recordMedia: true,
    faceMatchIntervalSec: 60,
    snapshotIntervalSec: 30,
  },
  STRICT: {
    requireScreenShare: true,
    requireMic: true,
    requireIdentityCheck: true,
    recordMedia: true,
    enableVoiceAnalysis: true,
    faceMatchIntervalSec: 30,
    snapshotIntervalSec: 15,
  },
};

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(
      `UPDATE ${SCHEMA}.proctoring_profiles
          SET rules = rules || CAST(:rules AS jsonb)
        WHERE code IN ('STANDARD', 'STRICT') AND is_system = true`,
      { replacements: { rules: JSON.stringify(OFF) } },
    );
  },

  async down(queryInterface) {
    for (const [code, rules] of Object.entries(PREVIOUS)) {
      await queryInterface.sequelize.query(
        `UPDATE ${SCHEMA}.proctoring_profiles
            SET rules = rules || CAST(:rules AS jsonb)
          WHERE code = :code AND is_system = true`,
        { replacements: { code, rules: JSON.stringify(rules) } },
      );
    }
  },
};
