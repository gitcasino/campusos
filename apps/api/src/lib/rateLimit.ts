// Per-IP fixed-window rate limiting for sensitive endpoints (spec.md §16).
// In-memory per isolate, same approach and trade-offs as the AI limiter
// (free-tier friendly; best effort on serverless).

import { createMiddleware } from 'hono/factory';
import type { Env } from 'hono';

export interface RateLimitOptions {
  /** Distinct bucket name per endpoint. */
  name: string;
  /** Allowed requests per window per client key. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
  /** Stable error code returned on 429. */
  code?: string;
}

interface Bucket {
  count: number;
  resetAt: number;
}

function clientKey(req: { header: (name: string) => string | undefined }): string {
  const raw = req.header('CF-Connecting-IP') ?? req.header('X-Forwarded-For') ?? 'unknown';
  return raw.split(',')[0]?.trim() || 'unknown';
}

/**
 * Builds a reusable Hono middleware enforcing `options.limit` requests per
 * `options.windowMs` per client IP. State lives in the closure so each
 * endpoint keeps an independent counter.
 */
export function createRateLimiter<E extends Env>(options: RateLimitOptions) {
  const buckets = new Map<string, Bucket>();

  const sweep = (now: number) => {
    if (buckets.size < 5000) return;
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  };

  return createMiddleware<E>(async (c, next) => {
    const now = Date.now();
    sweep(now);
    const key = `${options.name}:${clientKey(c.req)}`;
    const bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
    } else {
      bucket.count += 1;
      if (bucket.count > options.limit) {
        const requestId = (c as unknown as { get: (_k: string) => string | undefined }).get('requestId');
        return c.json(
          {
            error: {
              code: options.code ?? 'RATE_LIMITED',
              message: 'Too many requests. Please try again later.',
              requestId: requestId ?? 'unknown',
            },
          },
          429
        );
      }
    }
    await next();
  });
}
