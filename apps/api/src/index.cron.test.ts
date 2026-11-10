import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from './index';
import { RATE_LIMIT_CLEANUP_BATCH_SIZE } from './repositories/rateLimit';
import {
  getDbStub,
  installTestEnv,
  readJson,
  resetBoundaryStubs,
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
  const { getDbStub: getStub } = await import('./test/http');
  return {
    createDbClient: vi.fn(() => getStub()) as unknown as typeof import('./db/client').createDbClient,
  };
});

installTestEnv();

vi.hoisted(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

const PATH = '/api/v1/internal/rate-limit-cleanup';
const CRON_SECRET = 'test-cron-secret';

function cronHeaders(token = CRON_SECRET) {
  return { Authorization: `Bearer ${token}` };
}

function deleteCronSecret(): void {
  const runtime = (globalThis as {
    process?: { env: Record<string, string | undefined> };
  }).process;
  if (runtime) delete runtime.env.CRON_SECRET;
}

afterAll(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  deleteCronSecret();
  resetBoundaryStubs();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
  deleteCronSecret();
});

describe('rate-limit cleanup cron endpoint', () => {
  it('returns 404 when CRON_SECRET is not configured', async () => {
    const res = await app.request(PATH, { headers: cronHeaders() });

    expect(res.status).toBe(404);
    expect(getDbStub().execute).not.toHaveBeenCalled();
  });

  it('rejects a missing or incorrect bearer token', async () => {
    vi.stubEnv('CRON_SECRET', CRON_SECRET);

    const missing = await app.request(PATH);
    const incorrect = await app.request(PATH, {
      headers: cronHeaders('incorrect-secret'),
    });

    expect(missing.status).toBe(401);
    expect(incorrect.status).toBe(401);
    expect(getDbStub().execute).not.toHaveBeenCalled();
  });

  it('deletes expired counters for an authorized cron request', async () => {
    vi.stubEnv('CRON_SECRET', CRON_SECRET);
    getDbStub().execute.mockResolvedValueOnce([
      { key: 'auth-login:203.0.113.9' },
      { key: 'ai:203.0.113.10' },
    ]);

    const res = await app.request(PATH, { headers: cronHeaders() });

    expect(res.status).toBe(200);
    expect(await readJson<{ deleted: number }>(res)).toEqual({ deleted: 2 });
    expect(getDbStub().execute).toHaveBeenCalledTimes(1);
  });

  it('runs repeated bounded batches until the table is drained', async () => {
    vi.stubEnv('CRON_SECRET', CRON_SECRET);
    const fullBatch = Array.from(
      { length: RATE_LIMIT_CLEANUP_BATCH_SIZE },
      (_, index) => ({ key: `counter-${index}` })
    );
    getDbStub()
      .execute.mockResolvedValueOnce(fullBatch)
      .mockResolvedValueOnce([]);

    const res = await app.request(PATH, { headers: cronHeaders() });

    expect(res.status).toBe(200);
    expect(await readJson<{ deleted: number }>(res)).toEqual({
      deleted: RATE_LIMIT_CLEANUP_BATCH_SIZE,
    });
    expect(getDbStub().execute).toHaveBeenCalledTimes(2);
  });

  it('returns 503 without leaking the cron secret when cleanup fails', async () => {
    vi.stubEnv('CRON_SECRET', CRON_SECRET);
    getDbStub().execute.mockRejectedValueOnce(new Error('database unavailable'));

    const res = await app.request(PATH, { headers: cronHeaders() });
    const body = await readJson<{ error: { code: string } }>(res);

    expect(res.status).toBe(503);
    expect(body.error.code).toBe('RATE_LIMIT_CLEANUP_FAILED');
    expect(JSON.stringify(body)).not.toContain(CRON_SECRET);
  });

  it('does not initialize auth for the cron path', async () => {
    vi.stubEnv('CRON_SECRET', CRON_SECRET);
    const { createAuth } = await import('./auth/config');

    await app.request(PATH, { headers: cronHeaders() });

    expect(vi.mocked(createAuth)).not.toHaveBeenCalled();
  });
});
