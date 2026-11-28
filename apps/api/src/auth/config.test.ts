import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hashPassword } from 'better-auth/crypto';

const store = vi.hoisted(() => ({
  user: [] as unknown[],
  session: [] as unknown[],
  account: [] as unknown[],
  verification: [] as unknown[],
}));

vi.mock('@better-auth/drizzle-adapter', async () => {
  const { memoryAdapter } = await import('better-auth/adapters/memory');
  return { drizzleAdapter: () => memoryAdapter(store) };
});

vi.mock('../db/client', () => ({ createDbClient: () => ({}) }));

import { createAuth } from './config';

const TEST_DB_URL = 'postgres://campusos:test@db.test.example/campusos_test';
const TEST_SECRET = 'test-secret-that-is-at-least-32-characters!';
const TEST_URL = 'http://localhost:3000';
const PRODUCTION_URL = 'https://auth.api.test';
const SEVEN_DAYS_IN_MS = 7 * 24 * 60 * 60 * 1000;
const ONE_DAY_IN_MS = 24 * 60 * 60 * 1000;

const setCookies = (headers: Headers) =>
  (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];

const cookieHeaders = (headers: Headers) =>
  new Headers({
    cookie: setCookies(headers)
      .map((cookie) => cookie.split(';', 1)[0])
      .join('; '),
  });

