// Batch 5C — HTTP-level tests for all custom auth/session endpoints under
// /api/v1/auth (src/auth/routes.ts). The real registered application
// (src/index.ts) is driven via app.request(); global middleware, CSRF/CORS,
// route-level limiters, zod validators and the handlers all run for real.
//
// Stubbed boundaries: Better Auth (createAuth) and the Neon client
// (createDbClient). Collaborator modules the handlers reach for
// (repositories/people, repositories/accounts, lib/audit, services/people) are
// automocked so sensitive arguments — session-scoping ids,
// audit records, derived registration numbers — can be asserted exactly.
//
// Not duplicated from Batch 5B (index.security/validation tests): CSRF/CORS
// envelopes, malformed JSON → sanitized 400 validation envelope on login, and
// CSRF-rejected requests not consuming rate-limit quota.
//
// Phase 2A fixed here:
//   F3. The disabled-account lookup now fails closed on both login and
//       requireAuth, and disabled sessions are blocked immediately.
//   F7. Better Auth cookie caching is disabled, so revocation, deletion,
//       disabled accounts and role changes are authoritative on every request.
//
// Phase 2B fixed here:
//   F1. login returns only public user fields; raw provider tokens stay in
//       the forwarded HttpOnly cookie. Public registration is removed.
//   F2. /me returns public user/session metadata with no session token.
//   Admin /auth/sessions likewise redacts every listed session token.
//
// Phase 2D fixed here:
//   Password changes pass revokeOtherSessions:true, so Better Auth revokes
//   every session and rotates the current one through its supported flow.
//   The replacement token is forwarded only as Set-Cookie and never returned,
//   logged, or audited.
//
// Phase 2E fixed here:
//   F4. Anonymous change-password traffic is limited per IP, authenticated
//       changes are limited per user ID, so anonymous requests cannot exhaust
//       a signed-in user's bucket.
//   F5. Password-change failures are classified: wrong current password,
//       invalid new password, expired session, and provider/rotation failures
//       no longer share one misleading 400 response.
//   F6. Logout catches provider failures, clears Better Auth cookies locally,
//       and returns an explicit 503 instead of falsely reporting success.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { APIError } from 'better-auth/api';
import app from '../index';
import {
  deleteSessionById,
  deleteSessionForUser,
  findSessionForUser,
  isUserDisabled,
  listSessionsForUser,
  listSessionsForUserPage,
  type AdminSessionRow,
  type SessionRow,
} from '../repositories/accounts';
import { getUserByEmail, getUserById } from '../repositories/people';
import { writeBestEffortAudit } from '../lib/audit';
import { createDbClient } from '../db/client';
import {
  ALLOWED_ORIGIN,
  ApiErrorBody,
  PROVIDER_CHANGED_PASSWORD_COOKIE,
  PROVIDER_CHANGED_PASSWORD_TOKEN,
  PROVIDER_CLEAR_COOKIE,
  PROVIDER_LOGIN_COOKIE,
  PROVIDER_LOGIN_TOKEN,
  PROVIDER_LOGIN_USER_ID,
  TEST_SESSION,
  TEST_USER,
  UUID_V4,
  type DbStub,
  getAuthStub,
  getDbStub,
  getSetCookies,
  installTestEnv,
  postJson,
  readJson,
  resetBoundaryStubs,
  sessionHeaders,
  uniqueIp,
} from '../test/http';

vi.mock('./config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./config')>();
  const { getAuthStub } = await import('../test/http');
  return {
    ...actual,
    createAuth: vi.fn(() => getAuthStub()) as unknown as typeof actual.createAuth,
  };
});
vi.mock('../db/client', async () => {
  const { getDbStub } = await import('../test/http');
  return {
    createDbClient: vi.fn(() => getDbStub()) as unknown as typeof import('../db/client').createDbClient,
  };
});
vi.mock('../repositories/people');
vi.mock('../repositories/accounts');
vi.mock('../lib/audit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/audit')>();
  return {
    ...actual,
    writeBestEffortAudit: vi.fn(actual.writeBestEffortAudit),
  };
});
vi.mock('../services/people');

installTestEnv();

// Hono's logger captures console.log at import time, so spies must be
// installed with vi.hoisted before `import app` evaluates. Silence output;
// assert observability explicitly where relevant.
const logSpy = vi.hoisted(() => vi.spyOn(console, 'log').mockImplementation(() => {}));
const warnSpy = vi.hoisted(() => vi.spyOn(console, 'warn').mockImplementation(() => {}));

afterAll(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  resetBoundaryStubs();
  vi.clearAllMocks();
  // Reset collaborator mocks fully so no once-queue/implementation leaks
  // between tests, then install deterministic defaults.
  vi.mocked(createDbClient)
    .mockReset()
    .mockReturnValue(getDbStub() as never);
  vi.mocked(getUserByEmail).mockReset();
  vi.mocked(getUserById).mockReset();
  vi.mocked(isUserDisabled).mockReset().mockResolvedValue(false);
  vi.mocked(listSessionsForUser).mockReset().mockResolvedValue([]);
  vi.mocked(listSessionsForUserPage)
    .mockReset()
    .mockResolvedValue({ rows: [], total: 0 });
  vi.mocked(findSessionForUser).mockReset();
  vi.mocked(deleteSessionById).mockReset();
  vi.mocked(deleteSessionForUser).mockReset();
  dbWithInsert();
});

type InsertDb = DbStub & {
  insert: (_table: unknown) => { values: (_event: unknown) => Promise<unknown> };
};

function dbWithInsert(): InsertDb {
  const db = getDbStub() as InsertDb;
  db.insert = vi.fn(() => ({ values: vi.fn(async () => [{ ok: 1 }]) }));
  return db;
}

// ---------------------------------------------------------------------------
// Fixtures and request helpers
// ---------------------------------------------------------------------------

const SESSION_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SESSION_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const TARGET_USER_ID = '99999999-9999-4999-8999-999999999999';

type ValidationErrorBody = {
  error: {
    code: 'VALIDATION_FAILED';
    message: string;
    details: Array<{ path: string; message: string }>;
    requestId: string;
  };
};

/** Session row as returned by repositories/accounts. */
function sessionRow(id: string, token: string): SessionRow {
  const at = new Date('2026-01-02T03:04:05.000Z');
  return {
    id,
    token,
    createdAt: at,
    updatedAt: at,
    expiresAt: at,
    ipAddress: null,
    userAgent: null,
  };
}

function failedPasswordAudit(reason: string) {
  return {
    actorUserId: TEST_USER.id,
    action: 'user.password_change_failed',
    resourceType: 'user',
    resourceId: TEST_USER.id,
    requestId: expect.stringMatching(UUID_V4),
    metadata: { reason },
  };
}

/** Login request; caller headers (e.g. CF-Connecting-IP) override defaults. */
function login(body: unknown, headers: Record<string, string> = {}) {
  return app.request(
    '/api/v1/auth/login',
    postJson(body, {
      Origin: ALLOWED_ORIGIN,
      'CF-Connecting-IP': uniqueIp(),
      ...headers,
    })
  );
}

/** Register request; caller headers override defaults. */
function register(body: unknown, headers: Record<string, string> = {}) {
  return app.request(
    '/api/v1/auth/register',
    postJson(body, {
      Origin: ALLOWED_ORIGIN,
      'CF-Connecting-IP': uniqueIp(),
      ...headers,
    })
  );
}

function logout(headers: Record<string, string> = {}) {
  return app.request('/api/v1/auth/logout', postJson({}, headers));
}

