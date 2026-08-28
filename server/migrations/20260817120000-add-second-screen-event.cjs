'use strict';

/**
 * `SECOND_SCREEN` joins `proctoring_events_type_enum`.
 *
 * A second display is detectable from the browser (`screen.isExtended`) and is
 * worth recording, but it is not proof of anything — plenty of people work at
 * two monitors. It gets its own type rather than riding on `MANUAL_FLAG` with a
 * note, because an event a reviewer cannot filter or weight is an event that
 * gets ignored.
 *
 * `ALTER TYPE ... ADD VALUE` is one-way: Postgres has no `DROP VALUE`. So the
 * `down` rebuilds the type from scratch, which is the only honest reversal and
 * is why it first has to delete any rows already using the value. That deletion
 * is the point at which somebody should stop and think, which is why it is
 * spelled out rather than cascaded quietly.
 */

const SCHEMA = process.env.DATABASE_SCHEMA || 'assessment';
const ENUM = `${SCHEMA}.proctoring_events_type_enum`;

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
  'MANUAL_FLAG',
];

module.exports = {
  async up(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);

    // IF NOT EXISTS so a re-run against a database that already has it is a
    // no-op rather than a failure. Placed before MANUAL_FLAG so the ordering
    // matches `shared/src/enums.ts` — the enum's sort order is what an
    // `ORDER BY type` on a report follows.
    await q(`ALTER TYPE ${ENUM} ADD VALUE IF NOT EXISTS 'SECOND_SCREEN' BEFORE 'MANUAL_FLAG'`);
  },

  async down(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    const list = VALUES_BEFORE.map((v) => `'${v}'`).join(', ');

    // Evidence, so it is removed deliberately and not silently: a row of this
    // type cannot survive a type that no longer has the value.
    await q(`DELETE FROM ${SCHEMA}.proctoring_events WHERE type = 'SECOND_SCREEN'`);

    await q(`ALTER TYPE ${ENUM} RENAME TO proctoring_events_type_enum_old`);
    await q(`CREATE TYPE ${ENUM} AS ENUM (${list})`);
    await q(`
      ALTER TABLE ${SCHEMA}.proctoring_events
        ALTER COLUMN type TYPE ${ENUM} USING type::text::${ENUM}`);
    await q(`DROP TYPE ${SCHEMA}.proctoring_events_type_enum_old`);
  },
};
