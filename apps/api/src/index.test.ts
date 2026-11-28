// Batch 5B — application-level tests for the real Hono app (src/index.ts):
// health endpoints, security headers, request context/isolation, auth and db
// context population, logger, not-found and the global error handler.
//
// Only the Better Auth and Neon boundaries are stubbed (preamble below);
// every middleware and handler under assertion runs for real via app.request().

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from './index';
import { createAuth } from './auth/config';
import { createDbClient } from './db/client';
import {
  ALLOWED_ORIGIN,
  ApiErrorBody,
  TEST_ENV,
  TEST_SESSION,
  TEST_SESSION_HEADER,
  TEST_USER,
  UUID_V4,
  getAuthStub,
  getDbStub,
  getSetCookies,
  installTestEnv,
  readJson,
  resetBoundaryStubs,
  sessionHeaders,
  uniqueIp,
} from './test/http';

vi.mock('./auth/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./auth/config')>();
  const { getAuthStub } = await import('./test/http');
  return {
    ...actual,
    createAuth: vi.fn(() => getAuthStub()) as unknown as typeof actual.createAuth,
  };
});
vi.mock('./db/client', async () => {
  const { getDbStub } = await import('./test/http');
  return {
    createDbClient: vi.fn(() => getDbStub()) as unknown as typeof import('./db/client').createDbClient,
  };
});

installTestEnv();

// Hono's logger captures console.log at import time, so the spies must be
// installed before `import app from './index'` evaluates (vi.hoisted runs
// first). Silence logger/logError output; assert observability explicitly.
const logSpy = vi.hoisted(() =>
  vi.spyOn(console, 'log').mockImplementation(() => {})
);
const errorSpy = vi.hoisted(() =>
  vi.spyOn(console, 'error').mockImplementation(() => {})
);
const warnSpy = vi.hoisted(() =>
  vi.spyOn(console, 'warn').mockImplementation(() => {})
);