async function provisionUser({
  name,
  email,
  password,
  role = 'student',
}: {
  name: string;
  email: string;
  password: string;
  role?: 'admin' | 'faculty' | 'student';
}) {
  const id = crypto.randomUUID();
  const now = new Date();
  store.user.push({
    id,
    name,
    email,
    emailVerified: false,
    role,
    createdAt: now,
    updatedAt: now,
  });
  store.account.push({
    id: crypto.randomUUID(),
    accountId: id,
    providerId: 'credential',
    userId: id,
    password: await hashPassword(password),
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

describe('auth configuration', () => {
  beforeEach(() => {
    store.user.length = 0;
    store.session.length = 0;
    store.account.length = 0;
    store.verification.length = 0;
  });

  it('disables Better Auth session cookie caching', () => {
    const auth = createAuth(TEST_DB_URL, TEST_SECRET, TEST_URL);

    expect(auth.options.session?.cookieCache?.enabled).toBe(false);
  });

  it('pins the session lifetime, refresh window, and freshness window', async () => {
    const auth = createAuth(TEST_DB_URL, TEST_SECRET, TEST_URL);
    expect(auth.options.session).toMatchObject({
      expiresIn: SEVEN_DAYS_IN_MS / 1000,
      updateAge: ONE_DAY_IN_MS / 1000,
      freshAge: ONE_DAY_IN_MS / 1000,
      disableSessionRefresh: false,
      deferSessionRefresh: false,
    });

    const email = 'session-policy@campusos.test';
    await provisionUser({ name: 'Session Policy', email, password: 's3cure-password' });
    const signIn = await auth.api.signInEmail({
      body: { email, password: 's3cure-password' },
      headers: new Headers(),
      returnHeaders: true,
    });
    const headers = cookieHeaders(signIn.headers);
    const sessionRows = store.session as Array<{
      createdAt: Date | string;
      expiresAt: Date | string;
    }>;
    const createdAt = new Date(sessionRows[0]!.createdAt).getTime();
    const expiresAt = new Date(sessionRows[0]!.expiresAt).getTime();
    expect(expiresAt - createdAt).toBeGreaterThanOrEqual(SEVEN_DAYS_IN_MS - 1000);
    expect(expiresAt - createdAt).toBeLessThanOrEqual(SEVEN_DAYS_IN_MS + 1000);

    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(createdAt + ONE_DAY_IN_MS + 1000));
      expect(await auth.api.getSession({ headers })).not.toBeNull();
      expect(new Date(sessionRows[0]!.expiresAt).getTime()).toBeGreaterThan(expiresAt);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps password and CSRF controls explicit', () => {
    const auth = createAuth(TEST_DB_URL, TEST_SECRET, TEST_URL);

    expect(auth.options.emailAndPassword).toMatchObject({
      minPasswordLength: 8,
      maxPasswordLength: 128,
    });
    expect(auth.options.advanced).toMatchObject({
      disableCSRFCheck: false,
      disableOriginCheck: false,
    });
  });

  it('uses explicit HttpOnly SameSite=Lax cookies outside production', () => {
    const auth = createAuth(TEST_DB_URL, TEST_SECRET, TEST_URL);

    expect(auth.options.advanced?.defaultCookieAttributes).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
    });
    expect(auth.options.advanced?.useSecureCookies).toBe(false);
  });

  it('disables Better Auth email/password sign-up at the provider level', async () => {
    const auth = createAuth(TEST_DB_URL, TEST_SECRET, TEST_URL);

    expect(auth.options.emailAndPassword?.disableSignUp).toBe(true);
    await expect(
      auth.api.signUpEmail({
        body: {
          name: 'Public Signup',
          email: 'public-signup@campusos.test',
          password: 's3cure-password',
        },
        headers: new Headers(),
      })
    ).rejects.toThrow();
    expect(store.user).toHaveLength(0);
    expect(store.account).toHaveLength(0);
  });

  it('still signs in a developer-provisioned account while sign-up is disabled', async () => {
    const auth = createAuth(TEST_DB_URL, TEST_SECRET, TEST_URL);
    const email = 'provisioned@campusos.test';
    const password = 's3cure-password';
    await provisionUser({ name: 'Provisioned User', email, password, role: 'faculty' });

    const signIn = await auth.api.signInEmail({
      body: { email, password },
      headers: new Headers(),
      returnHeaders: true,
    });

    expect(signIn.response.user.email).toBe(email);
    expect(signIn.response.user.role).toBe('faculty');
    expect(await auth.api.getSession({ headers: cookieHeaders(signIn.headers) })).not.toBeNull();
  });

  it('trusts localhost origins outside production', () => {
    const auth = createAuth(
      TEST_DB_URL,
      TEST_SECRET,
      TEST_URL,
      ['https://app.example']
    );

    expect(
      (auth.options as { trustedOrigins?: string[] }).trustedOrigins
    ).toEqual([
      'https://app.example',
      'http://localhost:5173',
      'http://localhost:5174',
      'http://localhost:4173',
    ]);
  });

  it('removes localhost origins in production', () => {
    const auth = createAuth(
      TEST_DB_URL,
      TEST_SECRET,
      PRODUCTION_URL,
      [
        'https://app.example',
        'http://localhost:5173',
        'http://127.0.0.1:3000',
      ],
      true
    );

    expect(
      (auth.options as { trustedOrigins?: string[] }).trustedOrigins
    ).toEqual(['https://app.example']);
  });

  it('rejects a non-HTTPS BETTER_AUTH_URL in production', () => {
    expect(() =>
      createAuth(TEST_DB_URL, TEST_SECRET, TEST_URL, [], true)
    ).toThrow('Production BETTER_AUTH_URL must use HTTPS');
  });

  it('rejects a short BETTER_AUTH_SECRET in production', () => {
    expect(() =>
      createAuth(TEST_DB_URL, 'too-short', PRODUCTION_URL, ['https://app.example'], true)
    ).toThrow('BETTER_AUTH_SECRET must be at least 32 characters');
  });

  it('requires a trusted origin in production', () => {
    expect(() =>
      createAuth(TEST_DB_URL, TEST_SECRET, PRODUCTION_URL, [], true)
    ).toThrow('requires a trusted origin');
  });

  it('rejects a non-HTTPS trusted origin in production', () => {
    expect(() =>
      createAuth(
        TEST_DB_URL,
        TEST_SECRET,
        PRODUCTION_URL,
        ['http://app.example'],
        true
      )
    ).toThrow('Production trusted origins must use HTTPS');
  });

  it('rejects a malformed BETTER_AUTH_URL in production', () => {
    expect(() =>
      createAuth(TEST_DB_URL, TEST_SECRET, 'not-a-url', [], true)
    ).toThrow('HTTPS URL');
  });

  it('allows HTTP BETTER_AUTH_URL outside production', () => {
    expect(() =>
      createAuth(TEST_DB_URL, TEST_SECRET, TEST_URL, [], false)
    ).not.toThrow();
  });

  it('uses Secure, prefixed session cookies when production runs on HTTPS', async () => {
    const auth = createAuth(
      TEST_DB_URL,
      TEST_SECRET,
      PRODUCTION_URL,
      ['https://app.example'],
      true
    );

    await provisionUser({
      name: 'Secure Cookie Test',
      email: 'secure-cookie@campusos.test',
      password: 's3cure-password',
    });
    const signIn = await auth.api.signInEmail({
      body: {
        email: 'secure-cookie@campusos.test',
        password: 's3cure-password',
      },
      headers: new Headers(),
      returnHeaders: true,
    });

    expect(auth.options.advanced?.useSecureCookies).toBe(true);
    const sessionCookie = setCookies(signIn.headers).find((cookie) =>
      cookie.startsWith('__Secure-better-auth.session_token=')
    );
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie).toContain('Secure');
    expect(sessionCookie).toContain('HttpOnly');
    expect(sessionCookie).toContain('SameSite=Lax');
  });

  it('revokes every other session and rotates the current session cookie on password change', async () => {
    const auth = createAuth(TEST_DB_URL, TEST_SECRET, TEST_URL);
    const email = 'password-change@campusos.test';
    const oldPassword = 's3cure-password';
    const newPassword = 'n3w-s3cure-password';

    await provisionUser({ name: 'Password Change Test', email, password: oldPassword });
    const firstLogin = await auth.api.signInEmail({
      body: { email, password: oldPassword },
      headers: new Headers(),
      returnHeaders: true,
    });
    const firstDevice = cookieHeaders(firstLogin.headers);
    expect(await auth.api.getSession({ headers: firstDevice })).not.toBeNull();

    const signIn = await auth.api.signInEmail({
      body: { email, password: oldPassword },
      headers: new Headers(),
      returnHeaders: true,
    });
    const secondDevice = cookieHeaders(signIn.headers);
    expect(await auth.api.getSession({ headers: secondDevice })).not.toBeNull();
    expect(store.session).toHaveLength(2);

    const changed = await auth.api.changePassword({
      body: { currentPassword: oldPassword, newPassword, revokeOtherSessions: true },
      headers: firstDevice,
      returnHeaders: true,
    });

    // Better Auth rotates the current session rather than preserving its old
    // token: the replacement cookie keeps this device signed in.
    const rotatedDevice = cookieHeaders(changed.headers);
    expect(rotatedDevice.get('cookie')).toBeTruthy();
    expect(await auth.api.getSession({ headers: rotatedDevice })).not.toBeNull();

    // Both pre-change cookies are now dead, including the requesting device's.
    expect(await auth.api.getSession({ headers: firstDevice })).toBeNull();
    expect(await auth.api.getSession({ headers: secondDevice })).toBeNull();
    expect(store.session).toHaveLength(1);

    await expect(
      auth.api.signInEmail({
        body: { email, password: oldPassword },
        headers: new Headers(),
        returnHeaders: true,
      })
    ).rejects.toThrow();

    const newLogin = await auth.api.signInEmail({
      body: { email, password: newPassword },
      headers: new Headers(),
      returnHeaders: true,
    });
    expect(newLogin.response.user.email).toBe(email);
  });

  it('leaves the password and every session intact when the current password is wrong', async () => {
    const auth = createAuth(TEST_DB_URL, TEST_SECRET, TEST_URL);
    const email = 'wrong-password@campusos.test';
    const oldPassword = 's3cure-password';
    const newPassword = 'n3w-s3cure-password';

    await provisionUser({ name: 'Wrong Password Test', email, password: oldPassword });
    const firstLogin = await auth.api.signInEmail({
      body: { email, password: oldPassword },
      headers: new Headers(),
      returnHeaders: true,
    });
    const firstDevice = cookieHeaders(firstLogin.headers);

    const signIn = await auth.api.signInEmail({
      body: { email, password: oldPassword },
      headers: new Headers(),
      returnHeaders: true,
    });
    const secondDevice = cookieHeaders(signIn.headers);
    expect(store.session).toHaveLength(2);

    await expect(
      auth.api.changePassword({
        body: { currentPassword: 'not-the-password', newPassword, revokeOtherSessions: true },
        headers: firstDevice,
        returnHeaders: true,
      })
    ).rejects.toThrow();

    expect(store.session).toHaveLength(2);
    expect(await auth.api.getSession({ headers: firstDevice })).not.toBeNull();
    expect(await auth.api.getSession({ headers: secondDevice })).not.toBeNull();

    await expect(
      auth.api.signInEmail({
        body: { email, password: newPassword },
        headers: new Headers(),
        returnHeaders: true,
      })
    ).rejects.toThrow();

    const oldLogin = await auth.api.signInEmail({
      body: { email, password: oldPassword },
      headers: new Headers(),
      returnHeaders: true,
    });
    expect(oldLogin.response.user.email).toBe(email);
  });

  it('does not return a revoked session from a stale cookie', async () => {
    const auth = createAuth(TEST_DB_URL, TEST_SECRET, TEST_URL);
    const headers = new Headers();
    await provisionUser({
      name: 'Revocation Test',
      email: 'revocation@campusos.test',
      password: 's3cure-password',
    });
    const signIn = await auth.api.signInEmail({
      body: {
        email: 'revocation@campusos.test',
        password: 's3cure-password',
      },
      headers,
      returnHeaders: true,
    });

    const issuedCookies = setCookies(signIn.headers);
    expect(issuedCookies.some((cookie) => cookie.includes('session_data'))).toBe(false);

    const authenticatedHeaders = cookieHeaders(signIn.headers);

    expect(
      await auth.api.getSession({ headers: authenticatedHeaders })
    ).not.toBeNull();

    const token = signIn.response.token;
    if (!token) throw new Error('sign-in did not return a session token');

    await auth.api.revokeSession({
      body: { token },
      headers: authenticatedHeaders,
    });

    expect(
      await auth.api.getSession({ headers: authenticatedHeaders })
    ).toBeNull();
  });
});
