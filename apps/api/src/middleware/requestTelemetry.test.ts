import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestDeadline, type DeadlineVariables } from './deadline';
import {
  requestTelemetry,
  requestTelemetryCounts,
} from './requestTelemetry';
import { timeoutErrorResponse } from '../lib/timeouts';
import { UUID_V4 } from '../test/http';

type Env = { Variables: DeadlineVariables };

function telemetryApp(deadlineMs = 1_000) {
  const app = new Hono<Env>();
  app.use('*', requestDeadline(() => deadlineMs));
  app.use('*', requestTelemetry());

  app.get('/work/:id', (c) => c.json({ ok: true }));
  app.get('/fail', () => {
    throw Object.assign(new Error('boom-internal'), {
      code: 'CUSTOM_ERROR',
    });
  });
  app.get('/slow', async (c) => {
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    return c.json({ ok: true });
  });
  app.get('/cancel', async (c) => {
    const signal = c.get('requestSignal');
    await new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
    return c.text('canceled');
  });

  app.onError((err, c) => {
    return (
      timeoutErrorResponse(c, err) ??
      c.json(
        {
          error: {
            code: 'INTERNAL_SERVER_ERROR',
            requestId: c.get('requestId'),
          },
        },
        500
      )
    );
  });
  return app;
}

function parseCompletedCalls(): Array<Record<string, unknown>> {
  const calls = logSpy.mock.calls as Array<unknown[]>;
  return calls
    .map((call: unknown[]) => String(call[0]))
    .filter((line: string) => line.includes('"event":"request.completed"'))
    .map((line: string) => JSON.parse(line) as Record<string, unknown>);
}

let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('request telemetry middleware', () => {
  it('emits a safe completion record and sets the generated request id', async () => {
    const app = telemetryApp();

    const res = await app.request('/work/secret-id?secret=top-secret', {
      headers: {
        'X-Request-Id': 'attacker-supplied',
        Authorization: 'Bearer abc.def.ghi',
        Cookie: 'session=stolen-cookie',
      },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Request-Id')).toMatch(UUID_V4);
    expect(res.headers.get('X-Request-Id')).not.toBe('attacker-supplied');

    const records = parseCompletedCalls();
    expect(records).toHaveLength(1);
    const record = records[0];
    expect(record).toMatchObject({
      method: 'GET',
      route: '/work/:id',
      status: 200,
      outcome: 'success',
      deadlineMs: 1_000,
      aborted: false,
    });
    expect(record.requestId).toBe(res.headers.get('X-Request-Id'));
    expect(typeof record.durationMs).toBe('number');
    expect(typeof record.deadlineUtilization).toBe('number');
    expect(typeof record.activeRequests).toBe('number');
    expect(typeof record.peakActiveRequests).toBe('number');

    const raw = JSON.stringify(record);
    expect(raw).not.toContain('top-secret');
    expect(raw).not.toContain('secret-id');
    expect(raw).not.toContain('abc.def.ghi');
    expect(raw).not.toContain('stolen-cookie');
    expect(raw).not.toContain('attacker-supplied');

    expect(requestTelemetryCounts()).toEqual({
      activeRequests: 0,
      peakActiveRequests: 1,
    });
  });

  it('records error codes from handled failures while keeping a request id', async () => {
    const app = telemetryApp();

    const res = await app.request('/fail');

    expect(res.status).toBe(500);
    expect(res.headers.get('X-Request-Id')).toMatch(UUID_V4);
    const record = parseCompletedCalls()[0];
    expect(record).toMatchObject({
      route: '/fail',
      status: 500,
      outcome: 'server_error',
      errorCode: 'CUSTOM_ERROR',
      aborted: false,
    });
    expect(requestTelemetryCounts().activeRequests).toBe(0);
  });

  it('records a timeout and releases the active-request counter', async () => {
    vi.useFakeTimers();
    const app = telemetryApp(20);

    const pending = app.request('/slow');
    await vi.advanceTimersByTimeAsync(20);
    const res = await pending;

    expect(res.status).toBe(504);
    const record = parseCompletedCalls()[0];
    expect(record).toMatchObject({
      route: '/slow',
      status: 504,
      outcome: 'timeout',
      errorCode: 'REQUEST_TIMEOUT',
      aborted: true,
    });
    expect(requestTelemetryCounts().activeRequests).toBe(0);

    await vi.advanceTimersByTimeAsync(100);
  });

  it('records a client disconnect separately from a deadline timeout', async () => {
    const app = telemetryApp(1_000);
    const client = new AbortController();

    const pending = app.request('/cancel', { signal: client.signal });
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    client.abort();
    await pending;

    const record = parseCompletedCalls()[0];
    expect(record).toMatchObject({
      status: 504,
      outcome: 'client_disconnect',
      errorCode: 'REQUEST_TIMEOUT',
      aborted: true,
    });
    expect(requestTelemetryCounts().activeRequests).toBe(0);
  });
});