afterAll(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  resetBoundaryStubs();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const HEALTH_DIAGNOSTICS_TOKEN = 'health-diagnostics-test-token';

function structuredLines(
  spy: { mock: { calls: Array<unknown[]> } },
  event: string
): Array<Record<string, unknown>> {
  return spy.mock.calls
    .map((call) => call[0])
    .filter(
      (line): line is string =>
        typeof line === 'string' && line.includes(`"event":"${event}"`)
    )
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('application endpoints', () => {
  it('GET /health returns only the public liveness status', async () => {
    const res = await app.request('/health');

    expect(res.status).toBe(200);
    const body = await readJson<Record<string, unknown>>(res);
    expect(body).toEqual({ status: 'ok' });

    const raw = JSON.stringify(body);
    expect(raw).not.toContain(TEST_ENV.DATABASE_URL);
    expect(raw).not.toContain(TEST_ENV.BETTER_AUTH_SECRET);
    expect(raw).not.toContain(TEST_ENV.CORS_ORIGIN);
  });

  it('GET /health is reachable without authentication', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
  });

  it('GET /health/db reports only public readiness when the probe succeeds', async () => {
    const res = await app.request('/health/db');

    expect(res.status).toBe(200);
    expect(getDbStub().execute).toHaveBeenCalledTimes(1);
    const body = await readJson<{ status: string }>(res);
    expect(body).toEqual({ status: 'ok' });
  });

  it('GET /health/db reports degraded on probe failure without leaking details', async () => {
    getDbStub().execute.mockRejectedValueOnce(new Error('neon connection refused'));

    const res = await app.request('/health/db');

    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({ status: 'degraded' });
    expect(JSON.stringify(body)).not.toContain('connection refused');
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('health.db_failed'));
  });

  it('GET /health/db/details is disabled without a configured token', async () => {
    const res = await app.request('/health/db/details');

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe(
      'NOT_FOUND'
    );
  });

  it('GET /health/db/details rejects a missing or wrong bearer token', async () => {
    vi.stubEnv('HEALTH_DIAGNOSTICS_TOKEN', HEALTH_DIAGNOSTICS_TOKEN);

    const missing = await app.request('/health/db/details');
    const wrong = await app.request('/health/db/details', {
      headers: { Authorization: 'Bearer wrong-token' },
    });

    expect(missing.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(
      (await readJson<ApiErrorBody>(missing)).error.code
    ).toBe('UNAUTHENTICATED');
    expect(
      (await readJson<ApiErrorBody>(wrong)).error.code
    ).toBe('UNAUTHENTICATED');
  });

  it('GET /health/db/details returns detailed diagnostics with the token', async () => {
    vi.stubEnv('HEALTH_DIAGNOSTICS_TOKEN', HEALTH_DIAGNOSTICS_TOKEN);

    const res = await app.request('/health/db/details', {
      headers: {
        Authorization: `Bearer ${HEALTH_DIAGNOSTICS_TOKEN}`,
      },
    });

    expect(res.status).toBe(200);
    const body = await readJson<{
      status: string;
      database: string;
      probe: number;
      checkedAt: string;
    }>(res);
    expect(body).toEqual({
      status: 'ok',
      database: 'reachable',
      probe: 1,
      checkedAt: expect.any(String),
    });
    expect(Number.isNaN(Date.parse(body.checkedAt))).toBe(false);
  });

  it('GET /health/db/details reports a sanitized degraded result with the token', async () => {
    vi.stubEnv('HEALTH_DIAGNOSTICS_TOKEN', HEALTH_DIAGNOSTICS_TOKEN);
    getDbStub().execute.mockRejectedValueOnce(
      new Error('neon connection refused')
    );

    const res = await app.request('/health/db/details', {
      headers: {
        Authorization: `Bearer ${HEALTH_DIAGNOSTICS_TOKEN}`,
      },
    });

    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({
      status: 'degraded',
      database: 'unreachable',
      checkedAt: expect.any(String),
    });
    expect(JSON.stringify(body)).not.toContain('connection refused');
  });

  it('keeps public health endpoints independent of the session store', async () => {
    getAuthStub().api.getSession.mockRejectedValueOnce(
      new Error('session store unavailable')
    );

    const liveness = await app.request('/health');
    const readiness = await app.request('/health/db');

    expect(liveness.status).toBe(200);
    expect(readiness.status).toBe(200);
  });

  it('GET /api/v1 returns the API descriptor and needs no authentication', async () => {
    const res = await app.request('/api/v1');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      name: 'CampusOS API',
      version: 'v1',
      status: 'initialized',
    });
  });
});

