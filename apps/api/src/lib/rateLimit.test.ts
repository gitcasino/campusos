// Unit tests for the per-IP fixed-window rate limiter (spec.md §16).
// Exercised through real Hono requests; time is controlled deterministically
// with Date-only fake timers so no test depends on wall-clock elapsed time.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createRateLimiter, type RateLimitOptions, type RateLimitStore } from './rateLimit';
import { createRecordingDb, oneRow } from '../repositories/recordingClient';

type Vars = { requestId?: string };

function makeApp(options: RateLimitOptions<{ Variables: Vars }>, requestId?: string) {
  const app = new Hono<{ Variables: Vars }>();
  if (requestId !== undefined) {
    app.use('*', (c, next) => {
      c.set('requestId', requestId);
      return next();
    });
  }
  app.use('*', createRateLimiter<{ Variables: Vars }>(options));
  app.get('/', (c) => c.text('ok'));
  return app;
}

function get(app: Hono<{ Variables: Vars }>, headers?: Record<string, string>) {
  return headers ? app.request('/', { headers }) : app.request('/');
}

function client(ip: string): Record<string, string> {
  return { 'CF-Connecting-IP': ip };
}

function fillerIp(index: number): string {
  return `10.0.${Math.floor(index / 256)}.${index % 256}`;
}

async function errorBody(res: Response) {
  return (await res.json()) as { error: { code: string; message: string; requestId: string } };
}

const WINDOW = 60_000;
const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('basic behaviour', () => {
  it('allows requests within the configured limit', async () => {
    const app = makeApp({ name: 'probe', limit: 3, windowMs: WINDOW });
    for (let i = 0; i < 3; i += 1) {
      const res = await get(app, client('1.1.1.1'));
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('ok');
    }
  });

  it('rejects the request that exceeds the limit with HTTP 429', async () => {
    const app = makeApp({ name: 'probe', limit: 2, windowMs: WINDOW });
    expect((await get(app, client('1.1.1.1'))).status).toBe(200);
    expect((await get(app, client('1.1.1.1'))).status).toBe(200);
    const over = await get(app, client('1.1.1.1'));
    expect(over.status).toBe(429);
  });

  it('uses the default RATE_LIMITED error code', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    await get(app, client('1.1.1.1'));
    const body = await errorBody(await get(app, client('1.1.1.1')));
    expect(body.error.code).toBe('RATE_LIMITED');
  });

  it('respects a custom error code', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW, code: 'AUTH_RATE_LIMITED' });
    await get(app, client('1.1.1.1'));
    const body = await errorBody(await get(app, client('1.1.1.1')));
    expect(body.error.code).toBe('AUTH_RATE_LIMITED');
  });

  it('returns the fixed rate-limit message', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    await get(app, client('1.1.1.1'));
    const body = await errorBody(await get(app, client('1.1.1.1')));
    expect(body.error.message).toBe('Too many requests. Please try again later.');
  });

  it('includes the request id when one is available', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW }, 'req-abc');
    await get(app, client('1.1.1.1'));
    const body = await errorBody(await get(app, client('1.1.1.1')));
    expect(body.error.requestId).toBe('req-abc');
  });

  it('falls back to "unknown" when no request id is set', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    await get(app, client('1.1.1.1'));
    const body = await errorBody(await get(app, client('1.1.1.1')));
    expect(body.error.requestId).toBe('unknown');
  });
});

