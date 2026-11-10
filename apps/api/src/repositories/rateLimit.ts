// Repository layer: shared fixed-window rate-limit counters.

import { sql } from 'drizzle-orm';
import { rateLimitCounter } from '@campusos/db';
import type { Database } from '../db/client';

export interface RateLimitCounterState {
  count: number;
  resetAt: Date;
}

export const RATE_LIMIT_CLEANUP_BATCH_SIZE = 1_000;

export async function cleanupExpiredRateLimitCounters(
  db: Database,
  now: Date,
  batchSize: number = RATE_LIMIT_CLEANUP_BATCH_SIZE
): Promise<number> {
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error('Rate-limit cleanup batch size must be a positive integer');
  }

  const result = await db.execute(
    sql`DELETE FROM "rate_limit_counter" WHERE "key" IN (SELECT "key" FROM "rate_limit_counter" WHERE "reset_at" <= ${now} ORDER BY "reset_at" ASC LIMIT ${batchSize} FOR UPDATE SKIP LOCKED) AND "reset_at" <= ${now} RETURNING "key"`
  );

  const rows = Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? []);
  return Array.isArray(rows) ? rows.length : 0;
}

/**
 * Atomically increments one endpoint/client bucket. If the stored window has
 * expired, the bucket is reset to this request's window instead.
 */
export async function incrementRateLimitCounter(
  db: Database,
  key: string,
  now: Date,
  resetAt: Date
): Promise<RateLimitCounterState> {
  const [row] = await db
    .insert(rateLimitCounter)
    .values({ key, count: 1, resetAt })
    .onConflictDoUpdate({
      target: rateLimitCounter.key,
      set: {
        count: sql<number>`case when ${rateLimitCounter.resetAt} <= ${now} then 1 else ${rateLimitCounter.count} + 1 end`,
        resetAt: sql<Date>`case when ${rateLimitCounter.resetAt} <= ${now} then ${resetAt} else ${rateLimitCounter.resetAt} end`,
      },
    })
    .returning({
      count: rateLimitCounter.count,
      resetAt: rateLimitCounter.resetAt,
    });

  return row;
}