describe('authentication configuration failures', () => {
  it('returns a sanitized AUTH_CONFIGURATION_INVALID response for a missing production BETTER_AUTH_URL', async () => {
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('CORS_ORIGIN', TEST_ENV.CORS_ORIGIN);
    vi.stubEnv('BETTER_AUTH_URL', '');
    vi.stubEnv('BETTER_AUTH_SECRET', TEST_ENV.BETTER_AUTH_SECRET);
    vi.stubEnv('DATABASE_URL', TEST_ENV.DATABASE_URL);

    const invalidAuth = () => {
      throw new Error('Production BETTER_AUTH_URL must be an absolute HTTPS URL');
    };
    vi.mocked(createAuth).mockImplementationOnce(invalidAuth);

    const res = await app.request('/api/v1/auth/me');

    expect(res.status).toBe(503);
    expect(res.headers.get('content-type')).toContain('application/json');
    const body = await res.json();
    expect(body).toEqual({
      error: {
        code: 'AUTH_CONFIGURATION_INVALID',
        message: 'Authentication is temporarily unavailable',
        requestId: expect.stringMatching(UUID_V4),
      },
    });

    const raw = JSON.stringify(body);
    expect(raw).not.toContain(TEST_ENV.BETTER_AUTH_SECRET);
    expect(raw).not.toContain(TEST_ENV.DATABASE_URL);
    expect(raw).not.toContain(TEST_ENV.CORS_ORIGIN);
    expect(raw).not.toContain('Production BETTER_AUTH_URL');
  });

  it('returns a sanitized AUTH_CONFIGURATION_INVALID response for a malformed production BETTER_AUTH_URL', async () => {
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('CORS_ORIGIN', TEST_ENV.CORS_ORIGIN);
    vi.stubEnv('BETTER_AUTH_URL', 'not-a-url');
    vi.stubEnv('BETTER_AUTH_SECRET', TEST_ENV.BETTER_AUTH_SECRET);
    vi.stubEnv('DATABASE_URL', TEST_ENV.DATABASE_URL);

    const invalidAuth = () => {
      throw new Error('HTTPS URL');
    };
    vi.mocked(createAuth).mockImplementationOnce(invalidAuth);

    const res = await app.request('/api/v1/auth/me');

    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({
      error: {
        code: 'AUTH_CONFIGURATION_INVALID',
        message: 'Authentication is temporarily unavailable',
        requestId: expect.stringMatching(UUID_V4),
      },
    });

    const raw = JSON.stringify(body);
    expect(raw).not.toContain('not-a-url');
    expect(raw).not.toContain(TEST_ENV.BETTER_AUTH_SECRET);
    expect(raw).not.toContain(TEST_ENV.DATABASE_URL);
  });

  it('returns a sanitized AUTH_CONFIGURATION_INVALID response for an HTTP production BETTER_AUTH_URL', async () => {
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('CORS_ORIGIN', TEST_ENV.CORS_ORIGIN);
    vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:5173');
    vi.stubEnv('BETTER_AUTH_SECRET', TEST_ENV.BETTER_AUTH_SECRET);
    vi.stubEnv('DATABASE_URL', TEST_ENV.DATABASE_URL);

    const invalidAuth = () => {
      throw new Error('Production BETTER_AUTH_URL must use HTTPS');
    };
    vi.mocked(createAuth).mockImplementationOnce(invalidAuth);

    const res = await app.request('/api/v1/auth/me');

    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({
      error: {
        code: 'AUTH_CONFIGURATION_INVALID',
        message: 'Authentication is temporarily unavailable',
        requestId: expect.stringMatching(UUID_V4),
      },
    });

    const raw = JSON.stringify(body);
    expect(raw).not.toContain('Production BETTER_AUTH_URL');
    expect(raw).not.toContain(TEST_ENV.BETTER_AUTH_SECRET);
    expect(raw).not.toContain(TEST_ENV.DATABASE_URL);
  });

  it('allows a valid HTTPS production BETTER_AUTH_URL through the application boundary', async () => {
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('CORS_ORIGIN', TEST_ENV.CORS_ORIGIN);
    vi.stubEnv('BETTER_AUTH_URL', 'https://auth.api.test');
    vi.stubEnv('BETTER_AUTH_SECRET', TEST_ENV.BETTER_AUTH_SECRET);
    vi.stubEnv('DATABASE_URL', TEST_ENV.DATABASE_URL);

    vi.mocked(createAuth).mockImplementationOnce(() =>
      getAuthStub() as unknown as ReturnType<typeof createAuth>
    );

    const res = await app.request('/api/v1/auth/me', {
      headers: sessionHeaders(),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      user: TEST_USER,
      session: {
        id: TEST_SESSION.id,
        userId: TEST_SESSION.userId,
        createdAt: TEST_SESSION.createdAt,
        expiresAt: TEST_SESSION.expiresAt,
      },
    });
  });
});

describe('not-found', () => {
  it('unknown paths return the NOT_FOUND envelope with a request id', async () => {
    const res = await app.request('/api/v1/definitely-missing');

    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'The requested resource was not found',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
  });
});