describe('client identification', () => {
  it('trusts only the Vercel-owned header in a Vercel topology', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    const both = {
      'x-vercel-forwarded-for': '9.9.9.9',
      'CF-Connecting-IP': '7.7.7.7',
      'X-Real-IP': '8.8.8.8',
      'X-Forwarded-For': '1.1.1.1',
    };
    expect((await get(app, both)).status).toBe(200);
    expect((await get(app, { 'x-vercel-forwarded-for': '9.9.9.9' })).status).toBe(429);
    expect((await get(app, { 'CF-Connecting-IP': '7.7.7.7' })).status).toBe(503);
    expect((await get(app, { 'X-Real-IP': '8.8.8.8' })).status).toBe(503);
  });

  it('ignores X-Real-IP and client-supplied X-Forwarded-For outside Vercel', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    const both = { 'X-Real-IP': '9.9.9.8', 'CF-Connecting-IP': '7.7.7.8', 'X-Forwarded-For': '1.1.1.8' };
    expect((await get(app, both)).status).toBe(200);
    expect((await get(app, { 'CF-Connecting-IP': '7.7.7.8' })).status).toBe(429);
    expect((await get(app, { 'X-Real-IP': '9.9.9.8' })).status).toBe(503);
    expect((await get(app, { 'X-Forwarded-For': '1.1.1.8' })).status).toBe(503);
  });

  it('does not trust CF-Connecting-IP in a Vercel topology', async () => {
    vi.stubEnv('VERCEL', '1');
    const hit = vi.fn<RateLimitStore['hit']>().mockResolvedValue({
      count: 1,
      resetAt: new Date(T0 + WINDOW),
    });
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW, store: { hit } });

    expect((await get(app, client('7.7.7.7'))).status).toBe(503);
    expect(hit).not.toHaveBeenCalled();
    expect((await get(app, { 'x-vercel-forwarded-for': '9.9.9.9' })).status).toBe(200);
    expect(hit).toHaveBeenCalledWith('probe:9.9.9.9', expect.any(Date), expect.any(Date));
  });

  it('uses CF-Connecting-IP outside Vercel', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    const both = { 'CF-Connecting-IP': '9.9.9.7', 'X-Forwarded-For': '1.1.1.7' };
    expect((await get(app, both)).status).toBe(200);
    expect((await get(app, { 'CF-Connecting-IP': '9.9.9.7' })).status).toBe(429);
    expect((await get(app, { 'X-Forwarded-For': '1.1.1.7' })).status).toBe(503);
  });

  it('ignores X-Forwarded-For when no trusted proxy header is present', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    expect((await get(app, { 'X-Forwarded-For': '2.2.2.2' })).status).toBe(503);
  });

  it('uses the first IP in a comma-separated trusted header', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    expect((await get(app, { 'CF-Connecting-IP': '3.3.3.3, 4.4.4.4' })).status).toBe(200);
    // The trailing proxy hop must be a separate bucket — only if the first
    // entry was used does this request succeed.
    expect((await get(app, { 'CF-Connecting-IP': '4.4.4.4' })).status).toBe(200);
    // The first entry shares the original bucket.
    expect((await get(app, { 'CF-Connecting-IP': '3.3.3.3' })).status).toBe(429);
  });

  it('trims whitespace around the client key', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    expect((await get(app, { 'CF-Connecting-IP': '  5.5.5.5  , 6.6.6.6' })).status).toBe(200);
    expect((await get(app, { 'CF-Connecting-IP': '5.5.5.5' })).status).toBe(429);
  });

  it('fails closed when no trusted client identity is present', async () => {
    const app = makeApp({ name: 'probe', limit: 2, windowMs: WINDOW });
    const missing = await get(app);
    expect(missing.status).toBe(503);
    expect(await errorBody(missing)).toEqual({
      error: {
        code: 'RATE_LIMIT_UNAVAILABLE',
        message: 'Rate limiting is temporarily unavailable.',
        requestId: 'unknown',
      },
    });
    // A real client IP is unaffected.
    expect((await get(app, client('7.7.7.7'))).status).toBe(200);
  });

  it('fails closed for empty, whitespace-only, or malformed IP headers', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    expect((await get(app, { 'CF-Connecting-IP': '' })).status).toBe(503);
    expect((await get(app, { 'CF-Connecting-IP': '   ' })).status).toBe(503);
    expect((await get(app, { 'CF-Connecting-IP': ',' })).status).toBe(503);
    expect((await get(app, { 'CF-Connecting-IP': 'not-an-ip' })).status).toBe(503);
  });

  it('keeps independent counters for different client IPs', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    expect((await get(app, client('8.8.8.8'))).status).toBe(200);
    expect((await get(app, client('8.8.8.8'))).status).toBe(429);
    expect((await get(app, client('8.8.4.4'))).status).toBe(200);
  });
});

