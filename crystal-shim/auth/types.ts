/**
 * The `req.user` contract, copied verbatim from INTEGRATION.md §8.
 *
 * Do not add fields. Anything extra here would be available in development and
 * absent in production, which is the worst kind of difference to debug.
 */

export type CrystalUserType = 'employee' | 'trainee' | 'contractor';

export interface CrystalUser {
  /** `core.users.id` — the universal key across every schema. */
  id: string;
  email: string;
  employeeId: string;
  name: string;
  userType: CrystalUserType;
  roles: string[];
  permissions: string[];
  isImpersonated: boolean;
  /** The real administrator, when acting through impersonation. */
  actor?: { id: string; email: string };

  can(permission: string): boolean;
  canAny(...permissions: string[]): boolean;
  hasRole(role: string): boolean;
}

/** Claims carried by a Crystal One access token. */
export interface CrystalTokenClaims {
  sub: string;
  email: string;
  employee_id: string;
  name: string;
  user_type: CrystalUserType;
  roles: string[];
  /** `['*']` for super_admin — see RBAC.md §2. */
  permissions: string[];
  typ: 'access' | 'refresh';
  imp?: boolean;
  act?: { sub: string; email: string };
  iss: string;
  aud: string;
  exp: number;
  iat: number;
}

/**
 * Build the `CrystalUser` façade from verified claims.
 *
 * `super_admin` resolves to the literal `'*'` in the token, so a newly
 * registered application's permissions work for super admins with no grant
 * step. Without this, every integration would start with the developer locked
 * out of the thing they just installed.
 */
export function buildCrystalUser(claims: CrystalTokenClaims): CrystalUser {
  const permissions = claims.permissions ?? [];
  const roles = claims.roles ?? [];
  const isSuper = permissions.includes('*') || roles.includes('super_admin');

  return {
    id: claims.sub,
    email: claims.email,
    employeeId: claims.employee_id,
    name: claims.name,
    userType: claims.user_type,
    roles,
    permissions,
    isImpersonated: claims.imp === true,
    ...(claims.act ? { actor: { id: claims.act.sub, email: claims.act.email } } : {}),

    can: (permission: string) => isSuper || permissions.includes(permission),
    canAny: (...list: string[]) => isSuper || list.some((p) => permissions.includes(p)),
    hasRole: (role: string) => roles.includes(role),
  };
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user: CrystalUser;
    }
  }
}