function me(headers: Record<string, string> = {}) {
  return app.request('/api/v1/auth/me', { headers });
}

function changePassword(
  body: unknown,
  headers: Record<string, string> = {},
  ip: string = uniqueIp()
) {
  return app.request(
    '/api/v1/auth/change-password',
    postJson(body, { ...headers, 'CF-Connecting-IP': ip })
  );
}

function mySessions(headers: Record<string, string> = {}) {
  return app.request('/api/v1/auth/my-sessions', { headers });
}

function deleteSession(id: string, headers: Record<string, string> = {}) {
  return app.request(`/api/v1/auth/my-sessions/${id}`, { method: 'DELETE', headers });
}

function revokeSession(body: unknown, headers: Record<string, string> = {}) {
  return app.request('/api/v1/auth/revoke-session', postJson(body, headers));
}

function listSessions(
  userId: string,
  headers: Record<string, string> = {},
  query: Record<string, string> = {}
) {
  const params = [
    `userId=${encodeURIComponent(userId)}`,
    ...Object.entries(query).map(
      ([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`
    ),
  ].join('&');
  return app.request(`/api/v1/auth/sessions?${params}`, { headers });
}

function adminSessionRow(
  id: string,
  userId: string,
  token: string,
  overrides: Partial<AdminSessionRow> = {}
): AdminSessionRow {
  return {
    ...sessionRow(id, token),
    userId,
    ...overrides,
  };
}

/** Malformed JSON body used to prove quota consumption before validation. */
function malformed(path: string, ip: string) {
  return app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'CF-Connecting-IP': ip },
    body: '{"email":',
  });
}

// ---------------------------------------------------------------------------
// POST /api/v1/auth/login
// ---------------------------------------------------------------------------

describe('POST /api/v1/auth/login', () => {
  it('authenticates, forwards the cookie, audits, and returns only public user fields', async () => {
    const res = await login({ email: 'student@api.test', password: 'password123' });

    expect(res.status).toBe(200);
    const body = await readJson<{
      user: { id: string; email: string; role: string };
      token?: string;
    }>(res);
    expect(body.user).toEqual(
      expect.objectContaining({
        id: PROVIDER_LOGIN_USER_ID,
        email: 'student@api.test',
        role: 'student',
      })
    );
    expect(body).not.toHaveProperty('token');
    expect(JSON.stringify(body)).not.toContain(PROVIDER_LOGIN_TOKEN);
    expect(getSetCookies(res)).toEqual([PROVIDER_LOGIN_COOKIE]);

    expect(getUserByEmail).toHaveBeenCalledWith(getDbStub(), 'student@api.test');

    const auth = getAuthStub();
    expect(auth.api.signInEmail).toHaveBeenCalledTimes(1);
    const arg = auth.api.signInEmail.mock.calls[0][0];
    expect(arg.body).toEqual({ email: 'student@api.test', password: 'password123' });
    expect(arg.returnHeaders).toBe(true);
    expect(arg.headers).toBeInstanceOf(Headers);

    expect(writeBestEffortAudit).toHaveBeenCalledWith(getDbStub(), {
      actorUserId: PROVIDER_LOGIN_USER_ID,
      action: 'user.login',
      resourceType: 'user',
      resourceId: PROVIDER_LOGIN_USER_ID,
      requestId: expect.stringMatching(UUID_V4),
    });
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('auth.login'));
  });

  it('does not distinguish unknown users from wrong passwords (identical 401 + audit)', async () => {
    // Unknown email: lookup returns null (default) and the provider rejects.
    vi.mocked(getAuthStub().api.signInEmail).mockRejectedValueOnce(
      new Error('invalid email or password')
    );
    const unknown = await login({ email: 'nobody@api.test', password: 'password123' });

    // Known user, wrong password: lookup returns the account, provider rejects.
    vi.mocked(getUserByEmail).mockResolvedValueOnce({
      id: TEST_USER.id,
      email: 'student@api.test',
      disabledAt: null,
    } as never);
    vi.mocked(getAuthStub().api.signInEmail).mockRejectedValueOnce(
      new Error('invalid email or password')
    );
    const wrong = await login({ email: 'student@api.test', password: 'wrong-password' });

    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    const unknownBody = await readJson<ApiErrorBody>(unknown);
    const wrongBody = await readJson<ApiErrorBody>(wrong);
    expect(unknownBody.error.code).toBe('INVALID_CREDENTIALS');
    expect(wrongBody.error.code).toBe('INVALID_CREDENTIALS');
    expect(unknownBody.error.message).toBe(wrongBody.error.message);
    expect(JSON.stringify(wrongBody)).not.toContain('wrong-password');

    expect(writeBestEffortAudit).toHaveBeenNthCalledWith(1, getDbStub(), {
      actorUserId: null,
      action: 'auth.failure',
      resourceType: 'user',
      requestId: expect.stringMatching(UUID_V4),
      metadata: { reason: 'invalid_credentials' },
    });
    expect(writeBestEffortAudit).toHaveBeenNthCalledWith(2, getDbStub(), {
      actorUserId: null,
      action: 'auth.failure',
      resourceType: 'user',
      requestId: expect.stringMatching(UUID_V4),
      metadata: { reason: 'invalid_credentials' },
    });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('auth.login_failed'));
  });

  it('treats a provider success payload without a user as invalid credentials', async () => {
    vi.mocked(getAuthStub().api.signInEmail).mockResolvedValueOnce({
      response: {},
      headers: new Headers(),
    } as never);

    const res = await login({ email: 'student@api.test', password: 'password123' });

    expect(res.status).toBe(401);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('INVALID_CREDENTIALS');
    expect(getSetCookies(res)).toEqual([]);
    expect(writeBestEffortAudit).toHaveBeenCalledWith(getDbStub(), {
      actorUserId: null,
      action: 'auth.failure',
      resourceType: 'user',
      requestId: expect.stringMatching(UUID_V4),
      metadata: { reason: 'invalid_credentials' },
    });
  });

  it('blocks disabled accounts before contacting the provider and audits the refusal', async () => {
    const disabledId = '66666666-6666-4666-8666-666666666666';
    vi.mocked(getUserByEmail).mockResolvedValueOnce({
      id: disabledId,
      email: 'disabled@api.test',
      disabledAt: new Date('2026-01-01T00:00:00.000Z'),
    } as never);

    const res = await login({ email: 'disabled@api.test', password: 'password123' });

    expect(res.status).toBe(403);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'ACCOUNT_DISABLED',
        message: 'This account has been disabled. Contact an administrator.',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(getAuthStub().api.signInEmail).not.toHaveBeenCalled();
    expect(writeBestEffortAudit).toHaveBeenCalledWith(getDbStub(), {
      actorUserId: disabledId,
      action: 'auth.failure',
      resourceType: 'user',
      resourceId: disabledId,
      requestId: expect.stringMatching(UUID_V4),
      metadata: { reason: 'account_disabled' },
    });
  });

  it('normalizes email casing before checking disabled accounts and signing in', async () => {
    const disabledId = '77777777-7777-4777-8777-777777777777';
    vi.mocked(getUserByEmail).mockResolvedValueOnce({
      id: disabledId,
      email: 'disabled@api.test',
      disabledAt: new Date('2026-01-01T00:00:00.000Z'),
    } as never);

    const res = await login({
      email: ' DISABLED@API.TEST ',
      password: 'password123',
    });

    expect(res.status).toBe(403);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('ACCOUNT_DISABLED');
    expect(getUserByEmail).toHaveBeenCalledWith(getDbStub(), 'disabled@api.test');
    expect(getAuthStub().api.signInEmail).not.toHaveBeenCalled();
  });

  it('fails closed when the disabled-account lookup throws (F3)', async () => {
    vi.mocked(getUserByEmail).mockRejectedValueOnce(new Error('neon connection refused'));

    const res = await login({ email: 'student@api.test', password: 'password123' });

    expect(res.status).toBe(503);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'AUTH_UNAVAILABLE',
        message: 'Authentication temporarily unavailable',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(getAuthStub().api.signInEmail).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('login.disabled_check_failed')
    );
  });

  it('completes login when audit persistence fails and logs the failure without metadata', async () => {
    const db = dbWithInsert();
    db.insert = vi.fn(() => ({
      values: vi.fn(() => Promise.reject(new Error('audit store down'))),
    }));

    const res = await login({ email: 'student@api.test', password: 'password123' });

    expect(res.status).toBe(200);
    expect(writeBestEffortAudit).toHaveBeenCalledWith(getDbStub(), {
      actorUserId: PROVIDER_LOGIN_USER_ID,
      action: 'user.login',
      resourceType: 'user',
      resourceId: PROVIDER_LOGIN_USER_ID,
      requestId: expect.stringMatching(UUID_V4),
    });

    const failureLog = warnSpy.mock.calls
      .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
      .find((entry) => entry.event === 'audit.write_failed');
    expect(failureLog).toEqual(
      expect.objectContaining({
        level: 'warn',
        event: 'audit.write_failed',
        action: 'user.login',
        requestId: expect.stringMatching(UUID_V4),
      })
    );
    expect(failureLog).not.toHaveProperty('metadata');
    expect(failureLog).not.toHaveProperty('stack');
    expect(JSON.stringify(failureLog)).not.toContain('student@api.test');
  });

  it('re-checks the disabled flag on every login attempt', async () => {
    const first = await login({ email: 'student@api.test', password: 'password123' });
    expect(first.status).toBe(200);

    vi.mocked(getUserByEmail).mockResolvedValue({
      id: TEST_USER.id,
      email: 'student@api.test',
      disabledAt: new Date(),
    } as never);

    const second = await login({ email: 'student@api.test', password: 'password123' });
    expect(second.status).toBe(403);
    expect(getAuthStub().api.signInEmail).toHaveBeenCalledTimes(1); // never reached the provider
  });

  it('fails closed without a database context', async () => {
    vi.mocked(createDbClient).mockReturnValueOnce(undefined as never);

    const res = await login({ email: 'student@api.test', password: 'password123' });

    expect(res.status).toBe(503);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('AUTH_UNAVAILABLE');
    expect(getUserByEmail).not.toHaveBeenCalled();
    expect(getAuthStub().api.signInEmail).not.toHaveBeenCalled();
    expect(writeBestEffortAudit).not.toHaveBeenCalled();
  });

  it('tolerates provider headers without getSetCookie (no cookie forwarded)', async () => {
    vi.mocked(getAuthStub().api.signInEmail).mockResolvedValueOnce({
      response: {
        user: { id: PROVIDER_LOGIN_USER_ID, email: 'student@api.test', role: 'student' },
        token: PROVIDER_LOGIN_TOKEN,
      },
      headers: {} as Headers,
    } as never);

    const res = await login({ email: 'student@api.test', password: 'password123' });

    expect(res.status).toBe(200);
    expect(getSetCookies(res)).toEqual([]);
  });

  it('caps at 10/15min and counts validator-rejected and malformed requests', async () => {
    const ip = '203.0.113.10';
    for (let i = 0; i < 9; i += 1) {
      const rejected = await login({}, { 'CF-Connecting-IP': ip });
      expect(rejected.status).toBe(400); // limiter runs before the validator
    }
    const parseFailure = await malformed('/api/v1/auth/login', ip);
    expect(parseFailure.status).toBe(400); // malformed JSON; quota consumed

    const capped = await login({}, { 'CF-Connecting-IP': ip });
    expect(capped.status).toBe(429);
    expect(await readJson<ApiErrorBody>(capped)).toEqual({
      error: {
        code: 'AUTH_RATE_LIMITED',
        message: 'Too many requests. Please try again later.',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(getAuthStub().api.signInEmail).not.toHaveBeenCalled();

    // A fresh client IP owns an independent bucket.
    const fresh = await login({ email: 'student@api.test', password: 'password123' });
    expect(fresh.status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/auth/register (removed)
// ---------------------------------------------------------------------------

describe('POST /api/v1/auth/register (removed)', () => {
  it('is not routed and cannot reach the provider sign-up API', async () => {
    const res = await register({
      name: 'Jane Doe',
      email: 'jane@example.com',
      password: 'password123',
    });

    expect(res.status).toBe(404);
    expect(getAuthStub().api.signUpEmail).not.toHaveBeenCalled();
  });

  it('role-injection probes cannot create an account', async () => {
    const res = await register({
      name: 'Impersonator',
      email: 'impersonator@example.com',
      password: 'password123',
      role: 'admin',
    });

    expect(res.status).toBe(404);
    expect(getAuthStub().api.signUpEmail).not.toHaveBeenCalled();
  });

  it('does not mount Better Auth sign-up endpoints', async () => {
    for (const path of [
      '/api/v1/auth/sign-up/email',
      '/api/auth/sign-up/email',
    ]) {
      const res = await app.request(
        path,
        postJson({
          name: 'Direct Probe',
          email: 'direct@example.com',
          password: 'password123',
        })
      );
      expect(res.status).toBe(404);
    }
    expect(getAuthStub().api.signUpEmail).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/auth/logout
// ---------------------------------------------------------------------------

describe('POST /api/v1/auth/logout', () => {
  it('signs out via the provider and forwards the clearing cookie', async () => {
    const res = await logout(sessionHeaders());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Logged out successfully' });
    expect(getSetCookies(res)).toEqual([PROVIDER_CLEAR_COOKIE]);

    const auth = getAuthStub();
    expect(auth.api.signOut).toHaveBeenCalledTimes(1);
    expect(auth.api.signOut.mock.calls[0][0]).toEqual({
      headers: expect.any(Headers),
      returnHeaders: true,
    });
    expect(findSessionForUser).toHaveBeenCalledWith(
      getDbStub(),
      TEST_SESSION.id,
      TEST_USER.id
    );
    expect(writeBestEffortAudit).toHaveBeenCalledWith(getDbStub(), {
      actorUserId: TEST_SESSION.userId,
      action: 'session.logout',
      resourceType: 'session',
      resourceId: TEST_SESSION.id,
      requestId: expect.stringMatching(UUID_V4),
    });
  });

  it('does not claim success when the server session remains after signOut (F6)', async () => {
    vi.mocked(findSessionForUser).mockResolvedValueOnce(
      sessionRow(TEST_SESSION.id, TEST_SESSION.token)
    );

    const res = await logout(sessionHeaders());

    expect(res.status).toBe(503);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('LOGOUT_UNAVAILABLE');
    expect(getSetCookies(res).every((cookie) => cookie.includes('Max-Age=0'))).toBe(true);
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('auth.logout'));
    expect(writeBestEffortAudit).not.toHaveBeenCalled();
  });

  it('clears cookies and reports a 503 when provider signOut fails (F6)', async () => {
    vi.mocked(getAuthStub().api.signOut).mockRejectedValueOnce(
      new Error('provider unavailable')
    );

    const res = await logout(sessionHeaders());

    expect(res.status).toBe(503);
    const body = await readJson<ApiErrorBody>(res);
    expect(body).toEqual({
      error: {
        code: 'LOGOUT_UNAVAILABLE',
        message:
          'Logout could not be confirmed. Local session cookies were cleared; please try again.',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(JSON.stringify(body)).not.toContain('provider unavailable');
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('auth.logout_failed'));

    const cookies = getSetCookies(res);
    expect(cookies).toHaveLength(4);
    expect(cookies.every((cookie) => cookie.includes('Max-Age=0'))).toBe(true);
    expect(
      cookies.some((cookie) =>
        cookie.startsWith('__Secure-better-auth.session_token=')
      )
    ).toBe(true);
    expect(JSON.stringify(body)).not.toContain('Logged out successfully');
    expect(writeBestEffortAudit).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/auth/me
// ---------------------------------------------------------------------------

describe('GET /api/v1/auth/me', () => {
  it('returns the authenticated user and token-free session context', async () => {
    const res = await me(sessionHeaders({ role: 'faculty' }));

    expect(res.status).toBe(200);
    const body = await readJson<{
      user: { id: string; role: string };
      session: Record<string, unknown>;
    }>(res);
    expect(body.user.id).toBe(TEST_USER.id);
    expect(body.user.role).toBe('faculty');
    expect(body.session).toEqual({
      id: TEST_SESSION.id,
      userId: TEST_SESSION.userId,
      createdAt: TEST_SESSION.createdAt,
      expiresAt: TEST_SESSION.expiresAt,
    });
    expect(body.session).not.toHaveProperty('token');
    expect(JSON.stringify(body)).not.toContain(TEST_SESSION.token);
    expect(isUserDisabled).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/auth/change-password
// ---------------------------------------------------------------------------

describe('POST /api/v1/auth/change-password', () => {
  it('revokes other sessions through the provider, rotates the current cookie, and never exposes the token', async () => {
    const res = await changePassword(
      { currentPassword: 'old-password-1', newPassword: 'new-password-123' },
      sessionHeaders()
    );

    expect(res.status).toBe(200);
    const body = await readJson<{ message: string }>(res);
    expect(body).toEqual({ message: 'Password changed successfully' });
    expect(JSON.stringify(body)).not.toContain(PROVIDER_CHANGED_PASSWORD_TOKEN);
    expect(getSetCookies(res)).toEqual([PROVIDER_CHANGED_PASSWORD_COOKIE]);

    const auth = getAuthStub();
    expect(auth.api.changePassword).toHaveBeenCalledTimes(1);
    expect(auth.api.changePassword.mock.calls[0][0]).toEqual({
      body: {
        currentPassword: 'old-password-1',
        newPassword: 'new-password-123',
        revokeOtherSessions: true,
      },
      headers: expect.any(Headers),
      returnHeaders: true,
    });

    expect(writeBestEffortAudit).toHaveBeenCalledWith(getDbStub(), {
      actorUserId: TEST_USER.id,
      action: 'user.password_changed',
      resourceType: 'user',
      resourceId: TEST_USER.id,
      requestId: expect.stringMatching(UUID_V4),
    });
    expect(JSON.stringify(vi.mocked(writeBestEffortAudit).mock.calls)).not.toContain(
      PROVIDER_CHANGED_PASSWORD_TOKEN
    );
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('auth.password_changed')
    );
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain(
      PROVIDER_CHANGED_PASSWORD_TOKEN
    );
    // Session revocation is owned by Better Auth's rotation flow, not ad-hoc
    // repository deletes that could accidentally remove the current session.
    expect(listSessionsForUser).not.toHaveBeenCalled();
    expect(deleteSessionById).not.toHaveBeenCalled();
  });

  it('maps an invalid current password to a 400 credential error (F5)', async () => {
    vi.mocked(getAuthStub().api.changePassword).mockRejectedValueOnce(
      APIError.from('BAD_REQUEST', {
        code: 'INVALID_PASSWORD',
        message: 'Invalid password',
      })
    );

    const res = await changePassword(
      { currentPassword: 'old-password-1', newPassword: 'new-password-123' },
      sessionHeaders()
    );

    expect(res.status).toBe(400);
    const body = await readJson<ApiErrorBody>(res);
    expect(body).toEqual({
      error: {
        code: 'PASSWORD_CHANGE_FAILED',
        message: 'Current password is incorrect',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(getSetCookies(res)).toEqual([]);
    expect(writeBestEffortAudit).toHaveBeenCalledWith(
      getDbStub(),
      failedPasswordAudit('invalid_current_password')
    );
    expect(JSON.stringify(vi.mocked(writeBestEffortAudit).mock.calls)).not.toContain(
      'old-password-1'
    );
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('auth.password_change_rejected')
    );
  });

  it('classifies a rejected new password separately from a bad current password (F5)', async () => {
    vi.mocked(getAuthStub().api.changePassword).mockRejectedValueOnce(
      APIError.from('BAD_REQUEST', {
        code: 'PASSWORD_TOO_LONG',
        message: 'Password too long',
      })
    );

    const res = await changePassword(
      { currentPassword: 'old-password-1', newPassword: 'new-password-123' },
      sessionHeaders()
    );

    expect(res.status).toBe(400);
    const body = await readJson<ApiErrorBody>(res);
    expect(body.error.code).toBe('INVALID_NEW_PASSWORD');
    expect(body.error.message).toBe('New password does not meet requirements');
    expect(JSON.stringify(body)).not.toContain('Password too long');
    expect(getSetCookies(res)).toEqual([]);
    expect(writeBestEffortAudit).toHaveBeenCalledWith(
      getDbStub(),
      failedPasswordAudit('invalid_new_password')
    );
    expect(JSON.stringify(vi.mocked(writeBestEffortAudit).mock.calls)).not.toContain(
      'new-password-123'
    );
  });

  it('returns 401 when the provider session is no longer valid (F5)', async () => {
    vi.mocked(getAuthStub().api.changePassword).mockRejectedValueOnce(
      APIError.from('UNAUTHORIZED', {
        code: 'SESSION_EXPIRED',
        message: 'Session expired',
      })
    );

    const res = await changePassword(
      { currentPassword: 'old-password-1', newPassword: 'new-password-123' },
      sessionHeaders()
    );

    expect(res.status).toBe(401);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('SESSION_EXPIRED');
    expect(getSetCookies(res)).toEqual([]);
    expect(writeBestEffortAudit).toHaveBeenCalledWith(
      getDbStub(),
      failedPasswordAudit('session_expired')
    );
  });

  it('maps provider/DB outages to 503 without leaking the cause or setting cookies (F5)', async () => {
    vi.mocked(getAuthStub().api.changePassword).mockRejectedValueOnce(
      new Error('provider unavailable')
    );

    const res = await changePassword(
      { currentPassword: 'old-password-1', newPassword: 'new-password-123' },
      sessionHeaders()
    );

    expect(res.status).toBe(503);
    const body = await readJson<ApiErrorBody>(res);
    expect(body).toEqual({
      error: {
        code: 'PASSWORD_CHANGE_UNAVAILABLE',
        message: 'Password change temporarily unavailable',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(JSON.stringify(body)).not.toContain('provider unavailable');
    expect(getSetCookies(res)).toEqual([]);
    expect(writeBestEffortAudit).toHaveBeenCalledWith(
      getDbStub(),
      failedPasswordAudit('provider_unavailable')
    );
    expect(JSON.stringify(vi.mocked(writeBestEffortAudit).mock.calls)).not.toContain(
      'provider unavailable'
    );
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('auth.password_change_failed')
    );
    expect(logSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('auth.password_changed')
    );
  });

  it('does not report success or set cookies when session rotation fails', async () => {
    vi.mocked(getAuthStub().api.changePassword).mockRejectedValueOnce(
      APIError.from('INTERNAL_SERVER_ERROR', {
        code: 'FAILED_TO_GET_SESSION',
        message: 'Failed to get session',
      })
    );

    const res = await changePassword(
      { currentPassword: 'old-password-1', newPassword: 'new-password-123' },
      sessionHeaders()
    );

    expect(res.status).toBe(503);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe(
      'PASSWORD_CHANGE_UNAVAILABLE'
    );
    expect(getSetCookies(res)).toEqual([]);
    expect(writeBestEffortAudit).toHaveBeenCalledWith(
      getDbStub(),
      failedPasswordAudit('FAILED_TO_GET_SESSION')
    );
    expect(logSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('auth.password_changed')
    );
  });

  it('rejects a short new password at the validator', async () => {
    const res = await changePassword(
      { currentPassword: 'old-password-1', newPassword: 'short' },
      sessionHeaders()
    );

    expect(res.status).toBe(400);
    const body = (await res.json()) as ValidationErrorBody;
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(body.error.details.map((detail) => detail.path)).toContain('newPassword');
    expect(JSON.stringify(body)).not.toContain('ZodError');
    expect(getAuthStub().api.changePassword).not.toHaveBeenCalled();
  });

  it('rejects unauthenticated attempts (after the limiter consumed quota)', async () => {
    const res = await changePassword({
      currentPassword: 'old-password-1',
      newPassword: 'new-password-123',
    });

    expect(res.status).toBe(401);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('UNAUTHENTICATED');
    expect(getAuthStub().api.changePassword).not.toHaveBeenCalled();
  });

  it('blocks disabled accounts at requireAuth before the handler', async () => {
    vi.mocked(isUserDisabled).mockResolvedValueOnce(true);

    const res = await changePassword(
      { currentPassword: 'old-password-1', newPassword: 'new-password-123' },
      sessionHeaders()
    );

    expect(res.status).toBe(403);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('ACCOUNT_DISABLED');
    expect(getAuthStub().api.changePassword).not.toHaveBeenCalled();
  });

  it('fails closed when the database context is unavailable', async () => {
    vi.mocked(createDbClient).mockReturnValueOnce(undefined as never);

    const res = await changePassword(
      { currentPassword: 'old-password-1', newPassword: 'new-password-123' },
      sessionHeaders()
    );

    expect(res.status).toBe(503);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('AUTH_UNAVAILABLE');
    expect(getAuthStub().api.changePassword).not.toHaveBeenCalled();
  });

  it('does not let anonymous traffic exhaust the authenticated user bucket (F4)', async () => {
    const ip = '203.0.113.12';
    const body = { currentPassword: 'old-password-1', newPassword: 'new-password-123' };
    const user = sessionHeaders({ userId: 'f4-isolated-user' });

    for (let i = 0; i < 10; i += 1) {
      const unauth = await changePassword(body, {}, ip);
      expect(unauth.status).toBe(401); // anonymous IP bucket
    }

    // The authenticated request skips the anonymous IP bucket entirely.
    const afterFlood = await changePassword(body, user, ip);
    expect(afterFlood.status).toBe(200);
    expect(getAuthStub().api.getSession).toHaveBeenCalledTimes(11);

    // Authenticated changes are keyed by user ID, across different IPs.
    for (let i = 0; i < 9; i += 1) {
      const allowed = await changePassword(body, user);
      expect(allowed.status).toBe(200);
    }

    expect(getAuthStub().api.getSession).toHaveBeenCalledTimes(20);

    const capped = await changePassword(body, user);
    expect(capped.status).toBe(429);
    expect(await readJson<ApiErrorBody>(capped)).toEqual({
      error: {
        code: 'AUTH_RATE_LIMITED',
        message: 'Too many requests. Please try again later.',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(getAuthStub().api.getSession).toHaveBeenCalledTimes(21);
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/auth/my-sessions
// ---------------------------------------------------------------------------

describe('GET /api/v1/auth/my-sessions', () => {
  it('lists the caller’s sessions, flags the current one, and never returns tokens', async () => {
    vi.mocked(listSessionsForUser).mockResolvedValueOnce([
      {
        id: SESSION_A,
        token: TEST_SESSION.token,
        createdAt: new Date('2026-01-02T03:04:05.000Z'),
        updatedAt: new Date('2026-01-02T03:04:05.000Z'),
        expiresAt: new Date('2026-01-02T03:04:05.000Z'),
        ipAddress: '198.51.100.7',
        userAgent: 'vitest',
      },
      {
        id: SESSION_B,
        token: 'another-session-token',
        createdAt: new Date('2026-01-02T03:04:05.000Z'),
        updatedAt: new Date('2026-01-02T03:04:05.000Z'),
        expiresAt: new Date('2026-01-02T03:04:05.000Z'),
        ipAddress: null,
        userAgent: null,
      },
    ]);

    const res = await mySessions(sessionHeaders());

    expect(res.status).toBe(200);
    const body = await readJson<{ sessions: Array<Record<string, unknown>> }>(res);
    expect(body.sessions).toEqual([
      {
        id: SESSION_A,
        createdAt: '2026-01-02T03:04:05.000Z',
        updatedAt: '2026-01-02T03:04:05.000Z',
        expiresAt: '2026-01-02T03:04:05.000Z',
        ipAddress: '198.51.100.7',
        userAgent: 'vitest',
        current: true,
      },
      {
        id: SESSION_B,
        createdAt: '2026-01-02T03:04:05.000Z',
        updatedAt: '2026-01-02T03:04:05.000Z',
        expiresAt: '2026-01-02T03:04:05.000Z',
        ipAddress: null,
        userAgent: null,
        current: false,
      },
    ]);
    for (const row of body.sessions) expect(row).not.toHaveProperty('token');
    expect(listSessionsForUser).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
  });

  it('returns an empty list when the account has no live sessions', async () => {
    const res = await mySessions(sessionHeaders());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sessions: [] });
  });

  it('maps a repository failure to the generic 500 envelope', async () => {
    vi.mocked(listSessionsForUser).mockRejectedValueOnce(new Error('neon connection refused'));

    const res = await mySessions(sessionHeaders());

    expect(res.status).toBe(500);
    const body = await readJson<ApiErrorBody>(res);
    expect(body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(JSON.stringify(body)).not.toContain('neon connection refused');
  });

  it('requires authentication', async () => {
    const res = await mySessions();

    expect(res.status).toBe(401);
    expect(listSessionsForUser).not.toHaveBeenCalled();
  });

  it('fails closed when the database context is unavailable', async () => {
    vi.mocked(createDbClient).mockReturnValueOnce(undefined as never);

    const res = await mySessions(sessionHeaders());

    expect(res.status).toBe(503);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('AUTH_UNAVAILABLE');
    expect(listSessionsForUser).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// DELETE /api/v1/auth/my-sessions/:id
// ---------------------------------------------------------------------------

describe('DELETE /api/v1/auth/my-sessions/:id', () => {
  it('revokes a session the caller owns: provider first, then the row delete', async () => {
    vi.mocked(findSessionForUser).mockResolvedValueOnce(sessionRow(SESSION_A, 'target-session-token'));

    const res = await deleteSession(SESSION_A, sessionHeaders());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Session revoked' });
    expect(findSessionForUser).toHaveBeenCalledWith(getDbStub(), SESSION_A, TEST_USER.id);
    expect(getAuthStub().api.revokeSession).toHaveBeenCalledTimes(1);
    expect(getAuthStub().api.revokeSession.mock.calls[0][0]).toEqual({
      body: { token: 'target-session-token' },
      headers: expect.any(Headers),
    });
    expect(deleteSessionById).toHaveBeenCalledWith(getDbStub(), SESSION_A);
    expect(writeBestEffortAudit).toHaveBeenCalledWith(getDbStub(), {
      actorUserId: TEST_USER.id,
      action: 'session.revoked',
      resourceType: 'session',
      resourceId: SESSION_A,
      requestId: expect.stringMatching(UUID_V4),
    });
    expect(JSON.stringify(vi.mocked(writeBestEffortAudit).mock.calls)).not.toContain(
      'target-session-token'
    );
  });

  it('answers foreign and nonexistent ids with the same 404 and never revokes', async () => {
    const foreign = await deleteSession(SESSION_B, sessionHeaders());
    const missing = await deleteSession(SESSION_C, sessionHeaders());

    expect(foreign.status).toBe(404);
    expect(missing.status).toBe(404);
    const foreignBody = await readJson<ApiErrorBody>(foreign);
    const missingBody = await readJson<ApiErrorBody>(missing);
    expect(foreignBody.error.code).toBe('NOT_FOUND');
    expect(foreignBody.error.message).toBe('Session not found');
    expect(missingBody.error.code).toBe('NOT_FOUND');
    expect(foreignBody.error.message).toBe(missingBody.error.message);

    // The handler scopes the lookup by the caller id; cross-user filtering
    // itself lives in repositories/accounts (covered by its unit tests).
    expect(findSessionForUser).toHaveBeenNthCalledWith(1, getDbStub(), SESSION_B, TEST_USER.id);
    expect(findSessionForUser).toHaveBeenNthCalledWith(2, getDbStub(), SESSION_C, TEST_USER.id);
    expect(getAuthStub().api.revokeSession).not.toHaveBeenCalled();
    expect(deleteSessionById).not.toHaveBeenCalled();
    expect(writeBestEffortAudit).not.toHaveBeenCalled();
  });

  it('rejects a malformed session id at the param validator', async () => {
    const res = await deleteSession('not-a-uuid', sessionHeaders());

    expect(res.status).toBe(400);
    const body = (await res.json()) as ValidationErrorBody;
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(body.error.details.map((detail) => detail.path)).toContain('id');
    expect(findSessionForUser).not.toHaveBeenCalled();
  });

  it('requires authentication', async () => {
    const res = await deleteSession(SESSION_A);

    expect(res.status).toBe(401);
    expect(findSessionForUser).not.toHaveBeenCalled();
  });

  it('falls back to the direct row delete when the provider revoke fails', async () => {
    vi.mocked(findSessionForUser).mockResolvedValueOnce(sessionRow(SESSION_A, 'target-session-token'));
    vi.mocked(getAuthStub().api.revokeSession).mockRejectedValueOnce(
      new Error('provider unavailable')
    );

    const res = await deleteSession(SESSION_A, sessionHeaders());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Session revoked' });
    expect(deleteSessionById).toHaveBeenCalledWith(getDbStub(), SESSION_A);
    expect(writeBestEffortAudit).toHaveBeenCalledWith(getDbStub(), {
      actorUserId: TEST_USER.id,
      action: 'session.revoked',
      resourceType: 'session',
      resourceId: SESSION_A,
      requestId: expect.stringMatching(UUID_V4),
    });
  });

  it('maps a row-delete failure to the generic 500', async () => {
    vi.mocked(findSessionForUser).mockResolvedValueOnce(sessionRow(SESSION_A, 'target-session-token'));
    vi.mocked(deleteSessionById).mockRejectedValueOnce(new Error('neon connection refused'));

    const res = await deleteSession(SESSION_A, sessionHeaders());

    expect(res.status).toBe(500);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(writeBestEffortAudit).not.toHaveBeenCalled();
  });

  it('maps a lookup failure to the generic 500', async () => {
    vi.mocked(findSessionForUser).mockRejectedValueOnce(new Error('neon connection refused'));

    const res = await deleteSession(SESSION_A, sessionHeaders());

    expect(res.status).toBe(500);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(writeBestEffortAudit).not.toHaveBeenCalled();
  });

  it('fails closed when the database context is unavailable', async () => {
    vi.mocked(createDbClient).mockReturnValueOnce(undefined as never);

    const res = await deleteSession(SESSION_A, sessionHeaders());

    expect(res.status).toBe(503);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('AUTH_UNAVAILABLE');
    expect(findSessionForUser).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Removed: POST /api/v1/auth/reset-password
// ---------------------------------------------------------------------------

describe('POST /api/v1/auth/reset-password (removed)', () => {
  it('returns 404 and never writes credentials, sessions, or audit events', async () => {
    const res = await app.request(
      '/api/v1/auth/reset-password',
      postJson(
        { userId: TARGET_USER_ID, newPassword: 'brand-new-pass-9' },
        { ...sessionHeaders({ role: 'admin' }), 'CF-Connecting-IP': uniqueIp() }
      )
    );

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('NOT_FOUND');
    expect(getUserById).not.toHaveBeenCalled();
    expect(deleteSessionById).not.toHaveBeenCalled();
    expect(writeBestEffortAudit).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/auth/revoke-session
// ---------------------------------------------------------------------------

describe('POST /api/v1/auth/revoke-session', () => {
  it('revokes another user’s exact DB session by id and audits identifiers only', async () => {
    vi.mocked(deleteSessionForUser).mockResolvedValueOnce(
      adminSessionRow(SESSION_A, TARGET_USER_ID, 'victim-session-token', {
        ipAddress: '198.51.100.7',
        userAgent: 'vitest',
      })
    );

    const res = await revokeSession(
      { userId: TARGET_USER_ID, sessionId: SESSION_A },
      sessionHeaders({ role: 'admin' })
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Session revoked successfully' });
    expect(deleteSessionForUser).toHaveBeenCalledWith(
      getDbStub(),
      SESSION_A,
      TARGET_USER_ID
    );
    expect(getAuthStub().api.revokeSession).not.toHaveBeenCalled();
    expect(writeBestEffortAudit).toHaveBeenCalledWith(getDbStub(), {
      actorUserId: TEST_USER.id,
      action: 'session.revoked',
      resourceType: 'session',
      resourceId: SESSION_A,
      requestId: expect.stringMatching(UUID_V4),
      metadata: { targetUserId: TARGET_USER_ID },
    });
    expect(JSON.stringify(vi.mocked(writeBestEffortAudit).mock.calls)).not.toContain(
      'victim-session-token'
    );
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('auth.session_revoked')
    );
  });

  it('denies non-admins before touching the database and audits the denial', async () => {
    const actorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const res = await revokeSession(
      { userId: TARGET_USER_ID, sessionId: SESSION_A },
      sessionHeaders({ role: 'faculty', userId: actorId })
    );

    expect(res.status).toBe(403);
    expect((await readJson<ApiErrorBody>(res)).error).toEqual({
      code: 'FORBIDDEN',
      message: 'Insufficient permissions',
      requestId: expect.stringMatching(UUID_V4),
    });
    expect(deleteSessionForUser).not.toHaveBeenCalled();
    expect(writeBestEffortAudit).toHaveBeenCalledWith(getDbStub(), {
      actorUserId: actorId,
      action: 'auth.access_denied',
      resourceType: 'user',
      resourceId: actorId,
      requestId: expect.stringMatching(UUID_V4),
      role: 'faculty',
      outcome: 'denied',
      metadata: { reason: 'insufficient_permissions' },
    });
    expect(JSON.stringify(vi.mocked(writeBestEffortAudit).mock.calls)).not.toContain(
      TARGET_USER_ID
    );
    expect(getAuthStub().api.getSession).toHaveBeenCalledTimes(1);
  });

  it('requires authentication without writing an audit event for anonymous requests', async () => {
    const res = await revokeSession({ userId: TARGET_USER_ID, sessionId: SESSION_A });

    expect(res.status).toBe(401);
    expect(deleteSessionForUser).not.toHaveBeenCalled();
    expect(writeBestEffortAudit).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('"event":"auth.request_denied"')
    );
    expect(getAuthStub().api.getSession).toHaveBeenCalledTimes(1);
  });

  it('rejects raw-token requests and never treats a token as a session id', async () => {
    const res = await revokeSession(
      { token: 'victim-session-token' },
      sessionHeaders({ role: 'admin' })
    );

    expect(res.status).toBe(400);
    const body = (await res.json()) as ValidationErrorBody;
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(body)).not.toContain('victim-session-token');
    expect(deleteSessionForUser).not.toHaveBeenCalled();
  });

  it('rejects malformed user and session identifiers', async () => {
    const badUser = await revokeSession(
      { userId: 'not-a-uuid', sessionId: SESSION_A },
      sessionHeaders({ role: 'admin' })
    );
    const badSession = await revokeSession(
      { userId: TARGET_USER_ID, sessionId: 'not-a-uuid' },
      sessionHeaders({ role: 'admin' })
    );

    expect(badUser.status).toBe(400);
    expect(badSession.status).toBe(400);
    expect(deleteSessionForUser).not.toHaveBeenCalled();
  });

  it('returns 404 for unknown, foreign, or already-revoked sessions without success or audit', async () => {
    vi.mocked(deleteSessionForUser).mockResolvedValue(null);

    const res = await revokeSession(
      { userId: TARGET_USER_ID, sessionId: SESSION_B },
      sessionHeaders({ role: 'admin' })
    );

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error).toEqual({
      code: 'NOT_FOUND',
      message: 'Session not found',
      requestId: expect.stringMatching(UUID_V4),
    });
    expect(deleteSessionForUser).toHaveBeenCalledWith(
      getDbStub(),
      SESSION_B,
      TARGET_USER_ID
    );
    expect(writeBestEffortAudit).not.toHaveBeenCalled();
  });

  it('does not revive a false-success path when only one identifier is wrong', async () => {
    vi.mocked(deleteSessionForUser).mockResolvedValue(null);

    const res = await revokeSession(
      { userId: TARGET_USER_ID, sessionId: SESSION_A },
      sessionHeaders({ role: 'admin' })
    );

    expect(res.status).toBe(404);
    expect(deleteSessionForUser).toHaveBeenCalledWith(
      getDbStub(),
      SESSION_A,
      TARGET_USER_ID
    );
    expect(writeBestEffortAudit).not.toHaveBeenCalled();
  });

  it('reports repeated revocation consistently: first success, then 404', async () => {
    vi.mocked(deleteSessionForUser)
      .mockResolvedValueOnce(adminSessionRow(SESSION_A, TARGET_USER_ID, 'victim-session-token'))
      .mockResolvedValueOnce(null);

    const first = await revokeSession(
      { userId: TARGET_USER_ID, sessionId: SESSION_A },
      sessionHeaders({ role: 'admin' })
    );
    const second = await revokeSession(
      { userId: TARGET_USER_ID, sessionId: SESSION_A },
      sessionHeaders({ role: 'admin' })
    );

    expect(first.status).toBe(200);
    expect(second.status).toBe(404);
    expect(writeBestEffortAudit).toHaveBeenCalledTimes(1);
  });

  it('allows an admin to revoke their own current session, which then stops authenticating', async () => {
    vi.mocked(deleteSessionForUser).mockResolvedValueOnce(
      adminSessionRow(TEST_SESSION.id, TEST_USER.id, TEST_SESSION.token)
    );

    const res = await revokeSession(
      { userId: TEST_USER.id, sessionId: TEST_SESSION.id },
      sessionHeaders({ role: 'admin' })
    );

    expect(res.status).toBe(200);
    expect(deleteSessionForUser).toHaveBeenCalledWith(
      getDbStub(),
      TEST_SESSION.id,
      TEST_USER.id
    );

    // The DB row is authoritative; a stale cookie no longer authenticates.
    vi.mocked(getAuthStub().api.getSession).mockResolvedValue(null);
    expect((await me(sessionHeaders({ role: 'admin' }))).status).toBe(401);
  });

  it('maps a database failure to the generic 500', async () => {
    vi.mocked(deleteSessionForUser).mockRejectedValueOnce(
      new Error('neon connection refused')
    );

    const res = await revokeSession(
      { userId: TARGET_USER_ID, sessionId: SESSION_A },
      sessionHeaders({ role: 'admin' })
    );

    expect(res.status).toBe(500);
    const body = await readJson<ApiErrorBody>(res);
    expect(body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(JSON.stringify(body)).not.toContain('neon connection refused');
    expect(writeBestEffortAudit).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/auth/sessions
// ---------------------------------------------------------------------------

describe('GET /api/v1/auth/sessions', () => {
  const publicRow = (id: string, userAgent: string | null = null) => ({
    id,
    userId: TARGET_USER_ID,
    createdAt: '2026-01-02T03:04:05.000Z',
    updatedAt: '2026-01-02T03:04:05.000Z',
    expiresAt: '2026-01-02T03:04:05.000Z',
    ipAddress: null,
    userAgent,
  });

  it('lists only the requested user’s DB sessions without exposing tokens', async () => {
    vi.mocked(getUserById).mockResolvedValueOnce({ id: TARGET_USER_ID } as never);
    vi.mocked(listSessionsForUserPage).mockResolvedValueOnce({
      rows: [
        adminSessionRow(SESSION_A, TARGET_USER_ID, 'listed-session-token'),
        adminSessionRow(SESSION_B, TARGET_USER_ID, 'another-listed-token', {
          userAgent: 'vitest',
        }),
      ],
      total: 2,
    });

    const res = await listSessions(TARGET_USER_ID, sessionHeaders({ role: 'admin' }));

    expect(res.status).toBe(200);
    const body = await readJson<{
      sessions: Array<Record<string, unknown>>;
      page: number;
      pageSize: number;
      total: number;
    }>(res);
    expect(body).toEqual({
      sessions: [publicRow(SESSION_A), publicRow(SESSION_B, 'vitest')],
      page: 1,
      pageSize: 20,
      total: 2,
    });
    for (const session of body.sessions) expect(session).not.toHaveProperty('token');
    expect(JSON.stringify(body)).not.toContain('listed-session-token');
    expect(JSON.stringify(body)).not.toContain('another-listed-token');
    expect(getUserById).toHaveBeenCalledWith(getDbStub(), TARGET_USER_ID);
    expect(listSessionsForUserPage).toHaveBeenCalledWith(
      getDbStub(),
      TARGET_USER_ID,
      { limit: 20, offset: 0 }
    );
  });

  it('supports bounded pagination for a target user', async () => {
    vi.mocked(getUserById).mockResolvedValueOnce({ id: TARGET_USER_ID } as never);
    vi.mocked(listSessionsForUserPage).mockResolvedValueOnce({
      rows: [adminSessionRow(SESSION_C, TARGET_USER_ID, 'page-two-token')],
      total: 21,
    });

    const res = await listSessions(TARGET_USER_ID, sessionHeaders({ role: 'admin' }), {
      page: '2',
      pageSize: '10',
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      sessions: [publicRow(SESSION_C)],
      page: 2,
      pageSize: 10,
      total: 21,
    });
    expect(listSessionsForUserPage).toHaveBeenCalledWith(
      getDbStub(),
      TARGET_USER_ID,
      { limit: 10, offset: 10 }
    );
  });

  it('returns an empty list for an existing user with no active sessions', async () => {
    vi.mocked(getUserById).mockResolvedValueOnce({ id: TARGET_USER_ID } as never);

    const res = await listSessions(TARGET_USER_ID, sessionHeaders({ role: 'admin' }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      sessions: [],
      page: 1,
      pageSize: 20,
      total: 0,
    });
  });

  it('returns 404 for a missing target user without querying sessions', async () => {
    vi.mocked(getUserById).mockResolvedValueOnce(null as never);

    const res = await listSessions(TARGET_USER_ID, sessionHeaders({ role: 'admin' }));

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error).toEqual({
      code: 'NOT_FOUND',
      message: 'User not found',
      requestId: expect.stringMatching(UUID_V4),
    });
    expect(listSessionsForUserPage).not.toHaveBeenCalled();
  });

  it('denies non-admins before user or session lookup and audits the denial', async () => {
    const res = await listSessions(TARGET_USER_ID, sessionHeaders());

    expect(res.status).toBe(403);
    expect(getUserById).not.toHaveBeenCalled();
    expect(listSessionsForUserPage).not.toHaveBeenCalled();
    expect(writeBestEffortAudit).toHaveBeenCalledWith(getDbStub(), {
      actorUserId: TEST_USER.id,
      action: 'auth.access_denied',
      resourceType: 'user',
      resourceId: TEST_USER.id,
      requestId: expect.stringMatching(UUID_V4),
      role: 'student',
      outcome: 'denied',
      metadata: { reason: 'insufficient_permissions' },
    });
  });

  it('requires authentication without writing an audit event', async () => {
    const res = await listSessions(TARGET_USER_ID);

    expect(res.status).toBe(401);
    expect(getUserById).not.toHaveBeenCalled();
    expect(listSessionsForUserPage).not.toHaveBeenCalled();
    expect(writeBestEffortAudit).not.toHaveBeenCalled();
  });

  it('requires a valid target userId and caps pageSize', async () => {
    const missing = await app.request('/api/v1/auth/sessions', {
      headers: sessionHeaders({ role: 'admin' }),
    });
    const invalid = await listSessions('not-a-uuid', sessionHeaders({ role: 'admin' }));
    const oversized = await listSessions(TARGET_USER_ID, sessionHeaders({ role: 'admin' }), {
      pageSize: '101',
    });

    expect(missing.status).toBe(400);
    expect(invalid.status).toBe(400);
    expect(oversized.status).toBe(400);
    expect(getUserById).not.toHaveBeenCalled();
    expect(listSessionsForUserPage).not.toHaveBeenCalled();
  });

  it('maps a database failure to the generic 500', async () => {
    vi.mocked(getUserById).mockResolvedValueOnce({ id: TARGET_USER_ID } as never);
    vi.mocked(listSessionsForUserPage).mockRejectedValueOnce(
      new Error('neon connection refused')
    );

    const res = await listSessions(TARGET_USER_ID, sessionHeaders({ role: 'admin' }));

    expect(res.status).toBe(500);
    const body = await readJson<ApiErrorBody>(res);
    expect(body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(JSON.stringify(body)).not.toContain('neon connection refused');
  });

  it('fails closed when the database context is unavailable', async () => {
    vi.mocked(createDbClient).mockReturnValueOnce(undefined as never);

    const res = await listSessions(TARGET_USER_ID, sessionHeaders({ role: 'admin' }));

    expect(res.status).toBe(503);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('AUTH_UNAVAILABLE');
    expect(getUserById).not.toHaveBeenCalled();
    expect(listSessionsForUserPage).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Disabled-account enforcement through requireAuth (active case is the /me
// success test above).
// ---------------------------------------------------------------------------

describe('disabled-account enforcement (requireAuth)', () => {
  it('blocks a disabled account even with a valid session', async () => {
    vi.mocked(isUserDisabled).mockResolvedValueOnce(true);

    const res = await me(sessionHeaders());

    expect(res.status).toBe(403);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'ACCOUNT_DISABLED',
        message: 'This account has been disabled. Contact an administrator.',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
  });

  it('fails closed when the disabled lookup throws (F3)', async () => {
    vi.mocked(isUserDisabled).mockRejectedValueOnce(new Error('neon connection refused'));

    const res = await me(sessionHeaders());

    expect(res.status).toBe(503);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'AUTH_UNAVAILABLE',
        message: 'Authentication temporarily unavailable',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
  });

  it('fails closed when the database context is unavailable', async () => {
    vi.mocked(createDbClient).mockReturnValueOnce(undefined as never);

    const res = await me(sessionHeaders());

    expect(res.status).toBe(503);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('AUTH_UNAVAILABLE');
    expect(isUserDisabled).not.toHaveBeenCalled();
  });

  it('re-evaluates the flag on every request (active → disabled → active)', async () => {
    expect((await me(sessionHeaders())).status).toBe(200);

    vi.mocked(isUserDisabled).mockResolvedValue(true);
    expect((await me(sessionHeaders())).status).toBe(403);

    vi.mocked(isUserDisabled).mockResolvedValue(false);
    expect((await me(sessionHeaders())).status).toBe(200);
  });
});

describe('session revocation and current authorization', () => {
  it('rejects a session immediately once the provider no longer recognizes it', async () => {
    expect((await me(sessionHeaders())).status).toBe(200);

    vi.mocked(getAuthStub().api.getSession).mockResolvedValue(null);

    const res = await me(sessionHeaders());

    expect(res.status).toBe(401);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('UNAUTHENTICATED');
  });

  it('returns the current provider role on every request', async () => {
    const before = await me(sessionHeaders({ role: 'student' }));
    expect((await readJson<{ user: { role: string } }>(before)).user.role).toBe('student');

    const after = await me(sessionHeaders({ role: 'admin' }));
    expect((await readJson<{ user: { role: string } }>(after)).user.role).toBe('admin');
  });

  it('denies an admin-only route immediately after demotion', async () => {
    vi.mocked(getUserById).mockResolvedValueOnce({ id: TARGET_USER_ID } as never);
    expect(
      (await listSessions(TARGET_USER_ID, sessionHeaders({ role: 'admin' }))).status
    ).toBe(200);

    const demoted = await listSessions(TARGET_USER_ID, sessionHeaders({ role: 'student' }));

    expect(demoted.status).toBe(403);
    expect((await readJson<ApiErrorBody>(demoted)).error.code).toBe('FORBIDDEN');
    expect(getUserById).toHaveBeenCalledTimes(1);
    expect(listSessionsForUserPage).toHaveBeenCalledTimes(1);
    expect(getAuthStub().api.getSession).toHaveBeenCalledTimes(2);
  });
});