describe('security headers', () => {
  it('applies the secure-header set on real responses', async () => {
    const res = await app.request('/health');

    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(res.headers.get('Strict-Transport-Security')).toBe(
      'max-age=15552000; includeSubDomains'
    );
    expect(res.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    expect(res.headers.get('X-XSS-Protection')).toBe('0');
    expect(res.headers.get('X-Powered-By')).toBeNull();
  });
});

describe('request context', () => {
  it('assigns a distinct v4 request id per request', async () => {
    const first = await app.request('/api/v1/nope-1');
    const second = await app.request('/api/v1/nope-2');

    const firstId = (await readJson<ApiErrorBody>(first)).error.requestId;
    const secondId = (await readJson<ApiErrorBody>(second)).error.requestId;
    expect(firstId).toMatch(UUID_V4);
    expect(secondId).toMatch(UUID_V4);
    expect(firstId).not.toBe(secondId);
  });

  it('creates auth and db context per request', async () => {
    await app.request('/api/v1/one');
    await app.request('/api/v1');

    expect(vi.mocked(createAuth)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(createDbClient)).toHaveBeenCalledTimes(2);
  });

  it('populates the authenticated context from the session boundary', async () => {
    const res = await app.request('/api/v1/auth/me', {
      headers: sessionHeaders(),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      user: TEST_USER,
      session: {
        id: TEST_SESSION.id,
        userId: TEST_SESSION.userId,
        createdAt: TEST_SESSION.createdAt,
        expiresAt: TEST_SESSION.expiresAt,
      },
    });
  });

  it('forwards refreshed session cookies from the session boundary', async () => {
    const sessionResponseHeaders = new Headers();
    sessionResponseHeaders.append(
      'Set-Cookie',
      'better-auth.session_token=refreshed-token; Path=/; HttpOnly'
    );
    vi.mocked(getAuthStub().api.getSession).mockResolvedValueOnce({
      headers: sessionResponseHeaders,
      response: { user: TEST_USER, session: TEST_SESSION },
    });

    const res = await app.request('/api/v1', {
      headers: sessionHeaders(),
    });

    expect(res.status).toBe(200);
    expect(getAuthStub().api.getSession).toHaveBeenCalledWith({
      headers: expect.any(Headers),
      returnHeaders: true,
    });
    expect(getSetCookies(res)).toEqual([
      'better-auth.session_token=refreshed-token; Path=/; HttpOnly',
    ]);
  });

  it('supports role overrides for later route tests', async () => {
    const res = await app.request('/api/v1/auth/me', {
      headers: sessionHeaders({ role: 'admin' }),
    });

    expect(res.status).toBe(200);
    const body = await readJson<{ user: { id: string; role: string } }>(res);
    expect(body.user.role).toBe('admin');
    expect(body.user.id).toBe(TEST_USER.id);
  });

  it('rejects missing or malformed session markers with UNAUTHENTICATED', async () => {
    const missing = await app.request('/api/v1/auth/me');
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual({
      error: {
        code: 'UNAUTHENTICATED',
        message: 'Authentication required',
        requestId: expect.stringMatching(UUID_V4),
      },
    });

    const malformed = await app.request('/api/v1/auth/me', {
      headers: { [TEST_SESSION_HEADER]: 'forged' },
    });
    expect(malformed.status).toBe(401);
  });

  it('does not leak authentication context across requests', async () => {
    const authenticated = await app.request('/api/v1/auth/me', {
      headers: sessionHeaders(),
    });
    expect(authenticated.status).toBe(200);

    const anonymous = await app.request('/api/v1/auth/me');
    expect(anonymous.status).toBe(401);
  });
});

describe('logger', () => {
  it('logs request start and completion lines', async () => {
    await app.request('/health');

    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('<-- GET /health'));
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('--> GET /health'));
  });
});

