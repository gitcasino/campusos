import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

vi.mock('../auth/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../auth/config')>();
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

import app from '../index';
import {
  getAuthStub,
  installTestEnv,
  resetBoundaryStubs,
  sessionHeaders,
  uniqueIp,
} from '../test/http';

installTestEnv();

beforeEach(() => {
  resetBoundaryStubs();
  vi.clearAllMocks();
});

describe('PERF-03 request-scoped session reuse', () => {
  it('counts getSession invocations on representative authenticated paths', async () => {
    const me = await app.request('/api/v1/auth/me', { headers: sessionHeaders() });
    expect(me.status).toBe(200);
    const meCount = vi.mocked(getAuthStub().api.getSession).mock.calls.length;

    resetBoundaryStubs();
    await app.request('/api/v1/people/profile', { headers: sessionHeaders() });
    const profileCount = vi.mocked(getAuthStub().api.getSession).mock.calls.length;

    resetBoundaryStubs();
    const health = await app.request('/health');
    expect(health.status).toBe(200);
    const healthCount = vi.mocked(getAuthStub().api.getSession).mock.calls.length;

    expect({ meCount, profileCount, healthCount }).toEqual({
      meCount: 1,
      profileCount: 1,
      healthCount: 0,
    });
  });

  it('counts getSession invocations on an AI assistant request', async () => {
    await app.request('/api/v1/ai/assistant', {
      method: 'POST',
      headers: {
        ...sessionHeaders({ role: 'student' }),
        'content-type': 'application/json',
        'cf-connecting-ip': uniqueIp(),
      },
      body: JSON.stringify({ question: 'hello' }),
    });
    expect(vi.mocked(getAuthStub().api.getSession).mock.calls.length).toBe(1);
  });
});
