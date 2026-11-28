import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import {
  AI_PROVIDER_TIMEOUT_MS,
  AiProviderTimeoutError,
  DATABASE_DEADLINES,
  isTimeoutError,
  REQUEST_DEADLINES,
  RequestTimeoutError,
  requestDeadlineMs,
  timeoutErrorResponse,
  timeoutKind,
} from './timeouts';

function responseFor(error: unknown) {
  const app = new Hono();
  app.get('/', (c) => timeoutErrorResponse(c, error) ?? c.text('not a timeout'));
  return app.request('/');
}

describe('timeout policy', () => {
  it('uses bounded deadline values with explicit path exceptions', () => {
    expect(AI_PROVIDER_TIMEOUT_MS).toBe(20_000);
    expect(DATABASE_DEADLINES).toEqual({ statementMs: 10_000, lockMs: 5_000 });
    expect(requestDeadlineMs('/health')).toBe(REQUEST_DEADLINES.healthMs);
    expect(requestDeadlineMs('/api/v1/internal/rate-limit-cleanup')).toBe(
      REQUEST_DEADLINES.rateLimitCleanupMs
    );
    expect(requestDeadlineMs('/api/v1/ai/assistant')).toBe(REQUEST_DEADLINES.aiAssistantMs);
    expect(requestDeadlineMs('/api/v1/people')).toBe(REQUEST_DEADLINES.defaultMs);
  });

  it('classifies deadline, abort, and database timeout errors', () => {
    expect(isTimeoutError(new RequestTimeoutError(30_000))).toBe(true);
    expect(isTimeoutError(new AiProviderTimeoutError())).toBe(true);
    expect(isTimeoutError(Object.assign(new Error('canceled'), { code: '57014' }))).toBe(true);
    expect(isTimeoutError(Object.assign(new Error('locked'), { code: '55P03' }))).toBe(true);
    expect(isTimeoutError(Object.assign(new Error('aborted'), { name: 'AbortError' }))).toBe(true);
    expect(isTimeoutError(new Error('ordinary failure'))).toBe(false);
  });

  it('maps timeout kinds to safe 504 responses', async () => {
    const request = await responseFor(new RequestTimeoutError(30_000));
    expect(request.status).toBe(504);
    expect(await request.json()).toEqual({
      error: {
        code: 'REQUEST_TIMEOUT',
        message: 'Request deadline exceeded',
        requestId: 'unknown',
      },
    });

    const provider = await responseFor(new AiProviderTimeoutError());
    const providerBody = (await provider.json()) as { error: { code: string } };
    expect(provider.status).toBe(504);
    expect(providerBody.error.code).toBe('AI_PROVIDER_TIMEOUT');

    const database = await responseFor(
      Object.assign(new Error('canceling statement due to statement timeout'), {
        code: '57014',
      })
    );
    const databaseBody = (await database.json()) as { error: { code: string } };
    expect(database.status).toBe(504);
    expect(databaseBody.error.code).toBe('DATABASE_TIMEOUT');
  });

  it('does not classify ordinary errors as timeouts', async () => {
    expect(timeoutKind(new Error('ordinary failure'))).toBe('request');
    const app = new Hono();
    app.get('/', (c) => timeoutErrorResponse(c, new Error('x')) ?? c.json({ ok: true }));
    const res = await app.request('/');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
});
