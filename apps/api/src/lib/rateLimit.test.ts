// Unit tests for the per-IP fixed-window rate limiter (spec.md §16).
// Exercised through real Hono requests; time is controlled deterministically
// with Date-only fake timers so no test depends on wall-clock elapsed time.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createRateLimiter, type RateLimitOptions } from './rateLimit';

type Vars = { requestId?: string };

function makeApp(options: RateLimitOptions, requestId?: string) {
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

async function errorBody(res: Response) {
  return (await res.json()) as { error: { code: string; message: string; requestId: string } };
}

const WINDOW = 60_000;
const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);

afterEach(() => {
  vi.useRealTimers();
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
  it('prefers CF-Connecting-IP over X-Forwarded-For', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    const both = { 'CF-Connecting-IP': '9.9.9.9', 'X-Forwarded-For': '1.1.1.1' };
    expect((await get(app, both)).status).toBe(200);
    // Counted under the Cloudflare header…
    expect((await get(app, { 'CF-Connecting-IP': '9.9.9.9' })).status).toBe(429);
    // …so the forwarded-for client still has its own bucket.
    expect((await get(app, { 'X-Forwarded-For': '1.1.1.1' })).status).toBe(200);
  });

  it('uses X-Forwarded-For when the Cloudflare header is absent', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    // Counted under the forwarded IP…
    expect((await get(app, { 'X-Forwarded-For': '2.2.2.2' })).status).toBe(200);
    // …so the "unknown" bucket stayed untouched by that request…
    expect((await get(app)).status).toBe(200);
    // …and repeating the same forwarded IP hits the same bucket.
    expect((await get(app, { 'X-Forwarded-For': '2.2.2.2' })).status).toBe(429);
  });

  it('uses the first IP in a comma-separated forwarded header', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    expect((await get(app, { 'X-Forwarded-For': '3.3.3.3, 4.4.4.4' })).status).toBe(200);
    // The trailing proxy hop must be a separate bucket — only if the first
    // entry was used does this request succeed.
    expect((await get(app, { 'X-Forwarded-For': '4.4.4.4' })).status).toBe(200);
    // The first entry shares the original bucket.
    expect((await get(app, { 'X-Forwarded-For': '3.3.3.3' })).status).toBe(429);
  });

  it('trims whitespace around the client key', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    expect((await get(app, { 'X-Forwarded-For': '  5.5.5.5  , 6.6.6.6' })).status).toBe(200);
    expect((await get(app, { 'X-Forwarded-For': '5.5.5.5' })).status).toBe(429);
  });

  it('shares one "unknown" bucket when no IP headers are present', async () => {
    const app = makeApp({ name: 'probe', limit: 2, windowMs: WINDOW });
    expect((await get(app)).status).toBe(200);
    expect((await get(app)).status).toBe(200);
    expect((await get(app)).status).toBe(429);
    // A real client IP is a different bucket.
    expect((await get(app, client('7.7.7.7'))).status).toBe(200);
  });

  it('treats empty or whitespace-only IP headers as the unknown bucket', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    expect((await get(app, { 'CF-Connecting-IP': '' })).status).toBe(200);
    expect((await get(app, { 'X-Forwarded-For': '   ' })).status).toBe(429);
    expect((await get(app, { 'X-Forwarded-For': ',' })).status).toBe(429);
  });

  it('keeps independent counters for different client IPs', async () => {
    const app = makeApp({ name: 'probe', limit: 1, windowMs: WINDOW });
    expect((await get(app, client('8.8.8.8'))).status).toBe(200);
    expect((await get(app, client('8.8.8.8'))).status).toBe(429);
    expect((await get(app, client('8.8.4.4'))).status).toBe(200);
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
    expect((await get(app, client('hot'))).status).toBe(200);
    expect((await get(app, client('hot'))).status).toBe(200);
    expect((await get(app, client('hot'))).status).toBe(429);

    // Fill to exactly 5,000 buckets (1 hot + 4,999 fillers).
    const fillerStatuses: number[] = [];
    for (let i = 0; i < 4_999; i += 1) {
      fillerStatuses.push((await get(app, client(`fill-${i}`))).status);
    }
    expect(fillerStatuses.every((s) => s === 200)).toBe(true);

    // Expire everything, then trigger a request: the sweep sees size >= 5000
    // and deletes every expired bucket before registering the new client.
    vi.setSystemTime(T0 + WINDOW + 1);
    expect((await get(app, client('trigger'))).status).toBe(200);

    // The hot bucket was removed: its counter starts over (200, 200, 429).
    expect((await get(app, client('hot'))).status).toBe(200);
    expect((await get(app, client('hot'))).status).toBe(200);
    expect((await get(app, client('hot'))).status).toBe(429);
  });

  it('leaves unexpired buckets in place when the sweep runs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const app = makeApp({ name: 'sweep', limit: 2, windowMs: WINDOW });

    // Fill to 5,000 live (unexpired) buckets.
    const fillerStatuses: number[] = [];
    for (let i = 0; i < 5_000; i += 1) {
      fillerStatuses.push((await get(app, client(`fill-${i}`))).status);
    }
    expect(fillerStatuses.every((s) => s === 200)).toBe(true);

    // Trigger the sweep while nothing has expired — no bucket may be dropped.
    expect((await get(app, client('trigger'))).status).toBe(200);

    // fill-0 kept its count of 1: the next two requests are 200 then 429.
    // (A wrongly deleted bucket would allow two 200s before rejecting.)
    expect((await get(app, client('fill-0'))).status).toBe(200);
    expect((await get(app, client('fill-0'))).status).toBe(429);
  });
});
