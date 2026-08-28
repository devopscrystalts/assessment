import { SignJWT } from 'jose';
import { DEV_USERS, findDevUser, type DevUser } from './dev-users';

/**
 * Dev-only token minting.
 *
 * In production only the Crystal One shell issues tokens and this file does not
 * exist — the whole crystal-shim folder is deleted at integration. Every export
 * here throws if NODE_ENV=production, so an accidental deploy fails loudly at
 * the first call rather than quietly handing out self-signed credentials.
 */

const ISSUER = process.env.JWT_ISSUER ?? 'https://one.crystalts.com';
const AUDIENCE = process.env.JWT_AUDIENCE ?? 'crystal-one';
const DEV_SECRET = process.env.DEV_AUTH_SECRET ?? 'crystal-one-local-dev-secret-not-for-production';

const key = new TextEncoder().encode(DEV_SECRET);

function assertNotProduction(): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Refusing to mint a development token with NODE_ENV=production. ' +
        'Remove crystal-shim and use the Crystal One shell — see crystal-shim/README.md.',
    );
  }
}

/** Mint an access token for a dev identity. Matches the real claim shape. */
export async function mintDevToken(
  user: DevUser,
  opts: { ttlSeconds?: number } = {},
): Promise<string> {
  assertNotProduction();
  const ttl = opts.ttlSeconds ?? 15 * 60; // same 15 minutes as the platform

  return new SignJWT({
    email: user.email,
    employee_id: user.employeeId,
    name: user.name,
    user_type: user.userType,
    roles: user.roles,
    permissions: user.permissions,
    typ: 'access',
  })
    .setProtectedHeader({ alg: 'HS256', kid: 'dev-key-1' })
    .setSubject(user.id)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ttl}s`)
    .sign(key);
}

export async function mintDevTokenFor(idOrEmail: string): Promise<string> {
  const user = findDevUser(idOrEmail);
  if (!user) {
    throw new Error(
      `No dev user "${idOrEmail}". Available: ${DEV_USERS.map((u) => u.email).join(', ')}`,
    );
  }
  return mintDevToken(user);
}

export { DEV_USERS, findDevUser };
export type { DevUser };
