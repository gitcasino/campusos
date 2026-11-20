// Batch 5B — HTTP test harness for the real application (src/index.ts).
//
// The unit under test is the production app instance: each test file does
// `import app from './index'` and drives it with Hono's native
// `app.request()` (no listening server, no port). Global middleware, route
// registration, not-found and error handlers all run for real.
//
// Only two external boundaries are stubbed, and only because they would
// otherwise touch Better Auth / Neon. `vi.mock` is file-scoped, so every
// test file declares this preamble (verbatim):
//
//   vi.mock('./auth/config', async (importOriginal) => {
//     const actual = await importOriginal<typeof import('./auth/config')>();
//     const { getAuthStub } = await import('./test/http');
//     return {
//       ...actual,
//       createAuth: vi.fn(() => getAuthStub()) as unknown as typeof actual.createAuth,
//     };
//   });
//   vi.mock('./db/client', async () => {
//     const { getDbStub } = await import('./test/http');
//     return {
//       createDbClient: vi.fn(() => getDbStub()) as unknown as typeof import('./db/client').createDbClient,
//     };
//   });
//
// The factories wrap the stubs in `vi.fn()` so tests can assert per-request
// boundary creation with `vi.mocked(createAuth)` / `vi.mocked(createDbClient)`.
// Console spies (hono's logger captures `console.log` at import time) must be
// installed with `vi.hoisted(...)` BEFORE `import app from './index'`.
//
// Setup contract for each test file:
//   - `installTestEnv()` once at module scope (the app reads env per request
//     from process.env under the Node runtime, so this stays deterministic).
//   - `resetBoundaryStubs()` in `beforeEach` so no stub state leaks between
//     tests, together with `vi.clearAllMocks()` for call-history isolation.
//
// Auth contract: the stubbed `auth.api.getSession` returns
// `{ session, user }` iff the request carries `x-test-session: valid`
// (TEST_SESSION_HEADER / VALID_SESSION_VALUE). `x-test-role: admin|faculty|student`
// optionally overrides the role on that session — build headers with
// `sessionHeaders({ role })`. Batch 5C additionally stubs the provider
// methods the real auth handlers call — signInEmail, signOut, changePassword,
// revokeSession — with happy-path defaults (see the PROVIDER_* constants
// below). signUpEmail remains stubbed only so disabled-signup tests can prove
// public probes never reach it. Route tests assert exact provider arguments
// and override failures per test with
// `getAuthStub().api.<method>.mockRejectedValueOnce(...)` etc. The
// changePassword default returns a rotated session cookie so the route's
// Set-Cookie forwarding is exercised without exposing the token in JSON.
// Route test files may also `vi.mock` collaborator modules (repositories,
// services, audit) to assert sensitive arguments; the two boundary mocks
// above remain mandatory.
//
// DB contract: `createDbClient()` returns a stub whose `execute` resolves
// `[{ ok: 1 }]` by default (override per test with
// `getDbStub().execute.mockResolvedValueOnce(...)` / `mockRejectedValueOnce(...)`)
// and whose `select().from().where().limit()` chain resolves `[]` — so
// requireAuth's disabled-account lookup returns false without a database.
//
// Rate-limit isolation: route-level limiters key on trusted proxy headers
// (CF-Connecting-IP locally), so any test that intentionally reaches a
// limited endpoint (login) must pass a fresh `uniqueIp()` header to own a
// private bucket.

import { vi } from 'vitest';

/** Deterministic env values installed into process.env by installTestEnv(). */
export const TEST_ENV = {
  DATABASE_URL: 'postgres://campusos:***@db.test.example/campusos_test',
  BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters!',
  BETTER_AUTH_URL: 'https://auth.api.test',
  CORS_ORIGIN: 'https://app.api.test',
  APP_ENV: 'test',
} as const;

/** Origin values the app's CSRF allowlist should accept (both are configured). */
export const ALLOWED_ORIGIN = TEST_ENV.CORS_ORIGIN;
export const ALLOWED_AUTH_ORIGIN = TEST_ENV.BETTER_AUTH_URL;
/** Origin outside the allowlist. */
export const DISALLOWED_ORIGIN = 'https://evil.example';

export const TEST_SESSION_HEADER = 'x-test-session';
export const VALID_SESSION_VALUE = 'valid';
export const TEST_ROLE_HEADER = 'x-test-role';
export const TEST_USER_ID_HEADER = 'x-test-user-id';

