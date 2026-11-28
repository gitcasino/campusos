import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hashPassword } from 'better-auth/crypto';

const state = vi.hoisted(() => ({
  user: [] as unknown[],
  session: [] as unknown[],
  account: [] as unknown[],
  verification: [] as unknown[],
}));
const counter = vi.hoisted(() => ({ sessionFindOne: 0 }));

vi.hoisted(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

vi.mock('@better-auth/drizzle-adapter', async () => {
  const { memoryAdapter } = await import('better-auth/adapters/memory');
  return {
    drizzleAdapter: () => {
      const createBaseAdapter = memoryAdapter(state) as unknown as (_options: unknown) => {
        findOne: (_input: { model: string; where: unknown[] }) => Promise<unknown>;
      };
      return (options: unknown) => {
        const base = createBaseAdapter(options);
        return {
          ...base,
          findOne: async (input: { model: string; where: unknown[] }) => {
            if (input.model === 'session') counter.sessionFindOne += 1;
            return base.findOne(input);
          },
        };
      };
    },
  };
});
vi.mock('../db/client', async () => {
  const { getDbStub } = await import('../test/http');
  return {
    createDbClient: vi.fn(() => getDbStub()) as unknown as typeof import('../db/client').createDbClient,
  };
});

import app from '../index';
import { createAuth } from './config';
import { getDbStub, installTestEnv, resetBoundaryStubs, TEST_ENV } from '../test/http';

installTestEnv();

const TEST_SECRET = 'test-secret-that-is-at-least-32-characters!';

function cookieHeaders(headers: Headers) {
  const cookies = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  return new Headers({ cookie: cookies.map((cookie) => cookie.split(';', 1)[0]).join('; ') });
}

async function provisionUser(email: string, role: 'admin' | 'student' = 'student') {
  const id = crypto.randomUUID();
  const now = new Date();
  state.user.push({
    id,
    name: `PERF ${role}`,
    email,
    emailVerified: true,
    role,
    createdAt: now,
    updatedAt: now,
  });
  state.account.push({
    id: crypto.randomUUID(),
    accountId: id,
    providerId: 'credential',
    userId: id,
    password: await hashPassword('s3cure-password'),
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

async function signIn(email: string) {
  const auth = createAuth(
    TEST_ENV.DATABASE_URL,
    TEST_SECRET,
    TEST_ENV.BETTER_AUTH_URL,
    [TEST_ENV.CORS_ORIGIN]
  );
  const result = await auth.api.signInEmail({
    body: { email, password: 's3cure-password' },
    headers: new Headers(),
    returnHeaders: true,
  });
  return cookieHeaders(result.headers!);
}

beforeEach(() => {
  state.user.length = 0;
  state.session.length = 0;
  state.account.length = 0;
  state.verification.length = 0;
  counter.sessionFindOne = 0;
  resetBoundaryStubs();
  vi.clearAllMocks();
});

describe('PERF-03 request-scoped session storage reuse', () => {
  it('counts session adapter lookups for authenticated auth and non-auth paths', async () => {
    const userId = await provisionUser('session-count@campusos.test');
    const headers = await signIn('session-count@campusos.test');
    counter.sessionFindOne = 0;

    const me = await app.request('/api/v1/auth/me', { headers });
    expect(me.status).toBe(200);
    const meBody = (await me.json()) as { user: { id: string } };
    expect(meBody.user.id).toBe(userId);
    const meQueries = counter.sessionFindOne;

    counter.sessionFindOne = 0;
    await app.request('/api/v1/people/profile', { headers });
    const profileQueries = counter.sessionFindOne;

    counter.sessionFindOne = 0;
    await app.request('/health');
    const healthQueries = counter.sessionFindOne;

    expect({ meQueries, profileQueries, healthQueries }).toEqual({
      meQueries: 1,
      profileQueries: 1,
      healthQueries: 0,
    });
  });

  it('keeps separate users isolated across consecutive requests', async () => {
    const firstId = await provisionUser('first@campusos.test', 'student');
    const secondId = await provisionUser('second@campusos.test', 'admin');
    const firstHeaders = await signIn('first@campusos.test');
    const secondHeaders = await signIn('second@campusos.test');
    counter.sessionFindOne = 0;

    const first = await app.request('/api/v1/auth/me', { headers: firstHeaders });
    const second = await app.request('/api/v1/auth/me', { headers: secondHeaders });
    const bodies = await Promise.all([first.json(), second.json()]) as Array<{
      user: { id: string };
    }>;

    expect(bodies[0].user.id).toBe(firstId);
    expect(bodies[1].user.id).toBe(secondId);
    expect(counter.sessionFindOne).toBe(2);
  });

  it('rejects expired and revoked sessions', async () => {
    await provisionUser('expired@campusos.test');
    const headers = await signIn('expired@campusos.test');
    const sessionRow = state.session[0] as { expiresAt: Date | string };
    sessionRow.expiresAt = new Date(Date.now() - 1000);
    counter.sessionFindOne = 0;

    const expired = await app.request('/api/v1/auth/me', { headers });
    expect(expired.status).toBe(401);

    await provisionUser('revoked@campusos.test');
    const revokedHeaders = await signIn('revoked@campusos.test');
    state.session.length = 0;
    const revoked = await app.request('/api/v1/auth/me', { headers: revokedHeaders });
    expect(revoked.status).toBe(401);
  });

  it('does not let a disabled account reach a protected route', async () => {
    await provisionUser('disabled@campusos.test');
    const headers = await signIn('disabled@campusos.test');
    getDbStub().select.mockImplementationOnce((() => ({
      from: () => ({ where: () => ({ limit: async () => [{ disabledAt: new Date() }] }) }),
    })) as never);

    const res = await app.request('/api/v1/people/profile', { headers });
    const body = await res.json();
    expect({ status: res.status, body }).toEqual({
      status: 403,
      body: {
        error: {
          code: 'ACCOUNT_DISABLED',
          message: 'This account has been disabled. Contact an administrator.',
          requestId: expect.any(String),
        },
      },
    });
  });
});
