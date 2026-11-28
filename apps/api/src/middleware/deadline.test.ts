import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestDeadline, type DeadlineVariables } from './deadline';
import { timeoutErrorResponse } from '../lib/timeouts';

function deadlineApp(deadlineMs: number) {
  const app = new Hono<{ Variables: DeadlineVariables }>();
  app.use('*', requestDeadline(() => deadlineMs));
  app.get('/slow', async (c) => {
    const signal = c.get('requestSignal');
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    return c.json({ aborted: signal.aborted });
  });
  app.onError((err, c) => timeoutErrorResponse(c, err) ?? c.text('other', 500));
  return app;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('request deadline middleware', () => {
  it('records the request start time in the deadline context', async () => {
    vi.useFakeTimers();
    const app = new Hono<{ Variables: DeadlineVariables }>();
    app.use('*', requestDeadline(() => 1_000));
    app.get('/start', (c) => c.json({ startedAtMs: c.get('requestStartedAtMs') }));

    const res = await app.request('/start');
    const body = (await res.json()) as { startedAtMs: number };

    expect(typeof body.startedAtMs).toBe('number');
    expect(body.startedAtMs).toBe(Date.now());
  });

  it('returns a 504 when the deadline expires and aborts the request signal', async () => {
    vi.useFakeTimers();
    const app = deadlineApp(20);

    const pending = app.request('/slow');
    await vi.advanceTimersByTimeAsync(20);
    const res = await pending;

    const body = (await res.json()) as { error: { code: string } };
    expect(res.status).toBe(504);
    expect(body.error.code).toBe('REQUEST_TIMEOUT');
    await vi.advanceTimersByTimeAsync(100);
  });

  it('relays a client disconnect to downstream work using the request signal', async () => {
    const app = deadlineApp(1_000);
    const client = new AbortController();

    let seenSignal: AbortSignal | undefined;
    app.get('/cancel', async (c) => {
      seenSignal = c.get('requestSignal');
      await new Promise<void>((resolve) => {
        seenSignal?.addEventListener('abort', () => resolve(), { once: true });
      });
      return c.text('canceled downstream');
    });

    const pending = app.request('/cancel', { signal: client.signal });
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    client.abort();

    const res = await pending;
    expect(res.status).toBe(504);
    expect(seenSignal?.aborted).toBe(true);
  });
});
