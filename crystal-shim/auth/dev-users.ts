import type { CrystalUserType } from './types';

/**
 * Fixed development identities.
 *
 * ⚠️ These UUIDs are HARDCODED ON PURPOSE and must not be regenerated.
 *
 * The Quiz Engine is built in a sibling repository against the same local
 * `crystal_one` database. Both applications seed a dev stub of `core.users`.
 * If either seeded random UUIDs, the two applications would disagree about who
 * a person is — and nothing would fail until a Quiz skill signal arrived for a
 * user id the Assessment Engine had never seen. Shared constants make the two
 * stubs idempotent and interoperable.
 *
 * Keep this list byte-identical to the Quiz Engine's copy.
 *
 * Permissions mirror `rolePermissions` in crystal.app.json. In production these
 * come from `core.role_permissions`; here they are inlined so the shim can mint
 * a realistic token without the shell.
 */

export interface DevUser {
  id: string;
  email: string;
  employeeId: string;
  name: string;
  userType: CrystalUserType;
  roles: string[];
  permissions: string[];
}

/** `super_admin` resolves to `'*'` in a real token — RBAC.md §2. */
const SUPER = ['*'];

const TRAINEE_PERMS = [
  'assessment.assessment.read',
  'assessment.attempt.take',
  'assessment.attempt.read',
];

/**
 * A reporting manager reviews the results of their own reports, and only those
 * — the permission says what kind of thing they may do, the tree in
 * `core.employee_profiles.manager_id` says to whom (APPROVALS.md §1). They do
 * NOT hold `attempt.read_all`, which means everyone: that is what the tree check
 * replaces.
 */
const MANAGER_PERMS = [
  'assessment.assessment.read',
  'assessment.attempt.read',
  'assessment.batch.read',
  'assessment.proctoring.read',
  'assessment.review.read',
  'assessment.review.validate',
];

/** L&D. Owns assessment content and operations — the old `sme` + `admin` duties. */
const CAPABILITY_OFFICE_PERMS = [
  'assessment.assessment.read',
  'assessment.assessment.create',
  'assessment.assessment.update',
  'assessment.assessment.delete',
  'assessment.assessment.publish',
  'assessment.question.read',
  'assessment.question.create',
  'assessment.question.update',
  'assessment.question.delete',
  'assessment.question.generate',
  'assessment.attempt.read_all',
  'assessment.attempt.update',
  'assessment.attempt.export',
  'assessment.batch.read',
  'assessment.batch.create',
  'assessment.batch.update',
  'assessment.proctoring.read',
  'assessment.proctoring.monitor',
  'assessment.proctoring.manage',
  'assessment.recording.read',
  'assessment.review.read',
  'assessment.review.validate',
  'assessment.usage.read',
];

/**
 * Organisation-wide scope, which short-circuits the reporting-tree check so a
 * backlog stalled two levels down can be cleared. A deliberate exception, not an
 * oversight — APPROVALS.md §6.
 */
const LEADERSHIP_PERMS = [
  'assessment.assessment.read',
  'assessment.question.read',
  'assessment.attempt.read_all',
  'assessment.attempt.export',
  'assessment.batch.read',
  'assessment.proctoring.read',
  'assessment.recording.read',
  'assessment.review.read',
  'assessment.review.validate',
  'assessment.usage.read',
];

export const DEV_USERS: readonly DevUser[] = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    email: 'super.admin@crystalts.com',
    employeeId: 'CTS0001',
    name: 'Dev Super Admin',
    userType: 'employee',
    roles: ['super_admin'],
    permissions: SUPER,
  },
  {
    // Was admin@ / 'Dev Administrator' until the platform's 2026-08-13 role
    // restructure retired `admin`. The UUID is unchanged — it is the identity
    // key the Quiz Engine and the core stub share, and only the label moved.
    id: '00000000-0000-4000-8000-000000000002',
    email: 'capability.office@crystalts.com',
    employeeId: 'CTS0002',
    name: 'Dev Capability Office',
    userType: 'employee',
    roles: ['capability_office', 'employee'],
    permissions: CAPABILITY_OFFICE_PERMS,
  },
  {
    id: '00000000-0000-4000-8000-000000000003',
    email: 'manager@crystalts.com',
    employeeId: 'CTS0003',
    name: 'Dev Manager',
    userType: 'employee',
    roles: ['manager', 'employee'],
    permissions: MANAGER_PERMS,
  },
  {
    // Was sme@ / 'Dev Subject Matter Expert'; `sme` was retired in the same
    // restructure. Re-cast as the reporting root, so the approval chain in the
    // dev fixtures terminates somewhere real.
    id: '00000000-0000-4000-8000-000000000004',
    email: 'leadership@crystalts.com',
    employeeId: 'CTS0004',
    name: 'Dev Leadership',
    userType: 'employee',
    roles: ['leadership', 'employee'],
    permissions: LEADERSHIP_PERMS,
  },
  {
    id: '00000000-0000-4000-8000-000000000005',
    email: 'employee@crystalts.com',
    employeeId: 'CTS0005',
    name: 'Dev Employee',
    userType: 'employee',
    roles: ['employee'],
    permissions: TRAINEE_PERMS,
  },
  {
    id: '00000000-0000-4000-8000-000000000006',
    email: 'trainee@crystalts.com',
    employeeId: 'CTS0006',
    name: 'Dev Trainee',
    userType: 'trainee',
    roles: ['trainee'],
    permissions: TRAINEE_PERMS,
  },
  {
    // Holds no assessment permissions at all. Exists so the "completely
    // invisible to non-permitted roles" checks in the kit's go-live list can be
    // tested with a real restricted account rather than by reasoning about it.
    id: '00000000-0000-4000-8000-000000000007',
    email: 'no.access@crystalts.com',
    employeeId: 'CTS0007',
    name: 'Dev User Without Access',
    userType: 'contractor',
    roles: ['employee'],
    permissions: [],
  },
];

export function findDevUser(idOrEmail: string): DevUser | undefined {
  const needle = idOrEmail.toLowerCase();
  return DEV_USERS.find((u) => u.id === idOrEmail || u.email.toLowerCase() === needle);
}