/** crypto.randomUUID() v4 shape — every requestId in the app is one of these. */
export const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Identity returned by the session stub; JSON round-trip keeps these strings. */
export const TEST_USER = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'student@api.test',
  name: 'Test Student',
  role: 'student',
  emailVerified: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
} as const;

export const TEST_SESSION = {
  id: '22222222-2222-4222-8222-222222222222',
  userId: TEST_USER.id,
  token: 'test-session-token',
  createdAt: '2026-01-01T00:00:00.000Z',
  expiresAt: '2026-12-31T00:00:00.000Z',
} as const;

// Batch 5C — identities/cookies returned by the stubbed provider methods.
export const PROVIDER_LOGIN_USER_ID = '33333333-3333-4333-8333-333333333333';
export const PROVIDER_SIGNUP_USER_ID = '44444444-4444-4444-8444-444444444444';
export const PROVIDER_LOGIN_TOKEN = 'provider-login-token';
export const PROVIDER_SIGNUP_TOKEN = 'provider-signup-token';
export const PROVIDER_LOGIN_COOKIE = `better-auth.session=${PROVIDER_LOGIN_TOKEN}; Path=/; HttpOnly; SameSite=Lax`;
export const PROVIDER_SIGNUP_COOKIE = `better-auth.session=${PROVIDER_SIGNUP_TOKEN}; Path=/; HttpOnly; SameSite=Lax`;
export const PROVIDER_CLEAR_COOKIE = 'better-auth.session=; Path=/; Max-Age=0; HttpOnly';
export const PROVIDER_CHANGED_PASSWORD_TOKEN = 'provider-changed-password-token';
export const PROVIDER_CHANGED_PASSWORD_COOKIE = `better-auth.session=${PROVIDER_CHANGED_PASSWORD_TOKEN}; Path=/; HttpOnly; SameSite=Lax`;

type RuntimeEnv = Record<string, string | undefined>;

/** Writes TEST_ENV into process.env (read per request by hono/adapter env()). */
export function installTestEnv(): void {
  const target = (globalThis as { process?: { env: RuntimeEnv } }).process?.env;
  if (!target) {
    throw new Error('installTestEnv: process.env is unavailable in this runtime');
  }
  Object.assign(target, TEST_ENV);
}

const ROLES = new Set(['admin', 'faculty', 'student']);

/** Headers carrying a single Set-Cookie value (workers Headers.getSetCookie). */
function setCookieHeaders(cookie: string): Headers {
  const headers = new Headers();
  headers.append('Set-Cookie', cookie);
  return headers;
}

