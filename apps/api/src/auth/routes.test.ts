// Batch 5C — HTTP-level tests for all 10 custom auth/session endpoints under
// /api/v1/auth (src/auth/routes.ts). The real registered application
// (src/index.ts) is driven via app.request(); global middleware, CSRF/CORS,
// route-level limiters, zod validators and the handlers all run for real.
//
// Stubbed boundaries: Better Auth (createAuth) and the Neon client
// (createDbClient). Collaborator modules the handlers reach for
// (repositories/people, repositories/accounts, lib/audit, services/people) are
// automocked so sensitive arguments — password hashes, session-scoping ids,
// audit records, derived registration numbers — can be asserted exactly.
// hashPassword stays real: admin reset must produce a real hash, never the
// plaintext.
//
// Not duplicated from Batch 5B (index.security/validation tests): CSRF/CORS
// envelopes, the raw zod-v4 validation body (VALIDATION_FAILED rewriter is
// dead), malformed JSON → sanitized 400 validation envelope on login, and
// CSRF-rejected requests not consuming rate-limit quota.
//
// PRODUCTION FINDINGS pinned here (deliberately not fixed):
//   F1. login and register JSON bodies echo the raw provider session token
//       (routes.ts:136,220) while also forwarding the session cookie.
//   F2. /me returns the session object including its token (routes.ts:261-264).
//   F3. The disabled-account lookup fails open when the repository throws, on
//       both login (routes.ts:97-99) and requireAuth (middleware.ts:64-67).
//   F4. passwordLimiter runs before requireAuth on /change-password
//       (routes.ts:268-271): unauthenticated traffic can exhaust the shared
//       per-IP bucket and lock the legitimate user out (429).
//   F5. /change-password maps every provider failure to 400
//       PASSWORD_CHANGE_FAILED "Current password is incorrect" (routes.ts:298-310).
//   F6. Logout has no try/catch: a provider signOut failure surfaces as the
//       generic 500 envelope (routes.ts:240-254).
//   F7. The app resolves the session from the provider on every request and
//       holds no session cache of its own; Better Auth's 7-day cookieCache
//       (config.ts:31-35) is provider-internal and not reproducible through
//       this boundary (documented, not claimed).

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../index';
import {
  deleteSessionById,
  deleteSessionsForUser,
  findSessionForUser,
  isUserDisabled,
  listSessionsForUser,
  upsertCredentialPassword,
  type SessionRow,
} from '../repositories/accounts';
import { getUserByEmail, getUserById } from '../repositories/people';
import { writeAudit } from '../lib/audit';
import { createStudent } from '../services/people';
import { createDbClient } from '../db/client';
import {
  ALLOWED_ORIGIN,
  ApiErrorBody,
  PROVIDER_CLEAR_COOKIE,
  PROVIDER_LISTED_SESSIONS,
  PROVIDER_LOGIN_COOKIE,
  PROVIDER_LOGIN_TOKEN,
  PROVIDER_LOGIN_USER_ID,
  PROVIDER_SIGNUP_COOKIE,
  PROVIDER_SIGNUP_TOKEN,
  PROVIDER_SIGNUP_USER_ID,
  TEST_SESSION,
  TEST_USER,
  UUID_V4,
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
vi.mock('../lib/audit');
vi.mock('../services/people');

installTestEnv();

// Hono's logger captures console.log at import time, so spies must be
// installed with vi.hoisted before `import app` evaluates. Silence output;
// assert observability explicitly where relevant.
const logSpy = vi.hoisted(() => vi.spyOn(console, 'log').mockImplementation(() => {}));
const warnSpy = vi.hoisted(() => vi.spyOn(console, 'warn').mockImplementation(() => {}));
const errorSpy = vi.hoisted(() => vi.spyOn(console, 'error').mockImplementation(() => {}));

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
  vi.mocked(findSessionForUser).mockReset();
  vi.mocked(deleteSessionById).mockReset();
  vi.mocked(deleteSessionsForUser).mockReset();
  vi.mocked(upsertCredentialPassword).mockReset();
  vi.mocked(writeAudit).mockReset();
  vi.mocked(createStudent).mockReset();
});

// ---------------------------------------------------------------------------
// Fixtures and request helpers
// ---------------------------------------------------------------------------

const SESSION_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SESSION_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const TARGET_USER_ID = '99999999-9999-4999-8999-999999999999';