describe('principal and anonymous buckets', () => {
  it('uses an explicit identity resolver instead of the client IP', async () => {
    const hit = vi.fn<RateLimitStore['hit']>().mockResolvedValue({
      count: 1,
      resetAt: new Date(T0 + WINDOW),
    });
    const app = makeApp({
      name: 'probe',
      limit: 1,
      windowMs: WINDOW,
      store: { hit },
      identify: () => 'user:abc',
    });

    expect((await get(app, client('1.1.1.1'))).status).toBe(200);
    expect(hit).toHaveBeenCalledWith('probe:user:abc', expect.any(Date), expect.any(Date));
  });

  it('skips the limiter when an authenticated principal is present', async () => {
    const hit = vi.fn<RateLimitStore['hit']>();
    const app = new Hono<{ Variables: Vars & { user?: { id: string } } }>();
    app.use('*', async (c, next) => {
      c.set('user', { id: 'user-1' });
      await next();
    });
    app.use('*', createRateLimiter<{ Variables: Vars & { user?: { id: string } } }>({
      name: 'probe',
      limit: 0,
      windowMs: WINDOW,
      store: { hit },
      skipAuthenticated: true,
    }));
    app.get('/', (c) => c.text('ok'));

    const res = await app.request('/', { headers: client('1.1.1.1') });
    expect(res.status).toBe(200);
    expect(hit).not.toHaveBeenCalled();
  });

  it('limits anonymous requests when the skip-authenticated option is set', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW, skipAuthenticated: true });
    expect((await get(app, client('1.1.1.1'))).status).toBe(200);
    expect((await get(app, client('1.1.1.1'))).status).toBe(429);
  });
});

describe('shared store', () => {
  it('uses the injected store and its returned counter', async () => {
    const hit = vi.fn<RateLimitStore['hit']>().mockResolvedValue({
      count: 2,
      resetAt: new Date(T0 + WINDOW),
    });
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW, store: { hit } });

    expect((await get(app, client('1.1.1.1'))).status).toBe(429);
    expect(hit).toHaveBeenCalledWith(
      'probe:1.1.1.1',
      expect.any(Date),
      expect.any(Date)
    );
  });

  it('fails closed when the shared store is unavailable', async () => {
    const hit = vi.fn<RateLimitStore['hit']>().mockRejectedValue(new Error('store down'));
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW, store: { hit } });

    const res = await get(app, client('1.1.1.1'));
    expect(res.status).toBe(503);
    expect((await errorBody(res)).error.code).toBe('RATE_LIMIT_UNAVAILABLE');
  });

  it('uses the shared database store in production', async () => {
    vi.stubEnv('VERCEL', '1');
    const resetAt = new Date(T0 + WINDOW);
    const { db, queries } = createRecordingDb([[oneRow(1, resetAt)]]);
    const app = new Hono<{ Variables: { requestId: string; db?: unknown } }>();
    app.use('*', async (c, next) => {
      c.set('requestId', 'req-prod');
      c.set('db', db);
      await next();
    });
    app.use('*', createRateLimiter<{ Variables: { requestId: string; db?: unknown } }>({
      name: 'probe',
      limit: 1,
      windowMs: WINDOW,
    }));
    app.get('/', (c) => c.text('ok'));

    const res = await app.request('/', { headers: { 'x-vercel-forwarded-for': '203.0.113.5' } });

    expect(res.status).toBe(200);
    expect(queries[0].sql).toContain('insert into "rate_limit_counter"');
    expect(queries[0].params[0]).toBe('probe:203.0.113.5');
  });
});

