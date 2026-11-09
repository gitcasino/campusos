// Batch 5B — application-level tests for the real Hono app (src/index.ts):
// health endpoints, security headers, request context/isolation, auth and db
// context population, logger, not-found and the global error handler.
//
// Only the Better Auth and Neon boundaries are stubbed (preamble below);
// every middleware and handler under assertion runs for real via app.request().

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
  installTestEnv,
  readJson,
  resetBoundaryStubs,
  sessionHeaders,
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

afterAll(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  resetBoundaryStubs();
  vi.clearAllMocks();
});

describe('application endpoints', () => {
  it('GET /health returns ok with the configured env and no secrets', async () => {
    const res = await app.request('/health');

    expect(res.status).toBe(200);
    const body = await readJson<{ status: string; env: string; timestamp: string }>(
      res
    );
    expect(body).toEqual({
      status: 'ok',
      env: 'test',
      timestamp: expect.any(String),
    });
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);

    const raw = JSON.stringify(body);
    expect(raw).not.toContain(TEST_ENV.DATABASE_URL);
    expect(raw).not.toContain(TEST_ENV.BETTER_AUTH_SECRET);
    expect(raw).not.toContain(TEST_ENV.CORS_ORIGIN);
  });

  it('GET /health is reachable without authentication', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
  });

  it('GET /health/db reports reachable when the probe succeeds', async () => {
    const res = await app.request('/health/db');

    expect(res.status).toBe(200);
    expect(getDbStub().execute).toHaveBeenCalledTimes(1);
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

  it('GET /health/db reports degraded on probe failure without leaking details', async () => {
    getDbStub().execute.mockRejectedValueOnce(new Error('neon connection refused'));

    const res = await app.request('/health/db');

    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({
      status: 'degraded',
      database: 'unreachable',
      checkedAt: expect.any(String),
    });
    expect(JSON.stringify(body)).not.toContain('connection refused');
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('health.db_failed'));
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
    await app.request('/health');
    await app.request('/api/v1');

    expect(vi.mocked(createAuth)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(createDbClient)).toHaveBeenCalledTimes(2);
  });

  it('populates the authenticated context from the session boundary', async () => {
    const res = await app.request('/api/v1/auth/me', {
      headers: sessionHeaders(),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: TEST_USER, session: TEST_SESSION });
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

    const res = await app.request('/health');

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
    // First getSession (global context middleware) succeeds; the second
    // (auth-route middleware) throws — both run after CORS has executed.
    getAuthStub().api.getSession
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('boom'));

    const res = await app.request('/api/v1/auth/me', {
      headers: { Origin: ALLOWED_ORIGIN },
    });

    expect(res.status).toBe(500);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
  });
});
