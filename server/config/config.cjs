'use strict';

require('dotenv').config();

/**
 * sequelize-cli configuration.
 *
 * The two `migrationStorage*` lines are the important ones. Without them all
 * six Crystal One applications share `public.SequelizeMeta` and their
 * migrations interleave unpredictably (DATABASE.md §8, rule R7).
 */

const SCHEMA = process.env.DATABASE_SCHEMA || 'assessment';

const base = {
  url: process.env.DATABASE_URL,
  dialect: 'postgres',
  logging: process.env.DATABASE_LOGGING === 'true' ? console.log : false,

  // Our own migration history, inside our own schema.
  migrationStorageTableName: 'migrations',
  migrationStorageTableSchema: SCHEMA,
  seederStorage: 'sequelize',
  seederStorageTableName: 'seeds',
  seederStorageTableSchema: SCHEMA,

  dialectOptions:
    process.env.DATABASE_SSL === 'true'
      ? { ssl: { require: true, rejectUnauthorized: false } }
      : {},
};

module.exports = {
  development: base,
  test: { ...base, url: process.env.DATABASE_URL_TEST || process.env.DATABASE_URL },
  production: {
    ...base,
    dialectOptions: { ssl: { require: true, rejectUnauthorized: false } },
  },
};
