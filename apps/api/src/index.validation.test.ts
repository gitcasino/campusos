// Batch 5B — validation behavior through the registered application
// (src/index.ts). Real @hono/zod-validator + the global rewriter run for
// real; only the Better Auth and Neon boundaries are stubbed (preamble
// below). Login/register are JSON-validated endpoints reachable without a
// session; authenticated admin routes exercise query and path validation.
//
// The validation-error envelope rewriter accepts both zod v3's
// `{ success: false, error: { issues: [...] } }` shape and zod v4's
// serialized `{ name: 'ZodError', message: JSON.stringify(issues) }` shape.
// Clients receive only VALIDATION_FAILED, the first issue message, safe
// path/message details, and requestId — never a raw ZodError.
// Malformed JSON is handled separately by the global HTTPException(400)
// branch and returns the same sanitized VALIDATION_FAILED envelope.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from './index';
import {
  ALLOWED_ORIGIN,
  UUID_V4,
  installTestEnv,
  postJson,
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

type ValidationErrorBody = {
  error: {
    code: string;
    message: string;
    details?: Array<{ path: string; message: string }>;
    requestId: string;
  };
};

/** Login request that owns a private rate-limiter bucket. */
function login(body: unknown, headers: Record<string, string> = {}) {
  return app.request(
    '/api/v1/auth/login',
    postJson(body, { Origin: ALLOWED_ORIGIN, 'CF-Connecting-IP': uniqueIp(), ...headers })
  );
}

describe('sanitized validation failures (zod v4)', () => {
  it('rewrites the serialized ZodError into VALIDATION_FAILED', async () => {
    const res = await login({ email: 'not-an-email', password: 'short' });

    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toContain('application/json');

    const body = (await res.json()) as ValidationErrorBody;
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(body.error.message).toBe('Invalid email address');
    expect(body.error.details).toEqual([
      { path: 'email', message: 'Invalid email address' },
      { path: 'password', message: 'Password must be at least 8 characters' },
    ]);
    expect(body.error.requestId).toMatch(UUID_V4);

    const raw = JSON.stringify(body);
    expect(raw).not.toContain('ZodError');
    expect(raw).not.toContain('"code":"invalid_format"');
    expect(raw).not.toContain('"origin"');
  });

  it('reports every missing field with its path', async () => {
    const res = await login({});

    expect(res.status).toBe(400);
    const body = (await res.json()) as ValidationErrorBody;
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(body.error.details?.map((detail) => detail.path)).toEqual([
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
    const body = (await res.json()) as ValidationErrorBody;
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(body)).toContain('role');
    expect(JSON.stringify(body)).not.toContain('ZodError');
  });

  it('rewrites query validation failures', async () => {
    const res = await app.request('/api/v1/auth/sessions?userId=not-a-uuid', {
      headers: sessionHeaders({ role: 'admin' }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as ValidationErrorBody;
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(body.error.details?.map((detail) => detail.path)).toContain('userId');
    expect(JSON.stringify(body)).not.toContain('ZodError');
  });

  it('rewrites path-parameter validation failures', async () => {
    const res = await app.request('/api/v1/auth/my-sessions/not-a-uuid', {
      method: 'DELETE',
      headers: sessionHeaders(),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as ValidationErrorBody;
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(body.error.details?.map((detail) => detail.path)).toContain('id');
    expect(JSON.stringify(body)).not.toContain('ZodError');
  });

  it('maps malformed JSON to the sanitized 400 validation envelope', async () => {
    // hono's validator throws HTTPException(400); the global onError handles
    // it through the shared validation contract rather than the 500 path.
    const res = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: {
        Origin: ALLOWED_ORIGIN,
        'content-type': 'application/json',
        'CF-Connecting-IP': uniqueIp(),
      },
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