describe('error handling', () => {
  it('maps unhandled errors to a stable 500 without leaking details', async () => {
    getAuthStub().api.getSession.mockRejectedValueOnce(
      new Error('boom-internal-detail')
    );

    const res = await app.request('/api/v1');

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(JSON.stringify(body)).not.toContain('boom-internal-detail');
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('app.unhandled_error')
    );
  });

  it('keeps CORS headers when an error occurs after the CORS middleware ran', async () => {
    const boomUser = {
      id: 'user-boom',
      get image(): string {
        throw new Error('boom');
      },
    };
    getAuthStub().api.getSession.mockResolvedValueOnce({
      response: { session: {}, user: boomUser },
    } as never);

    const res = await app.request('/api/v1/auth/me', {
      headers: { Origin: ALLOWED_ORIGIN },
    });

    expect(res.status).toBe(500);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
  });
});

describe('observability', () => {
  it('sets no-store on health and readiness responses', async () => {
    const liveness = await app.request('/health');
    const readiness = await app.request('/health/db');
    const detailsDisabled = await app.request('/health/db/details');

    getDbStub().execute.mockRejectedValueOnce(
      new Error('neon connection refused')
    );
    const degraded = await app.request('/health/db');

    for (const res of [liveness, readiness, detailsDisabled, degraded]) {
      expect(res.headers.get('Cache-Control')).toBe('no-store');
    }
  });

  it('sets a generated X-Request-Id and emits a safe request.completed record', async () => {
    const res = await app.request('/health?secret=trace-secret', {
      headers: {
        'X-Request-Id': 'attacker-supplied',
        Cookie: 'session=stolen-cookie',
      },
    });

    expect(res.status).toBe(200);
    const requestId = res.headers.get('X-Request-Id');
    expect(requestId).toMatch(UUID_V4);
    expect(requestId).not.toBe('attacker-supplied');

    const records = structuredLines(logSpy, 'request.completed');
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      requestId,
      method: 'GET',
      route: '/health',
      status: 200,
      outcome: 'success',
      deadlineMs: 5_000,
      aborted: false,
    });
    expect(typeof records[0].durationMs).toBe('number');
    expect(typeof records[0].deadlineUtilization).toBe('number');
    expect(typeof records[0].activeRequests).toBe('number');
    expect(typeof records[0].peakActiveRequests).toBe('number');

    const raw = JSON.stringify(records[0]);
    expect(raw).not.toContain('trace-secret');
    expect(raw).not.toContain('stolen-cookie');
    expect(raw).not.toContain('attacker-supplied');
  });

  it('sets X-Request-Id on error envelopes', async () => {
    const res = await app.request('/api/v1/definitely-missing');

    expect(res.status).toBe(404);
    expect(res.headers.get('X-Request-Id')).toMatch(UUID_V4);
  });

  it('enriches health.db_failed with endpoint, probe, status and timing', async () => {
    getDbStub().execute.mockRejectedValueOnce(
      new Error('neon connection refused')
    );

    const res = await app.request('/health/db');

    expect(res.status).toBe(503);
    const records = structuredLines(errorSpy, 'health.db_failed');
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      endpoint: '/health/db',
      probe: 'database-readiness',
      status: 503,
    });
    expect(typeof records[0].durationMs).toBe('number');
    expect(typeof records[0].message).toBe('string');
  });

  it('enriches unhandled error logs with request context', async () => {
    getAuthStub().api.getSession.mockRejectedValueOnce(
      new Error('boom-internal-detail')
    );

    await app.request('/api/v1');

    const records = structuredLines(errorSpy, 'app.unhandled_error');
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ method: 'GET', status: 500 });
    expect(typeof records[0].route).toBe('string');
    expect(typeof records[0].durationMs).toBe('number');
    expect(typeof records[0].deadlineMs).toBe('number');
  });

  it('enriches malformed JSON logs with request context', async () => {
    const res = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'CF-Connecting-IP': uniqueIp(),
      },
      body: '{',
    });

    expect(res.status).toBe(400);
    const records = structuredLines(warnSpy, 'request.malformed_json');
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      method: 'POST',
      status: 400,
      errorCode: 'VALIDATION_FAILED',
    });
    expect(typeof records[0].route).toBe('string');
    expect(typeof records[0].durationMs).toBe('number');
  });
});