/** Boundary stub replacing Better Auth: session + provider methods (see header). */
export function createAuthStub() {
  return {
    options: {
      baseURL: TEST_ENV.BETTER_AUTH_URL,
      advanced: {},
    },
    api: {
      getSession: vi.fn(
        async (opts: { headers?: Headers; returnHeaders?: boolean } = {}) => {
          const headers = opts.headers;
          const data =
            headers && headers.get(TEST_SESSION_HEADER) === VALID_SESSION_VALUE
              ? (() => {
                  const role = headers.get(TEST_ROLE_HEADER);
                  const userId = headers.get(TEST_USER_ID_HEADER);
                  const user = {
                    ...TEST_USER,
                    ...(role && ROLES.has(role) ? { role } : {}),
                    ...(userId ? { id: userId } : {}),
                  };
                  return {
                    user,
                    session: {
                      ...TEST_SESSION,
                      userId: user.id,
                      ...(userId ? { id: `session-${userId}` } : {}),
                    },
                  };
                })()
              : null;
          return opts.returnHeaders ? { headers: new Headers(), response: data } : data;
        }
      ),
      signInEmail: vi.fn(
        async (opts: {
          body: { email: string; password: string };
          headers?: Headers;
          returnHeaders?: boolean;
        }) => ({
          response: {
            user: {
              id: PROVIDER_LOGIN_USER_ID,
              email: opts.body.email,
              name: 'Test Student',
              role: 'student',
              emailVerified: true,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
            token: PROVIDER_LOGIN_TOKEN,
          },
          headers: setCookieHeaders(PROVIDER_LOGIN_COOKIE),
        })
      ),
      signUpEmail: vi.fn(
        async (opts: {
          body: { name: string; email: string; password: string };
          headers?: Headers;
          returnHeaders?: boolean;
        }) => ({
          response: {
            user: {
              id: PROVIDER_SIGNUP_USER_ID,
              email: opts.body.email,
              name: opts.body.name,
              role: 'student',
              emailVerified: false,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
            token: PROVIDER_SIGNUP_TOKEN,
          },
          headers: setCookieHeaders(PROVIDER_SIGNUP_COOKIE),
        })
      ),
      signOut: vi.fn<
        (_opts: { headers?: Headers; returnHeaders?: boolean }) => Promise<{
          headers: Headers;
        }>
      >(async () => ({ headers: setCookieHeaders(PROVIDER_CLEAR_COOKIE) })),
      changePassword: vi.fn<
        (_opts: {
          body: {
            currentPassword: string;
            newPassword: string;
            revokeOtherSessions?: boolean;
          };
          headers?: Headers;
          returnHeaders?: boolean;
        }) => Promise<{
          headers: Headers;
          response: {
            token: string;
            user: {
              id: string;
              email: string;
              name: string;
              role: string;
              emailVerified: boolean;
              createdAt: string;
              updatedAt: string;
            };
          };
        }>
      >(async () => ({
        headers: setCookieHeaders(PROVIDER_CHANGED_PASSWORD_COOKIE),
        response: {
          token: PROVIDER_CHANGED_PASSWORD_TOKEN,
          user: { ...TEST_USER },
        },
      })),
      revokeSession: vi.fn<
        (_opts: { body: { token: string }; headers?: Headers }) => Promise<void>
      >(async () => undefined),
    },
  };
}

export type AuthStub = ReturnType<typeof createAuthStub>;

/** Boundary stub replacing the Neon/Drizzle client (see header). */
export function createDbStub() {
  return {
    execute: vi.fn(async (): Promise<unknown> => [{ ok: 1 }]),
    select: vi.fn(() => ({
      from: () => ({
        where: () => ({ limit: async () => [] }),
      }),
    })),
  };
}

export type DbStub = ReturnType<typeof createDbStub>;

let authStub: AuthStub = createAuthStub();
let dbStub: DbStub = createDbStub();

/** Accessor for the vi.mock factory preamble (cast at the call site). */
export function getAuthStub(): AuthStub {
  return authStub;
}

/** Accessor for the vi.mock factory preamble (cast at the call site). */
export function getDbStub(): DbStub {
  return dbStub;
}

/** Fresh stubs for every test — call from beforeEach. */
export function resetBoundaryStubs(): void {
  authStub = createAuthStub();
  dbStub = createDbStub();
}

let ipCounter = 0;

/** Unique client IP so each call owns a private rate-limiter bucket. */
export function uniqueIp(): string {
  ipCounter += 1;
  return `198.51.100.${(ipCounter % 254) + 1}`;
}

/** Session headers for an authenticated request (role override optional). */
export function sessionHeaders(
  opts: { role?: 'admin' | 'faculty' | 'student'; userId?: string } = {}
): Record<string, string> {
  const headers: Record<string, string> = {
    [TEST_SESSION_HEADER]: VALID_SESSION_VALUE,
  };
  if (opts.role) headers[TEST_ROLE_HEADER] = opts.role;
  if (opts.userId) headers[TEST_USER_ID_HEADER] = opts.userId;
  return headers;
}

/** JSON request init with Content-Type set (inferred, passed to app.request). */
export function jsonInit(method: string, body: unknown, headers: Record<string, string> = {}) {
  return {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  };
}

/** POST JSON convenience wrapper around jsonInit. */
export function postJson(body: unknown, headers: Record<string, string> = {}) {
  return jsonInit('POST', body, headers);
}

/** Response.json() is typed unknown under workers-types — parse with a target. */
export async function readJson<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

/**
 * Read Set-Cookie values from a response. The resolved workers-types Headers
 * declaration (root index.d.ts) omits `getSetCookie` although runtimes provide
 * it; production code casts the same way (auth/routes.ts forwardAuthCookies).
 */
export function getSetCookies(res: Response): string[] {
  const headers = res.headers as unknown as { getSetCookie?: () => string[] };
  return headers.getSetCookie ? headers.getSetCookie() : [];
}

/** Stable error envelope shape used across the app's handlers. */
export type ApiErrorBody = {
  error: { code: string; message: string; requestId: string };
};
