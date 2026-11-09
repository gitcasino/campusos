// Batch 5B — validation behavior through the registered application
// (src/index.ts). Real @hono/zod-validator + the global rewriter run for
// real; only the Better Auth and Neon boundaries are stubbed (preamble
// below). Login/register are the only JSON-validated endpoints reachable
// without a session, so they are the probes.
//
// PRODUCTION FINDING (pinned, deliberately not fixed): the validation-error
// envelope rewriter (index.ts) was written for zod v3's serialized shape
// (`{ success: false, error: { issues: [...] } }`). Under zod v4 the
// validator emits `{ success: false, error: { name: 'ZodError', message } }`
// where `message` is a JSON string of the issues — so `parsed.error.issues`
// is never present, the rewriter never rewrites, and clients receive the raw
// ZodError body (including issue metadata such as format patterns).
// Malformed JSON is handled separately by the global HTTPException(400)
// branch and returns the sanitized VALIDATION_FAILED envelope.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from './index';
import {
  ALLOWED_ORIGIN,
  UUID_V4,
  installTestEnv,
  postJson,
  resetBoundaryStubs,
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
vi.hoisted(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterAll(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  resetBoundaryStubs();
  vi.clearAllMocks();
});

type RawZodBody = {
  success: false;
  error: { name: string; message: string };
};

type ZodIssue = { path: Array<string | number>; message: string };

/** Login request that owns a private rate-limiter bucket. */
function login(body: unknown, headers: Record<string, string> = {}) {
  return app.request(
    '/api/v1/auth/login',
    postJson(body, { Origin: ALLOWED_ORIGIN, 'CF-Connecting-IP': uniqueIp(), ...headers })
  );
}

/** Issues embedded in zod v4's serialized ZodError.message string. */
function zodIssues(body: RawZodBody): ZodIssue[] {
  return JSON.parse(body.error.message) as ZodIssue[];
}

describe('validation failures (actual zod v4 behavior)', () => {
  it('returns 400 with the raw zod body carrying both issues', async () => {
    const res = await login({ email: 'not-an-email', password: 'short' });

    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toContain('application/json');

    const body = (await res.json()) as RawZodBody;
    expect(body).toEqual({
      success: false,
      error: { name: 'ZodError', message: expect.any(String) },
    });

    const issues = zodIssues(body).map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    }));
    expect(issues).toEqual([
      { path: 'email', message: 'Invalid email address' },
      { path: 'password', message: 'Password must be at least 8 characters' },
    ]);
  });

  it('reports every missing field with its path', async () => {
    const res = await login({});

    expect(res.status).toBe(400);
    const body = (await res.json()) as RawZodBody;
    expect(body.success).toBe(false);
    expect(body.error.name).toBe('ZodError');
    expect(zodIssues(body).map((issue) => issue.path.join('.'))).toEqual([
      'email',
      'password',
    ]);
  });

  it('rejects unknown keys on the strict register schema (client role injection)', async () => {
    const res = await app.request(
      '/api/v1/auth/register',
      postJson(
        {
          name: 'Valid Name',
          email: 'user@api.test',
          password: 'password123',
          role: 'admin',
        },
        { Origin: ALLOWED_ORIGIN, 'CF-Connecting-IP': uniqueIp() }
      )
    );

    expect(res.status).toBe(400);
    const body = (await res.json()) as RawZodBody;
    expect(body.success).toBe(false);
    expect(JSON.stringify(zodIssues(body))).toContain('role');
  });

  it('never emits the documented VALIDATION_FAILED contract (rewriter mismatch)', async () => {
    const res = await login({ email: 'x', password: 'y' });

    expect(res.status).toBe(400);
    const raw = JSON.stringify(await res.json());
    expect(raw).toContain('ZodError');
    expect(raw).not.toContain('VALIDATION_FAILED');
    expect(raw).not.toContain('requestId');
  });

  it('maps malformed JSON to the sanitized 400 validation envelope', async () => {
    // hono's validator throws HTTPException(400); the global onError handles
    // it through the shared validation contract rather than the 500 path.
    const res = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { Origin: ALLOWED_ORIGIN, 'content-type': 'application/json' },
      body: '{"email":',
    });

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toEqual({
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Malformed JSON in request body',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(JSON.stringify(body)).not.toContain('SyntaxError');
  });
});

describe('non-validation errors keep their envelopes', () => {
  it('401 UNAUTHENTICATED passes through untouched', async () => {
    const res = await app.request('/api/v1/auth/me');

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: {
        code: 'UNAUTHENTICATED',
        message: 'Authentication required',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
  });

  it('404 NOT_FOUND passes through untouched', async () => {
    const res = await app.request('/api/v1/missing-resource');

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'The requested resource was not found',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
  });
});
