/**
 * shared/ — domain contract shared by both engines' servers and clients.
 *
 * Framework-independent by rule: no Express, no React, no Sequelize. That is
 * what lets the Quiz Engine and the Assessment Engine consume the same types
 * while remaining two independently deployable Crystal One sub-applications.
 *
 * Identity is deliberately absent. Crystal One owns users, roles, sessions and
 * permissions; a person is only ever a UUID referencing `core.users(id)`.
 * See the Integration Kit, INTEGRATION.md §3 (Contract 1).
 */

export * from './enums';
export * from './errors';
export * from './result';
export * from './permissions';

export * from './schemas/common';
export * from './schemas/provider';
export * from './schemas/proctoring';
export * from './schemas/authoring';
export * from './schemas/attempt';
export * from './schemas/grading';