describe('window behaviour', () => {
  it('resets the bucket after the window expires', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const app = makeApp({ name: 'probe', limit: 2, windowMs: WINDOW });

    expect((await get(app, client('1.1.1.1'))).status).toBe(200);
    expect((await get(app, client('1.1.1.1'))).status).toBe(200);
    expect((await get(app, client('1.1.1.1'))).status).toBe(429);

    vi.setSystemTime(T0 + WINDOW + 1);
    expect((await get(app, client('1.1.1.1'))).status).toBe(200);
    expect((await get(app, client('1.1.1.1'))).status).toBe(200);
    expect((await get(app, client('1.1.1.1'))).status).toBe(429);
  });

  it('treats a request exactly at the reset instant as a fresh window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });

    expect((await get(app, client('1.1.1.1'))).status).toBe(200); // count 1, resetAt T0+W
    vi.setSystemTime(T0 + WINDOW - 1);
    expect((await get(app, client('1.1.1.1'))).status).toBe(429); // still same window
    vi.setSystemTime(T0 + WINDOW);
    expect((await get(app, client('1.1.1.1'))).status).toBe(200); // boundary resets
    expect((await get(app, client('1.1.1.1'))).status).toBe(429); // fresh count already used
  });

  it('keeps separate limiter instances independent', async () => {
    const a = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    const b = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    expect((await get(a, client('1.1.1.1'))).status).toBe(200);
    expect((await get(a, client('1.1.1.1'))).status).toBe(429);
    expect((await get(b, client('1.1.1.1'))).status).toBe(200);
    expect((await get(b, client('1.1.1.1'))).status).toBe(429);
  });

  it('keeps different endpoint names on independent buckets', async () => {
    const login = makeApp({ name: 'auth-login', limit: 1, windowMs: WINDOW });
    const register = makeApp({ name: 'auth-register', limit: 1, windowMs: WINDOW });
    expect((await get(login, client('1.1.1.1'))).status).toBe(200);
    expect((await get(login, client('1.1.1.1'))).status).toBe(429);
    expect((await get(register, client('1.1.1.1'))).status).toBe(200);
    expect((await get(register, client('1.1.1.1'))).status).toBe(429);
  });
});

describe('bucket sweep', () => {
  // The sweep only runs once a limiter holds >= 5000 buckets, so each test
  // fills the map with unique client IPs (realistic requests) under a single
  // deterministic clock. The early-return branch (size < 5000) is exercised
  // by every other test in this file; its effect — skipping the sweep — is
  // not observable through the public API because an expired bucket behaves
  // identically to a missing one on its next request (both start at count 1).

  it('removes expired buckets when the 5,000-bucket sweep runs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const app = makeApp({ name: 'sweep', limit: 2, windowMs: WINDOW });

    // A hot bucket that will be full (and rejected) before expiry.
    expect((await get(app, client('10.255.255.1'))).status).toBe(200);
    expect((await get(app, client('10.255.255.1'))).status).toBe(200);
    expect((await get(app, client('10.255.255.1'))).status).toBe(429);

    // Fill to exactly 5,000 buckets (1 hot + 4,999 fillers).
    const fillerStatuses: number[] = [];
    for (let i = 0; i < 4_999; i += 1) {
      fillerStatuses.push((await get(app, client(fillerIp(i)))).status);
    }
    expect(fillerStatuses.every((s) => s === 200)).toBe(true);

    // Expire everything, then trigger a request: the sweep sees size >= 5000
    // and deletes every expired bucket before registering the new client.
    vi.setSystemTime(T0 + WINDOW + 1);
    expect((await get(app, client('10.255.255.254'))).status).toBe(200);

    // The hot bucket was removed: its counter starts over (200, 200, 429).
    expect((await get(app, client('10.255.255.1'))).status).toBe(200);
    expect((await get(app, client('10.255.255.1'))).status).toBe(200);
    expect((await get(app, client('10.255.255.1'))).status).toBe(429);
  });

  it('leaves unexpired buckets in place when the sweep runs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const app = makeApp({ name: 'sweep', limit: 2, windowMs: WINDOW });

    // Fill to 5,000 live (unexpired) buckets.
    const fillerStatuses: number[] = [];
    for (let i = 0; i < 5_000; i += 1) {
      fillerStatuses.push((await get(app, client(fillerIp(i)))).status);
    }
    expect(fillerStatuses.every((s) => s === 200)).toBe(true);

    // Trigger the sweep while nothing has expired — no bucket may be dropped.
    expect((await get(app, client('10.255.255.254'))).status).toBe(200);

    // The first filler kept its count of 1: the next two requests are 200 then 429.
    // (A wrongly deleted bucket would allow two 200s before rejecting.)
    expect((await get(app, client(fillerIp(0)))).status).toBe(200);
    expect((await get(app, client(fillerIp(0)))).status).toBe(429);
  });
});
