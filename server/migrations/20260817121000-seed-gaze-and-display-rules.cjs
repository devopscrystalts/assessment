'use strict';

/**
 * Give the system profiles the new gaze and display rules.
 *
 * A migration rather than a seeder edit because the seeder is
 * `ON CONFLICT DO NOTHING` on purpose — re-running it must never clobber an
 * administrator's tuning — which means a database that already has the four
 * profiles would never see these keys. The schema defaults would fill them in
 * with `IGNORE`, so STRICT would quietly stop being strict on every existing
 * install.
 *
 * The merge is `new || existing`, not `existing || new`: in jsonb the right
 * operand wins, so this fills keys that are absent and leaves every value an
 * administrator has already set exactly as it is. Scoped to `is_system = true`,
 * so a tenant's own profile is not touched at all.
 */

const SCHEMA = process.env.DATABASE_SCHEMA || 'assessment';

const ADDITIONS = {
  STANDARD: {
    gazeGlancesAllowed: 6,
    gazeWindowSec: 60,
    headYawDeg: 25,
    eyeAwayRatio: 0.6,
    countLookingDown: false,
    secondScreenPolicy: 'RECORD',
  },
  STRICT: {
    gazeGlancesAllowed: 3,
    gazeWindowSec: 60,
    headYawDeg: 20,
    eyeAwayRatio: 0.5,
    countLookingDown: true,
    secondScreenPolicy: 'BLOCK',
  },
};

/** Keys this migration introduced, so `down` removes exactly what it added. */
const KEYS = [
  'gazeGlancesAllowed',
  'gazeWindowSec',
  'headYawDeg',
  'eyeAwayRatio',
  'countLookingDown',
  'secondScreenPolicy',
];

module.exports = {
  async up(queryInterface) {
    for (const [code, rules] of Object.entries(ADDITIONS)) {
      await queryInterface.sequelize.query(
        `UPDATE ${SCHEMA}.proctoring_profiles
            SET rules = CAST(:rules AS jsonb) || rules
          WHERE code = :code AND is_system = true`,
        { replacements: { code, rules: JSON.stringify(rules) } },
      );
    }
  },

  async down(queryInterface) {
    // `#-` takes an array of keys. Removing them returns the profiles to the
    // shape they had, and the schema defaults take over again.
    await queryInterface.sequelize.query(
      `UPDATE ${SCHEMA}.proctoring_profiles
          SET rules = rules #- ARRAY[:keys]::text[]
        WHERE is_system = true`,
      { replacements: { keys: KEYS } },
    );
  },
};
