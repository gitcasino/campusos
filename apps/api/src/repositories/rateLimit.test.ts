// Repository tests for the shared rate-limit counter. Keeps real Drizzle in
// the loop so the atomic upsert and bound parameters are asserted.

import { describe, expect, it } from 'vitest';
import {
  cleanupExpiredRateLimitCounters,
  incrementRateLimitCounter,
  RATE_LIMIT_CLEANUP_BATCH_SIZE,
} from './rateLimit';
import { createRecordingDb, oneRow } from './recordingClient';

const isoDate = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe('incrementRateLimitCounter', () => {
  const now = new Date('2026-01-01T12:00:00.000Z');
  const resetAt = new Date('2026-01-01T12:15:00.000Z');

  it('atomically inserts or increments the endpoint/client bucket', async () => {
    const { db, queries } = createRecordingDb([[oneRow(2, resetAt)]]);

    const state = await incrementRateLimitCounter(db, 'auth-login:203.0.113.9', now, resetAt);

    expect(state).toEqual({ count: 2, resetAt });
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('insert into "rate_limit_counter"');
    expect(queries[0].sql).toContain('on conflict ("key") do update');
    expect(queries[0].sql).toContain(
      'case when "rate_limit_counter"."reset_at" <= $4 then 1 else "rate_limit_counter"."count" + 1 end'
    );
    expect(queries[0].sql).toContain(
      'case when "rate_limit_counter"."reset_at" <= $5 then $6 else "rate_limit_counter"."reset_at" end'
    );
    expect(queries[0].params).toEqual([
      'auth-login:203.0.113.9',
      1,
      expect.stringMatching(isoDate),
      now,
      now,
      resetAt,
    ]);
  });
});

describe('cleanupExpiredRateLimitCounters', () => {
  const now = new Date('2026-01-01T12:00:00.000Z');

  it('deletes only expired counters in bounded batches', async () => {
    const { db, queries } = createRecordingDb([[oneRow('auth-login:203.0.113.9')]]);

    const deleted = await cleanupExpiredRateLimitCounters(db, now, 100);

    expect(deleted).toBe(1);
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('DELETE FROM "rate_limit_counter"');
    expect(queries[0].sql).toContain('WHERE "reset_at" <=');
    expect(queries[0].sql).toContain('ORDER BY "reset_at" ASC');
    expect(queries[0].sql).toContain('LIMIT');
    expect(queries[0].sql).toContain('RETURNING "key"');
    expect(queries[0].params).toEqual([now, 100, now]);
  });

  it('uses the configured bounded batch size by default', async () => {
    const { db, queries } = createRecordingDb([[]]);

    await expect(cleanupExpiredRateLimitCounters(db, now)).resolves.toBe(0);

    expect(queries[0].sql).toContain('LIMIT');
    expect(queries[0].params).toEqual([now, RATE_LIMIT_CLEANUP_BATCH_SIZE, now]);
  });

  it('can be repeated safely for the same expiry boundary', async () => {
    const first = createRecordingDb([[oneRow('auth-login:203.0.113.9')]]);
    const second = createRecordingDb([[]]);

    await expect(cleanupExpiredRateLimitCounters(first.db, now, 100)).resolves.toBe(1);
    await expect(cleanupExpiredRateLimitCounters(second.db, now, 100)).resolves.toBe(0);
  });

  it('rechecks reset_at during deletion so a concurrently refreshed counter is preserved', async () => {
    const { db, queries } = createRecordingDb([[]]);

    await cleanupExpiredRateLimitCounters(db, now, 100);

    expect(queries[0].sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(queries[0].sql).toContain('AND "reset_at" <=');
  });

  it('propagates cleanup failures without disabling the request-time rate limiter', async () => {
    const { db } = createRecordingDb([new Error('cleanup unavailable')]);

    await expect(cleanupExpiredRateLimitCounters(db, now, 100)).rejects.toThrow('Failed query');
  });
});