type RawZodBody = { success: false; error: { name: string; message: string } };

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

function resetPassword(
  body: unknown,
  headers: Record<string, string> = {},
  ip: string = uniqueIp()
) {
  return app.request(
    '/api/v1/auth/reset-password',
    postJson(body, { ...headers, 'CF-Connecting-IP': ip })
  );
}

function revokeSession(body: unknown, headers: Record<string, string> = {}) {
  return app.request('/api/v1/auth/revoke-session', postJson(body, headers));
}

function listSessions(headers: Record<string, string> = {}) {
  return app.request('/api/v1/auth/sessions', { headers });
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
  it('authenticates, forwards the cookie, audits, and echoes the raw token (F1)', async () => {
    const res = await login({ email: 'student@api.test', password: 'password123' });

    expect(res.status).toBe(200);
    const body = await readJson<{
      user: { id: string; email: string; role: string };
      token: string;
    }>(res);
    expect(body.user).toEqual(
      expect.objectContaining({
        id: PROVIDER_LOGIN_USER_ID,
        email: 'student@api.test',
        role: 'student',
      })
    );
    expect(body.token).toBe(PROVIDER_LOGIN_TOKEN); // F1: raw provider session token in the body
    expect(getSetCookies(res)).toEqual([PROVIDER_LOGIN_COOKIE]);

    expect(getUserByEmail).toHaveBeenCalledWith(getDbStub(), 'student@api.test');

    const auth = getAuthStub();
    expect(auth.api.signInEmail).toHaveBeenCalledTimes(1);
    const arg = auth.api.signInEmail.mock.calls[0][0];
    expect(arg.body).toEqual({ email: 'student@api.test', password: 'password123' });
    expect(arg.returnHeaders).toBe(true);
    expect(arg.headers).toBeInstanceOf(Headers);

    expect(writeAudit).toHaveBeenCalledWith(getDbStub(), {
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

    expect(writeAudit).toHaveBeenNthCalledWith(1, getDbStub(), {
      actorUserId: null,
      action: 'auth.failure',
      resourceType: 'user',
      requestId: expect.stringMatching(UUID_V4),
      metadata: { email: 'nobody@api.test' },
    });
    expect(writeAudit).toHaveBeenNthCalledWith(2, getDbStub(), {
      actorUserId: null,
      action: 'auth.failure',
      resourceType: 'user',
      requestId: expect.stringMatching(UUID_V4),
      metadata: { email: 'student@api.test' },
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
    expect(writeAudit).toHaveBeenCalledWith(getDbStub(), {
      actorUserId: null,
      action: 'auth.failure',
      resourceType: 'user',
      requestId: expect.stringMatching(UUID_V4),
      metadata: { email: 'student@api.test' },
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
    expect(writeAudit).toHaveBeenCalledWith(getDbStub(), {
      actorUserId: disabledId,
      action: 'auth.failure',
      resourceType: 'user',
      resourceId: disabledId,
      requestId: expect.stringMatching(UUID_V4),
      metadata: { reason: 'account_disabled', email: 'disabled@api.test' },
    });
  });

  it('fails open when the disabled-account lookup throws (F3)', async () => {
    vi.mocked(getUserByEmail).mockRejectedValueOnce(new Error('neon connection refused'));

    const res = await login({ email: 'student@api.test', password: 'password123' });

    expect(res.status).toBe(200); // F3: lookup failure does not block login
    expect(getAuthStub().api.signInEmail).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('login.disabled_check_failed')
    );
  });

  it('completes login even when the audit write fails', async () => {
    vi.mocked(writeAudit).mockRejectedValueOnce(new Error('audit store down'));

    const res = await login({ email: 'student@api.test', password: 'password123' });

    expect(res.status).toBe(200);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('audit.write_failed'));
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

  it('authenticates without a database context (disabled check and audit skipped)', async () => {
    vi.mocked(createDbClient).mockReturnValueOnce(undefined as never);

    const res = await login({ email: 'student@api.test', password: 'password123' });

    expect(res.status).toBe(200);
    expect(getUserByEmail).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled(); // audit() returns early without db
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
// POST /api/v1/auth/register
// ---------------------------------------------------------------------------

describe('POST /api/v1/auth/register', () => {
  it('creates the account, forwards only name/email/password, and derives the student profile', async () => {
    const res = await register({
      name: 'Jane Doe',
      email: 'jane@example.com',
      password: 'password123',
    });

    expect(res.status).toBe(201);
    const body = await readJson<{
      user: { id: string; email: string; name: string; role: string };
      token: string;
    }>(res);
    expect(body.user).toEqual(
      expect.objectContaining({
        id: PROVIDER_SIGNUP_USER_ID,
        email: 'jane@example.com',
        name: 'Jane Doe',
        role: 'student',
      })
    );
    expect(body.token).toBe(PROVIDER_SIGNUP_TOKEN); // F1: raw provider token in the body
    expect(getSetCookies(res)).toEqual([PROVIDER_SIGNUP_COOKIE]);

    const auth = getAuthStub();
    expect(auth.api.signUpEmail).toHaveBeenCalledTimes(1);
    const arg = auth.api.signUpEmail.mock.calls[0][0];
    expect(arg.body).toEqual({
      name: 'Jane Doe',
      email: 'jane@example.com',
      password: 'password123',
    });
    expect(Object.keys(arg.body)).toEqual(['name', 'email', 'password']); // no role ever forwarded
    expect(arg.returnHeaders).toBe(true);
    expect(arg.headers).toBeInstanceOf(Headers);

    expect(createStudent).toHaveBeenCalledTimes(1);
    expect(createStudent).toHaveBeenCalledWith(
      {
        db: getDbStub(),
        actorUserId: PROVIDER_SIGNUP_USER_ID,
        requestId: expect.stringMatching(UUID_V4),
      },
      {
        userId: PROVIDER_SIGNUP_USER_ID,
        registrationNumber: 'STU-JANE',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'jane@example.com',
        currentSemester: 1,
      }
    );
  });

  it('derives display names and a sanitized registration number', async () => {
    const res = await register({
      name: 'Plato',
      email: 'weird.user+tag@example.com',
      password: 'password123',
    });

    expect(res.status).toBe(201);
    expect(createStudent).toHaveBeenCalledWith(
      expect.objectContaining({ db: getDbStub(), actorUserId: PROVIDER_SIGNUP_USER_ID }),
      expect.objectContaining({
        registrationNumber: 'STU-WEIRDUSERTAG',
        firstName: 'Plato',
        lastName: 'User',
      })
    );
  });

  it('rejects client-supplied privileged roles before the provider is called', async () => {
    const res = await register({
      name: 'X',
      email: 'x@example.com',
      password: 'password123',
      role: 'admin',
    });

    expect(res.status).toBe(400);
    expect(getAuthStub().api.signUpEmail).not.toHaveBeenCalled();
    expect(createStudent).not.toHaveBeenCalled();
  });

  it('rejects invalid input (bad email, short password) with the raw zod body', async () => {
    const res = await register({ name: 'X', email: 'not-an-email', password: 'short' });

    expect(res.status).toBe(400);
    const body = (await res.json()) as RawZodBody;
    expect(body.success).toBe(false);
    expect(body.error.name).toBe('ZodError');
    expect(JSON.stringify(body)).toContain('email');
    expect(getAuthStub().api.signUpEmail).not.toHaveBeenCalled();
  });

  it('maps a provider registration failure to a generic 409 without leaking details', async () => {
    vi.mocked(getAuthStub().api.signUpEmail).mockRejectedValueOnce(
      new Error('user_already_exists')
    );

    const res = await register({
      name: 'Jane Doe',
      email: 'taken@example.com',
      password: 'password123',
    });

    expect(res.status).toBe(409);
    const body = await readJson<ApiErrorBody>(res);
    expect(body).toEqual({
      error: {
        code: 'REGISTRATION_FAILED',
        message: 'Email already registered or registration failed',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    const raw = JSON.stringify(body);
    expect(raw).not.toContain('taken@example.com');
    expect(raw).not.toContain('user_already_exists');
    expect(createStudent).not.toHaveBeenCalled();
  });

  it('still returns 201 when best-effort student-profile creation fails', async () => {
    vi.mocked(createStudent).mockRejectedValueOnce(
      new Error('User already has a student profile')
    );

    const res = await register({
      name: 'Jane Doe',
      email: 'jane2@example.com',
      password: 'password123',
    });

    expect(res.status).toBe(201);
    expect(getAuthStub().api.signUpEmail).toHaveBeenCalledTimes(1);
    expect(createStudent).toHaveBeenCalledTimes(1);
  });

  it('skips profile creation when the database context is unavailable', async () => {
    vi.mocked(createDbClient).mockReturnValueOnce(undefined as never);

    const res = await register({
      name: 'Jane Doe',
      email: 'jane3@example.com',
      password: 'password123',
    });

    expect(res.status).toBe(201);
    expect(getAuthStub().api.signUpEmail).toHaveBeenCalledTimes(1);
    expect(createStudent).not.toHaveBeenCalled();
  });

  it('falls back to Student/User for a whitespace-only display name', async () => {
    const res = await register({
      name: '   ',
      email: 'blank@example.com',
      password: 'password123',
    });

    expect(res.status).toBe(201);
    expect(createStudent).toHaveBeenCalledWith(
      expect.objectContaining({ db: getDbStub(), actorUserId: PROVIDER_SIGNUP_USER_ID }),
      expect.objectContaining({
        registrationNumber: 'STU-BLANK',
        firstName: 'Student',
        lastName: 'User',
      })
    );
  });

  it('caps at 20/15min across validator rejections and malformed bodies', async () => {
    const ip = '203.0.113.11';
    for (let i = 0; i < 19; i += 1) {
      const rejected = await register({}, { 'CF-Connecting-IP': ip });
      expect(rejected.status).toBe(400);
    }
    const parseFailure = await malformed('/api/v1/auth/register', ip);
    expect(parseFailure.status).toBe(400); // consumed the 20th slot

    const capped = await register({}, { 'CF-Connecting-IP': ip });
    expect(capped.status).toBe(429);
    expect((await readJson<ApiErrorBody>(capped)).error.code).toBe('AUTH_RATE_LIMITED');
    expect(getAuthStub().api.signUpEmail).not.toHaveBeenCalled();

    // Buckets are per endpoint name: the login bucket on this IP is untouched.
    const loginOnSameIp = await login({}, { 'CF-Connecting-IP': ip });
    expect(loginOnSameIp.status).toBe(400);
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
  });

  it('surfaces a provider signOut failure as the generic 500 (F6)', async () => {
    vi.mocked(getAuthStub().api.signOut).mockRejectedValueOnce(
      new Error('provider unavailable')
    );

    const res = await logout(sessionHeaders());

    expect(res.status).toBe(500);
    const body = await readJson<ApiErrorBody>(res);
    expect(body).toEqual({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(JSON.stringify(body)).not.toContain('provider unavailable');
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('app.unhandled_error'));
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/auth/me
// ---------------------------------------------------------------------------

describe('GET /api/v1/auth/me', () => {
  it('returns the authenticated user and session context (including the session token, F2)', async () => {
    const res = await me(sessionHeaders({ role: 'faculty' }));

    expect(res.status).toBe(200);
    const body = await readJson<{
      user: { id: string; role: string };
      session: { token: string };
    }>(res);
    expect(body.user.id).toBe(TEST_USER.id);
    expect(body.user.role).toBe('faculty');
    expect(body.session.token).toBe(TEST_SESSION.token); // F2 pinned
    expect(isUserDisabled).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/auth/change-password
// ---------------------------------------------------------------------------

describe('POST /api/v1/auth/change-password', () => {
  it('delegates to the provider, audits the actor, and never revokes sessions itself', async () => {
    const res = await changePassword(
      { currentPassword: 'old-password-1', newPassword: 'new-password-123' },
      sessionHeaders()
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Password changed successfully' });

    const auth = getAuthStub();
    expect(auth.api.changePassword).toHaveBeenCalledTimes(1);
    expect(auth.api.changePassword.mock.calls[0][0]).toEqual({
      body: { currentPassword: 'old-password-1', newPassword: 'new-password-123' },
      headers: expect.any(Headers),
    });

    expect(writeAudit).toHaveBeenCalledWith(getDbStub(), {
      actorUserId: TEST_USER.id,
      action: 'user.password_changed',
      resourceType: 'user',
      resourceId: TEST_USER.id,
      requestId: expect.stringMatching(UUID_V4),
    });
    expect(listSessionsForUser).not.toHaveBeenCalled();
    expect(deleteSessionById).not.toHaveBeenCalled();
    expect(deleteSessionsForUser).not.toHaveBeenCalled();
  });

  it('maps any provider failure to a fixed 400 message (F5) without leaking the cause', async () => {
    vi.mocked(getAuthStub().api.changePassword).mockRejectedValueOnce(
      new Error('provider unavailable')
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
        message: 'Current password is incorrect', // F5: mislabels non-credential failures
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(JSON.stringify(body)).not.toContain('provider unavailable');
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects a short new password at the validator', async () => {
    const res = await changePassword(
      { currentPassword: 'old-password-1', newPassword: 'short' },
      sessionHeaders()
    );

    expect(res.status).toBe(400);
    const body = (await res.json()) as RawZodBody;
    expect(body.success).toBe(false);
    expect(JSON.stringify(body)).toContain('newPassword');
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

  it('shares the limiter between callers: unauthenticated traffic locks out the user (F4)', async () => {
    const ip = '203.0.113.12';
    const body = { currentPassword: 'old-password-1', newPassword: 'new-password-123' };

    for (let i = 0; i < 10; i += 1) {
      const unauth = await changePassword(body, {}, ip);
      expect(unauth.status).toBe(401); // limiter consumed before requireAuth
    }

    const capped = await changePassword(body, sessionHeaders(), ip);
    expect(capped.status).toBe(429);
    expect(await readJson<ApiErrorBody>(capped)).toEqual({
      error: {
        code: 'AUTH_RATE_LIMITED',
        message: 'Too many requests. Please try again later.',
        requestId: expect.stringMatching(UUID_V4),
      },
    });

    // A fresh bucket lets the real user through: the lockout is per IP.
    const fresh = await changePassword(body, sessionHeaders());
    expect(fresh.status).toBe(200);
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

  it('returns an empty list when the database context is unavailable', async () => {
    vi.mocked(createDbClient).mockReturnValueOnce(undefined as never);

    const res = await mySessions(sessionHeaders());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sessions: [] });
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
  });

  it('rejects a malformed session id at the param validator', async () => {
    const res = await deleteSession('not-a-uuid', sessionHeaders());

    expect(res.status).toBe(400);
    const body = (await res.json()) as RawZodBody;
    expect(body.success).toBe(false);
    expect(JSON.stringify(body)).toContain('id');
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
  });

  it('maps a row-delete failure to the generic 500', async () => {
    vi.mocked(findSessionForUser).mockResolvedValueOnce(sessionRow(SESSION_A, 'target-session-token'));
    vi.mocked(deleteSessionById).mockRejectedValueOnce(new Error('neon connection refused'));

    const res = await deleteSession(SESSION_A, sessionHeaders());

    expect(res.status).toBe(500);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('INTERNAL_SERVER_ERROR');
  });

  it('maps a lookup failure to the generic 500', async () => {
    vi.mocked(findSessionForUser).mockRejectedValueOnce(new Error('neon connection refused'));

    const res = await deleteSession(SESSION_A, sessionHeaders());

    expect(res.status).toBe(500);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('INTERNAL_SERVER_ERROR');
  });

  it('answers 404 when the database context is unavailable', async () => {
    vi.mocked(createDbClient).mockReturnValueOnce(undefined as never);

    const res = await deleteSession(SESSION_A, sessionHeaders());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Session not found');
    expect(findSessionForUser).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/auth/reset-password
// ---------------------------------------------------------------------------

describe('POST /api/v1/auth/reset-password', () => {
  it('admin reset: hashes, persists the hash, revokes sessions, and audits in order', async () => {
    vi.mocked(getUserById).mockResolvedValueOnce({
      id: TARGET_USER_ID,
      email: 'target@campus.test',
    } as never);

    const res = await resetPassword(
      { userId: TARGET_USER_ID, newPassword: 'brand-new-pass-9' },
      sessionHeaders({ role: 'admin' })
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      message: 'Password reset successfully; all sessions revoked',
    });
    expect(getUserById).toHaveBeenCalledWith(getDbStub(), TARGET_USER_ID);

    expect(upsertCredentialPassword).toHaveBeenCalledTimes(1);
    const [dbArg, idArg, hashArg] = vi.mocked(upsertCredentialPassword).mock.calls[0];
    expect(dbArg).toBe(getDbStub());
    expect(idArg).toBe(TARGET_USER_ID);
    expect(typeof hashArg).toBe('string');
    expect(hashArg).not.toBe('brand-new-pass-9'); // real hashPassword ran
    expect(hashArg).not.toContain('brand-new-pass-9');

    expect(deleteSessionsForUser).toHaveBeenCalledWith(getDbStub(), TARGET_USER_ID);
    expect(writeAudit).toHaveBeenCalledWith(getDbStub(), {
      actorUserId: TEST_USER.id,
      action: 'user.password_reset',
      resourceType: 'user',
      resourceId: TARGET_USER_ID,
      requestId: expect.stringMatching(UUID_V4),
      metadata: { targetEmail: 'target@campus.test' },
    });

    const order = (fn: { mock: { invocationCallOrder: number[] } }) =>
      fn.mock.invocationCallOrder[0];
    expect(order(vi.mocked(upsertCredentialPassword))).toBeLessThan(
      order(vi.mocked(deleteSessionsForUser))
    );
    expect(order(vi.mocked(deleteSessionsForUser))).toBeLessThan(
      order(vi.mocked(writeAudit))
    );
  });

  it('returns 404 for a missing target without touching credentials', async () => {
    const res = await resetPassword(
      { userId: TARGET_USER_ID, newPassword: 'brand-new-pass-9' },
      sessionHeaders({ role: 'admin' })
    );

    expect(res.status).toBe(404);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'User not found',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(upsertCredentialPassword).not.toHaveBeenCalled();
    expect(deleteSessionsForUser).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('enforces the admin role gate before the reset limiter (denials never consume quota)', async () => {
    const ip = '203.0.113.30';
    for (let i = 0; i < 31; i += 1) {
      const denied = await resetPassword(
        { userId: TARGET_USER_ID, newPassword: 'brand-new-pass-9' },
        sessionHeaders(), // student
        ip
      );
      expect(denied.status).toBe(403);
      expect((await readJson<ApiErrorBody>(denied)).error).toEqual({
        code: 'FORBIDDEN',
        message: 'Insufficient permissions',
        requestId: expect.stringMatching(UUID_V4),
      });
    }
    expect(getUserById).not.toHaveBeenCalled();

    // If the 31 denials had consumed the bucket (limit 30), this would be 429.
    const admin = await resetPassword(
      { userId: TARGET_USER_ID, newPassword: 'brand-new-pass-9' },
      sessionHeaders({ role: 'admin' }),
      ip
    );
    expect(admin.status).toBe(404); // reached the handler: quota untouched
    expect(getUserById).toHaveBeenCalledTimes(1);
  });

  it('rejects unauthenticated resets before the role gate or limiter', async () => {
    const res = await resetPassword({
      userId: TARGET_USER_ID,
      newPassword: 'brand-new-pass-9',
    });

    expect(res.status).toBe(401);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('UNAUTHENTICATED');
    expect(getUserById).not.toHaveBeenCalled();
  });

  it('validates the payload after the role gate', async () => {
    const weak = await resetPassword(
      { userId: TARGET_USER_ID, newPassword: 'short' },
      sessionHeaders({ role: 'admin' })
    );
    expect(weak.status).toBe(400);
    const weakBody = (await weak.json()) as RawZodBody;
    expect(weakBody.success).toBe(false);
    expect(JSON.stringify(weakBody)).toContain('newPassword');

    const badId = await resetPassword(
      { userId: 'not-a-uuid', newPassword: 'brand-new-pass-9' },
      sessionHeaders({ role: 'admin' })
    );
    expect(badId.status).toBe(400);
    expect(JSON.stringify(await badId.json())).toContain('userId');

    expect(upsertCredentialPassword).not.toHaveBeenCalled();
  });

  it('maps a target-lookup failure to the generic 500', async () => {
    vi.mocked(getUserById).mockRejectedValueOnce(new Error('neon connection refused'));

    const res = await resetPassword(
      { userId: TARGET_USER_ID, newPassword: 'brand-new-pass-9' },
      sessionHeaders({ role: 'admin' })
    );

    expect(res.status).toBe(500);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(upsertCredentialPassword).not.toHaveBeenCalled();
  });

  it('returns the database-unavailable envelope when the db context is absent', async () => {
    vi.mocked(createDbClient).mockReturnValueOnce(undefined as never);

    const res = await resetPassword(
      { userId: TARGET_USER_ID, newPassword: 'brand-new-pass-9' },
      sessionHeaders({ role: 'admin' })
    );

    expect(res.status).toBe(500);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Database unavailable',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(getUserById).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/auth/revoke-session
// ---------------------------------------------------------------------------

describe('POST /api/v1/auth/revoke-session', () => {
  it('revokes the exact provided token for admins', async () => {
    const res = await revokeSession(
      { token: 'victim-session-token' },
      sessionHeaders({ role: 'admin' })
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Session revoked successfully' });
    expect(getAuthStub().api.revokeSession).toHaveBeenCalledTimes(1);
    expect(getAuthStub().api.revokeSession.mock.calls[0][0]).toEqual({
      body: { token: 'victim-session-token' },
      headers: expect.any(Headers),
    });
  });

  it('denies non-admins before the provider is contacted', async () => {
    const res = await revokeSession({ token: 'victim-session-token' }, sessionHeaders());

    expect(res.status).toBe(403);
    expect((await readJson<ApiErrorBody>(res)).error).toEqual({
      code: 'FORBIDDEN',
      message: 'Insufficient permissions',
      requestId: expect.stringMatching(UUID_V4),
    });
    expect(getAuthStub().api.revokeSession).not.toHaveBeenCalled();
  });

  it('requires authentication', async () => {
    const res = await revokeSession({ token: 'victim-session-token' });

    expect(res.status).toBe(401);
    expect(getAuthStub().api.revokeSession).not.toHaveBeenCalled();
  });

  it('validates the token payload', async () => {
    const res = await revokeSession({}, sessionHeaders({ role: 'admin' }));

    expect(res.status).toBe(400);
    const body = (await res.json()) as RawZodBody;
    expect(body.success).toBe(false);
    expect(JSON.stringify(body)).toContain('token');
    expect(getAuthStub().api.revokeSession).not.toHaveBeenCalled();
  });

  it('maps a provider failure to the generic 500 (no route-level try/catch)', async () => {
    vi.mocked(getAuthStub().api.revokeSession).mockRejectedValueOnce(
      new Error('provider unavailable')
    );

    const res = await revokeSession(
      { token: 'victim-session-token' },
      sessionHeaders({ role: 'admin' })
    );

    expect(res.status).toBe(500);
    const body = await readJson<ApiErrorBody>(res);
    expect(body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(JSON.stringify(body)).not.toContain('provider unavailable');
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/auth/sessions
// ---------------------------------------------------------------------------

describe('GET /api/v1/auth/sessions', () => {
  it('returns the provider session listing verbatim for admins', async () => {
    const res = await listSessions(sessionHeaders({ role: 'admin' }));

    expect(res.status).toBe(200);
    const body = await readJson<{ sessions: unknown[] }>(res);
    expect(body.sessions).toEqual(PROVIDER_LISTED_SESSIONS);
    expect(getAuthStub().api.listSessions).toHaveBeenCalledTimes(1);
    expect(getAuthStub().api.listSessions.mock.calls[0][0]).toEqual({
      headers: expect.any(Headers),
    });
  });

  it('denies non-admins before the provider is contacted', async () => {
    const res = await listSessions(sessionHeaders());

    expect(res.status).toBe(403);
    expect(getAuthStub().api.listSessions).not.toHaveBeenCalled();
  });

  it('requires authentication', async () => {
    const res = await listSessions();

    expect(res.status).toBe(401);
    expect(getAuthStub().api.listSessions).not.toHaveBeenCalled();
  });

  it('maps a provider failure to the generic 500', async () => {
    vi.mocked(getAuthStub().api.listSessions).mockRejectedValueOnce(
      new Error('provider unavailable')
    );

    const res = await listSessions(sessionHeaders({ role: 'admin' }));

    expect(res.status).toBe(500);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('INTERNAL_SERVER_ERROR');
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

  it('fails open when the disabled lookup throws (F3)', async () => {
    vi.mocked(isUserDisabled).mockRejectedValueOnce(new Error('neon connection refused'));

    const res = await me(sessionHeaders());

    expect(res.status).toBe(200); // F3: authenticated access is granted on lookup failure
  });

  it('skips the disabled lookup when the database context is unavailable', async () => {
    vi.mocked(createDbClient).mockReturnValueOnce(undefined as never);

    const res = await me(sessionHeaders());

    expect(res.status).toBe(200);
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
