// Batch 5B — CSRF and CORS behavior of the real global middleware chain
// (src/index.ts). Requests go through the production app via app.request();
// only the Better Auth and Neon boundaries are stubbed (preamble below).
//
// Probe endpoints:
//   - POST /api/v1/auth/logout  → 403 when CSRF rejects, 401 when it passes
//     (requireAuth runs; no rate limiter, no validator).
//   - POST /api/v1/auth/login   → 403 when CSRF rejects, 400 when it passes
//     (zValidator runs after the limiter — used to prove downstream did run).
//   - GET /api/v1/auth/me       → 401 when it reaches the handler (safe method).
//   - HEAD /health              → 200 when it reaches the handler (safe method).
//   - OPTIONS                   → 204 preflight, short-circuited by CORS
//     before CSRF and routing.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from './index';
import {
  ALLOWED_AUTH_ORIGIN,
  ALLOWED_ORIGIN,
  ApiErrorBody,
  DISALLOWED_ORIGIN,
  UUID_V4,
  installTestEnv,
  jsonInit,
  postJson,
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

// Installed before `import app from './index'` — hono's logger captures
// console.log at import time.
const logSpy = vi.hoisted(() =>
  vi.spyOn(console, 'log').mockImplementation(() => {})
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

function csrfHeaders(origin?: string, site?: string): Record<string, string> {
  const headers: Record<string, string> = {};
  if (origin !== undefined) headers.Origin = origin;
  if (site !== undefined) headers['Sec-Fetch-Site'] = site;
  return headers;
}

async function probeLogout(headers: Record<string, string>) {
  return app.request('/api/v1/auth/logout', postJson({}, headers));
}

describe('CSRF — safe methods bypass the rejection', () => {
  it('GET reaches the handler even with a disallowed origin and cross-site marker', async () => {
    const res = await app.request('/api/v1/auth/me', {
      headers: csrfHeaders(DISALLOWED_ORIGIN, 'cross-site'),
    });

    expect(res.status).toBe(401);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('UNAUTHENTICATED');
  });

  it('GET with no origin and no sec-fetch-site reaches the handler', async () => {
    const res = await app.request('/api/v1/auth/me');
    expect(res.status).toBe(401);
  });

  it('HEAD reaches the handler with a disallowed origin', async () => {
    const res = await app.request('/health', {
      method: 'HEAD',
      headers: csrfHeaders(DISALLOWED_ORIGIN),
    });

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });
});

describe('CSRF — origin × sec-fetch-site matrix on unsafe methods', () => {
  const cases: Array<{
    name: string;
    origin?: string;
    site?: string;
    status: number;
    message: string;
  }> = [
    { name: 'no origin, no site → allowed', status: 401, message: '' },
    { name: 'allowed origin → allowed', origin: ALLOWED_ORIGIN, status: 401, message: '' },
    {
      name: 'allowed auth origin → allowed',
      origin: ALLOWED_AUTH_ORIGIN,
      status: 401,
      message: '',
    },
    {
      name: 'supported localhost:5174 fallback → allowed',
      origin: 'http://localhost:5174',
      status: 401,
      message: '',
    },
    {
      name: 'allowed origin with trailing slash → allowed (normalized)',
      origin: `${ALLOWED_ORIGIN}/`,
      status: 401,
      message: '',
    },
    {
      name: 'disallowed origin → rejected',
      origin: DISALLOWED_ORIGIN,
      status: 403,
      message: 'Request origin is not allowed',
    },
    {
      name: 'disallowed origin with trailing slash → rejected',
      origin: `${DISALLOWED_ORIGIN}/`,
      status: 403,
      message: 'Request origin is not allowed',
    },
    {
      name: 'disallowed origin + same-site marker → rejected by origin first',
      origin: DISALLOWED_ORIGIN,
      site: 'same-site',
      status: 403,
      message: 'Request origin is not allowed',
    },
    {
      name: 'no origin + cross-site marker → rejected by marker',
      site: 'cross-site',
      status: 403,
      message: 'Cross-site requests are not allowed',
    },
    {
      name: 'allowed origin + cross-site marker → rejected by marker',
      origin: ALLOWED_ORIGIN,
      site: 'cross-site',
      status: 403,
      message: 'Cross-site requests are not allowed',
    },
    {
      name: 'allowed origin + same-origin marker → allowed',
      origin: ALLOWED_ORIGIN,
      site: 'same-origin',
      status: 401,
      message: '',
    },
    {
      name: 'allowed origin + same-site marker → allowed',
      origin: ALLOWED_ORIGIN,
      site: 'same-site',
      status: 401,
      message: '',
    },
  ];

  for (const c of cases) {
    it(c.name, async () => {
      const res = await probeLogout(csrfHeaders(c.origin, c.site));

      expect(res.status).toBe(c.status);
      const body = await readJson<ApiErrorBody>(res);
      if (c.status === 403) {
        expect(body).toEqual({
          error: {
            code: 'CSRF_ORIGIN_REJECTED',
            message: c.message,
            requestId: expect.stringMatching(UUID_V4),
          },
        });
      } else {
        expect(body.error.code).toBe('UNAUTHENTICATED');
      }
    });
  }
});


describe('CSRF — production origin policy', () => {
  it('rejects a configured localhost origin in production', async () => {
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('CORS_ORIGIN', 'http://localhost:5173');

    const res = await probeLogout(
      csrfHeaders('http://localhost:5173')
    );

    expect(res.status).toBe(403);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe(
      'CSRF_ORIGIN_REJECTED'
    );
  });

  it('still accepts a non-loopback production origin', async () => {
    vi.stubEnv('APP_ENV', 'production');

    const res = await probeLogout(
      csrfHeaders(ALLOWED_AUTH_ORIGIN)
    );

    expect(res.status).toBe(401);
  });

  it('does not emit CORS permission for localhost in production', async () => {
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('CORS_ORIGIN', 'http://localhost:5173');

    const res = await app.request('/health', {
      headers: { Origin: 'http://localhost:5173' },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});

describe('CSRF — unsafe methods across the method set', () => {
  const unsafe: Array<{ method: string; origin?: string; status: number }> = [
    { method: 'POST', origin: DISALLOWED_ORIGIN, status: 403 },
    { method: 'PUT', origin: DISALLOWED_ORIGIN, status: 403 },
    { method: 'PATCH', origin: DISALLOWED_ORIGIN, status: 403 },
    { method: 'DELETE', origin: DISALLOWED_ORIGIN, status: 403 },
    { method: 'POST', status: 401 },
    { method: 'PUT', status: 404 },
    { method: 'PATCH', status: 404 },
    { method: 'DELETE', status: 404 },
    { method: 'PUT', origin: ALLOWED_ORIGIN, status: 404 },
    { method: 'PATCH', origin: ALLOWED_ORIGIN, status: 404 },
    { method: 'DELETE', origin: ALLOWED_ORIGIN, status: 404 },
  ];

  for (const c of unsafe) {
    it(`${c.method}${c.origin ? ` with ${c.origin === ALLOWED_ORIGIN ? 'allowed' : 'disallowed'} origin` : ' with no origin'} → ${c.status}`, async () => {
      const res = await app.request(
        '/api/v1/auth/logout',
        jsonInit(c.method, {}, csrfHeaders(c.origin))
      );
      expect(res.status).toBe(c.status);
    });
  }
});

describe('CSRF — rejected requests never reach downstream handlers', () => {
  it('a rejected login returns 403, not the validator 400', async () => {
    const res = await app.request(
      '/api/v1/auth/login',
      postJson({}, csrfHeaders(DISALLOWED_ORIGIN))
    );

    expect(res.status).toBe(403);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('CSRF_ORIGIN_REJECTED');
  });

  it('rejected logins do not consume the login rate-limit quota', async () => {
    for (let i = 0; i < 10; i++) {
      const rejected = await app.request(
        '/api/v1/auth/login',
        postJson({}, csrfHeaders(DISALLOWED_ORIGIN))
      );
      expect(rejected.status).toBe(403);
    }

    // If the ten rejections had reached loginLimiter, this request would be 429.
    const allowed = await app.request(
      '/api/v1/auth/login',
      postJson({}, { ...csrfHeaders(ALLOWED_ORIGIN), 'CF-Connecting-IP': uniqueIp() })
    );

    // 400 (not 429) proves the rejections never reached loginLimiter. The
    // validator result is rewritten to the sanitized contract.
    expect(allowed.status).toBe(400);
    const body = await readJson<{ error: { code: string } }>(allowed);
    expect(body.error.code).toBe('VALIDATION_FAILED');
  });
});

describe('CORS', () => {
  it('adds allow-origin, credentials and vary for an allowed origin', async () => {
    const res = await app.request('/health', {
      headers: { Origin: ALLOWED_ORIGIN },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    expect(res.headers.get('Access-Control-Expose-Headers')).toBe('Content-Length');
    expect(res.headers.get('Vary')).toContain('Origin');
  });

  it('grants the localhost:5174 dev fallback outside production', async () => {
    const res = await app.request('/health', {
      headers: { Origin: 'http://localhost:5174' },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(
      'http://localhost:5174'
    );
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true');
  });

  it('adds credentials even without an origin, but no allow-origin', async () => {
    const res = await app.request('/health');

    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    expect(res.headers.get('Vary')).toContain('Origin');
  });

  it('omits allow-origin for a disallowed origin while still executing the handler', async () => {
    const res = await app.request('/health', {
      headers: { Origin: DISALLOWED_ORIGIN },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(res.headers.get('Vary')).toContain('Origin');
  });

  it('matches the allowlist exactly: a trailing-slash origin gets no allow-origin header', async () => {
    // CORS compares the raw Origin string; CSRF normalizes a trailing slash.
    // The request still executes (CSRF is bypassed for GET) but browsers would
    // see no CORS grant — pinning the asymmetry as current behavior.
    const res = await app.request('/health', {
      headers: { Origin: `${ALLOWED_ORIGIN}/` },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('answers preflight for an allowed origin without reaching the handler', async () => {
    const res = await app.request('/api/v1/auth/login', {
      method: 'OPTIONS',
      headers: {
        Origin: ALLOWED_ORIGIN,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    });

    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
    expect(res.headers.get('Access-Control-Allow-Methods')).toBe(
      'GET,POST,PUT,PATCH,DELETE,OPTIONS'
    );
    expect(res.headers.get('Access-Control-Allow-Headers')).toBe(
      'Content-Type,Authorization'
    );
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    expect(res.headers.get('Access-Control-Max-Age')).toBe('600');
    expect(res.headers.get('Vary')).toContain('Origin');
  });

  it('answers a rejected preflight with 204 and no allow-origin, never the handler', async () => {
    const res = await app.request('/api/v1/auth/login', {
      method: 'OPTIONS',
      headers: {
        Origin: DISALLOWED_ORIGIN,
        'Access-Control-Request-Method': 'POST',
      },
    });

    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('short-circuits OPTIONS before routing: preflight to an unknown path is 204, not 404', async () => {
    const res = await app.request('/api/v1/no-such-route', {
      method: 'OPTIONS',
      headers: { Origin: ALLOWED_ORIGIN },
    });

    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
  });

  it('still applies session context when a later handler runs under an allowed origin', async () => {
    const res = await app.request('/api/v1/auth/me', {
      headers: { Origin: ALLOWED_ORIGIN, ...sessionHeaders() },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
  });

  it('logger still records preflight requests', async () => {
    await app.request('/health', {
      method: 'OPTIONS',
      headers: { Origin: ALLOWED_ORIGIN },
    });

    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('<-- OPTIONS /health'));
  });
});
