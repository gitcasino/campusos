// Per-IP fixed-window rate limiting for sensitive endpoints (spec.md §16).
// Non-production uses an isolate-local counter for fast tests/local work;
// production uses the existing shared Postgres database so every serverless
// instance sees the same bucket. Missing client identity or a failing store
// fails closed rather than sharing an "unknown" bucket or silently reverting
// to isolate-local enforcement.

import { createMiddleware } from 'hono/factory';
import { env } from 'hono/adapter';
import type { Context, Env } from 'hono';
import { errorSummary, logWarn } from './log';
import { incrementRateLimitCounter } from '../repositories/rateLimit';
import type { Database } from '../db/client';

export interface RateLimitOptions<E extends Env = Env> {
  /** Distinct bucket name per endpoint. */
  name: string;
  /** Allowed requests per window per client key. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
  /** Stable error code returned on 429. */
  code?: string;
  /** Message returned on 429. */
  message?: string;
  /** Test seam; production selects the shared database store by itself. */
  store?: RateLimitStore;
  /**
   * Optional bucket-key resolver. Defaults to the trusted client IP. Return
   * `null` to fail closed when no trustworthy identity is available.
   */
  identify?: (_c: Context<E>) => string | null;
  /**
   * Skip this limiter for requests that already carry an authenticated
   * principal. Used to keep anonymous abuse traffic out of a user's bucket.
   */
  skipAuthenticated?: boolean;
}

export interface RateLimitStore {
  hit: (_key: string, _now: Date, _resetAt: Date) => Promise<RateLimitState>;
}

interface RateLimitState {
  count: number;
  resetAt: Date;
}

interface Bucket {
  count: number;
  resetAt: number;
}

type RuntimeEnv = {
  APP_ENV?: string;
  VERCEL?: string;
  VERCEL_ENV?: string;
};

function normalizeClientIp(raw: string | undefined): string | null {
  const first = raw?.split(',')[0]?.trim();
  if (!first || first.length > 64 || !/^[0-9a-fA-F:.]+$/.test(first)) return null;
  return first;
}

function isVercelRuntime(runtimeEnv: RuntimeEnv): boolean {
  return runtimeEnv.VERCEL === '1' || Boolean(runtimeEnv.VERCEL_ENV?.trim());
}

/**
 * Trust only the forwarding header owned by the active edge topology.
 * Vercel supplies X-Vercel-Forwarded-For; Cloudflare (including local
 * Wrangler/Miniflare) supplies CF-Connecting-IP. X-Real-IP and
 * X-Forwarded-For are not trusted because neither is guaranteed to be
 * overwritten by the edge in every deployment topology.
 */
function clientKey(c: Context): string | null {
  const runtimeEnv = env<RuntimeEnv>(c);
  const header = isVercelRuntime(runtimeEnv)
    ? c.req.header('x-vercel-forwarded-for')
    : c.req.header('cf-connecting-ip');
  return normalizeClientIp(header);
}

function createMemoryStore(): RateLimitStore {
  const buckets = new Map<string, Bucket>();

  const sweep = (now: number) => {
    if (buckets.size < 5000) return;
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  };

  return {
    async hit(key, now, resetAt) {
      const nowMs = now.getTime();
      sweep(nowMs);
      const bucket = buckets.get(key);
      if (!bucket || bucket.resetAt <= nowMs) {
        const next = { count: 1, resetAt: resetAt.getTime() };
        buckets.set(key, next);
        return { count: next.count, resetAt: new Date(next.resetAt) };
      }
      bucket.count += 1;
      return { count: bucket.count, resetAt: new Date(bucket.resetAt) };
    },
  };
}

function isProduction(c: Context): boolean {
  const runtimeEnv = env<RuntimeEnv>(c);
  return (
    runtimeEnv.APP_ENV === 'production' ||
    runtimeEnv.VERCEL_ENV === 'production' ||
    runtimeEnv.VERCEL === '1'
  );
}

function unavailable(
  c: { json: (_body: unknown, _status: 503) => Response },
  requestId: string | undefined
) {
  return c.json(
    {
      error: {
        code: 'RATE_LIMIT_UNAVAILABLE',
        message: 'Rate limiting is temporarily unavailable.',
        requestId: requestId ?? 'unknown',
      },
    },
    503
  );
}

/**
 * Builds a reusable Hono middleware enforcing `options.limit` requests per
 * `options.windowMs` per trusted client IP. State lives in the closure for
 * non-production use; production state lives in the shared database.
 */
export function createRateLimiter<E extends Env>(options: RateLimitOptions<E>) {
  const memoryStore = createMemoryStore();

  return createMiddleware<E>(async (c, next) => {
    const requestId = (c as unknown as { get: (_k: string) => string | undefined }).get('requestId');

    if (options.skipAuthenticated) {
      const user = (c as unknown as { get: (_k: string) => unknown }).get('user');
      if (user) return next();
    }

    const identity = options.identify ? options.identify(c) : clientKey(c);
    if (!identity) return unavailable(c, requestId);

    const now = new Date();
    const resetAt = new Date(now.getTime() + options.windowMs);
    const key = `${options.name}:${identity}`;

    let state: RateLimitState;
    try {
      if (options.store) {
        state = await options.store.hit(key, now, resetAt);
      } else if (isProduction(c)) {
        const db = (c as unknown as { get: (_k: string) => Database | undefined }).get('db');
        if (!db) return unavailable(c, requestId);
        state = await incrementRateLimitCounter(db, key, now, resetAt);
      } else {
        state = await memoryStore.hit(key, now, resetAt);
      }
    } catch (err) {
      logWarn('rate_limit.store_failed', {
        requestId,
        endpoint: options.name,
        ...errorSummary(err),
      });
      return unavailable(c, requestId);
    }

    if (state.count > options.limit) {
      return c.json(
        {
          error: {
            code: options.code ?? 'RATE_LIMITED',
            message: options.message ?? 'Too many requests. Please try again later.',
            requestId: requestId ?? 'unknown',
          },
        },
        429
      );
    }

    await next();
  });
}
