'use strict';

/**
 * `DEVICE_IN_FRAME` joins `proctoring_events_type_enum`, and the system profiles
 * learn to look for one.
 *
 * A phone held up to the camera was, until now, the one thing a candidate could
 * do in plain sight of the lens with nothing recorded at all. Every other signal
 * this application produces is a proxy with an innocent reading — looking away,
 * a second monitor, leaving the tab — which is why the score routes an attempt
 * to a person rather than deciding anything. A phone in a closed-book sitting is
 * a different class of evidence, and it deserves its own type rather than a
 * `MANUAL_FLAG` with a note: an event a reviewer cannot filter or weight is an
 * event that gets ignored.
 *
 * The detector is EfficientDet-Lite run through MediaPipe in the candidate's own
 * browser, beside the face landmarker that is already there. Nothing is
 * uploaded; the conclusion is.
 *
 * The same migration adds the vertical-gaze thresholds, because they are the
 * other half of the same request and shipping them in one step keeps a
 * half-configured profile from existing. `new || existing` fills absent keys and
 * leaves an administrator's tuning alone.
 *
 * `ALTER TYPE ... ADD VALUE` is one-way — Postgres has no `DROP VALUE` — so
 * `down` rebuilds the type, which is why it first has to delete any rows using
 * it. That deletion is the point at which somebody should stop and think, so it
 * is spelled out rather than cascaded quietly.
 */

const SCHEMA = process.env.DATABASE_SCHEMA || 'assessment';
const ENUM = `${SCHEMA}.proctoring_events_type_enum`;

/** The values as they stand before this migration, for the rebuild in `down`. */
const VALUES_BEFORE = [
  'FACE_ABSENT',
  'FACE_MULTIPLE',
  'FACE_MISMATCH',
  'GAZE_AWAY',
  'HEAD_POSE_EXTREME',
  'TAB_BLUR',
  'FULLSCREEN_EXIT',
  'SCREENSHARE_STOPPED',
  'DEVTOOLS_OPEN',
  'COPY_PASTE',
  'SECOND_VOICE',
  'BACKGROUND_NOISE',
  'NETWORK_DROP',
  'VIRTUAL_CAMERA',
  'SECOND_SCREEN',
  'MANUAL_FLAG',
];

const RULES = {
  STANDARD: {
    detectDevices: true,
    gazeDownDeg: 22,
    gazeUpDeg: 18,
    verticalGraceMs: 4000,
  },
  STRICT: {
    detectDevices: true,
    gazeDownDeg: 18,
    gazeUpDeg: 15,
    verticalGraceMs: 3000,
  },
};

const KEYS = ['detectDevices', 'gazeDownDeg', 'gazeUpDeg', 'verticalGraceMs'];

module.exports = {
  async up(queryInterface) {
    const q = (sql, opts) => queryInterface.sequelize.query(sql, opts);

    // IF NOT EXISTS so a re-run against a database that already has it is a
    // no-op. Placed before MANUAL_FLAG so the order matches
    // `shared/src/enums.ts` — the enum's sort order is what `ORDER BY type`
    // follows on a report.
    await q(`ALTER TYPE ${ENUM} ADD VALUE IF NOT EXISTS 'DEVICE_IN_FRAME' BEFORE 'MANUAL_FLAG'`);

    for (const [code, rules] of Object.entries(RULES)) {
      await q(
        `UPDATE ${SCHEMA}.proctoring_profiles
            SET rules = CAST(:rules AS jsonb) || rules
          WHERE code = :code AND is_system = true`,
        { replacements: { code, rules: JSON.stringify(rules) } },
      );
    }
  },

  async down(queryInterface) {
    const q = (sql, opts) => queryInterface.sequelize.query(sql, opts);

    await q(
      `UPDATE ${SCHEMA}.proctoring_profiles
          SET rules = rules #- ARRAY[:keys]::text[]
        WHERE is_system = true`,
      { replacements: { keys: KEYS } },
    );

    // Evidence, so it goes deliberately rather than silently: a row of this
    // type cannot survive a type that no longer has the value.
    await q(`DELETE FROM ${SCHEMA}.proctoring_events WHERE type = 'DEVICE_IN_FRAME'`);

    const list = VALUES_BEFORE.map((v) => `'${v}'`).join(', ');
    await q(`ALTER TYPE ${ENUM} RENAME TO proctoring_events_type_enum_old`);
    await q(`CREATE TYPE ${ENUM} AS ENUM (${list})`);
    await q(`
      ALTER TABLE ${SCHEMA}.proctoring_events
        ALTER COLUMN type TYPE ${ENUM} USING type::text::${ENUM}`);
    await q(`DROP TYPE ${SCHEMA}.proctoring_events_type_enum_old`);
  },
};
