import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { secureHeaders } from 'hono/secure-headers';
import { sql } from 'drizzle-orm';
import { createAuth } from './auth/config';
import { createAuthRoutes } from './auth/routes';
import { createDbClient, type Database } from './db/client';
import { AppError } from './lib/errors';
import { logError, errorSummary } from './lib/log';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { createPeopleRoutes } from './routes/people';
import { createAcademicRoutes, createScheduleRoutes } from './routes/academic';
import { createLearningRoutes } from './routes/learning';
import { createOpsRoutes } from './routes/ops';
import { createAiRoutes } from './routes/ai';
import type { Session, User } from './auth/config';

type Variables = {
  requestId: string;
  user?: User;
  session?: Session;
  auth: ReturnType<typeof createAuth>;
  db: Database;
};

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

// Initialize auth and db per request using env bindings
app.use('*', async (c, next) => {
  const requestId = crypto.randomUUID();
  c.set('requestId', requestId);

  // Create auth instance with current env bindings
  const auth = createAuth(c.env.DATABASE_URL, c.env.BETTER_AUTH_SECRET, c.env.BETTER_AUTH_URL);
  c.set('auth', auth);

  // Per-request drizzle instance (Neon serverless driver).
  c.set('db', createDbClient(c.env.DATABASE_URL));

  // Populate user/session for every request (routers gate with requireAuth).
  const sessionData = await auth.api.getSession({ headers: c.req.raw.headers });
  if (sessionData?.session && sessionData?.user) {
    c.set('user', sessionData.user);
    c.set('session', sessionData.session);
  }

  await next();
});

app.use('*', logger());
app.use('*', secureHeaders());
app.use(
  '*',
  cors({
    origin: (origin, c) => {
      const corsOrigin = c.env.CORS_ORIGIN || 'http://localhost:5173';
      return origin === corsOrigin ? origin : corsOrigin;
    },
    credentials: true,
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
    exposeHeaders: ['Content-Length'],
    maxAge: 600,
  })
);

// CSRF (spec.md §16/§24): strict origin verification on state-changing
// requests. Browsers always attach Origin to cross-origin writes, so a
// present-but-foreign Origin (or a cross-site fetch) is rejected; requests
// without an Origin header are non-browser clients and continue (session
// cookies remain SameSite-protected regardless).
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
app.use('*', async (c, next) => {
  if (SAFE_METHODS.has(c.req.method)) return next();

  const origin = c.req.header('Origin');
  if (origin) {
    const allowed = [c.env.CORS_ORIGIN, c.env.BETTER_AUTH_URL]
      .filter((value): value is string => Boolean(value))
      .map((value) => value.replace(/\/$/, ''));
    const normalized = origin.replace(/\/$/, '');
    if (!allowed.includes(normalized)) {
      return c.json(
        {
          error: {
            code: 'CSRF_ORIGIN_REJECTED',
            message: 'Request origin is not allowed',
            requestId: c.get('requestId') || 'unknown',
          },
        },
        403
      );
    }
  }

  const site = c.req.header('Sec-Fetch-Site');
  if (site === 'cross-site') {
    return c.json(
      {
        error: {
          code: 'CSRF_ORIGIN_REJECTED',
          message: 'Cross-site requests are not allowed',
          requestId: c.get('requestId') || 'unknown',
        },
      },
      403
    );
  }

  await next();
});

// Validation-error envelope (spec.md §10.2): @hono/zod-validator's default
// failure body ({success:false, error:{issues}}) is rewritten into the
// standard {"error":{"code","message","requestId","details?"}} shape so API
// consumers always see stable codes. Successful validations are untouched.
app.use('*', async (c, next) => {
  await next();
  if (c.res.status !== 400) return;
  const contentType = c.res.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) return;

  let body: unknown;
  try {
    body = await c.res.clone().json();
  } catch {
    return;
  }
  if (typeof body !== 'object' || body === null) return;

  const parsed = body as {
    success?: boolean;
    error?: { issues?: Array<{ path: Array<string | number>; message: string }> };
  };
  if (parsed.success !== false) return;
  const issues = parsed.error?.issues;
  if (!issues) return;

  const message = issues[0]?.message ?? 'Request validation failed';
  c.res = new Response(
    JSON.stringify({
      error: {
        code: 'VALIDATION_FAILED',
        message,
        details: issues.map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message })),
        requestId: c.get('requestId') || 'unknown',
      },
    }),
    { status: 400, headers: { 'content-type': 'application/json' } }
  );
});

// Mount auth routes at /api/v1/auth
app.route('/api/v1/auth', createAuthRoutes(c => c.get('auth')));

// Mount domain routes
app.route('/api/v1/people', createPeopleRoutes());
app.route('/api/v1/academic', createAcademicRoutes());
app.route('/api/v1/schedule', createScheduleRoutes());
app.route('/api/v1/learning', createLearningRoutes());
app.route('/api/v1/ops', createOpsRoutes());
app.route('/api/v1/ai', createAiRoutes());

app.get('/health', (c) => {
  return c.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    env: c.env.APP_ENV,
  });
});

app.get('/health/db', async (c) => {
  try {
    const db = c.get('db');
    const result = await db.execute(sql`select 1 as ok`);
    return c.json({
      status: 'ok',
      database: 'reachable',
      probe: Array.isArray(result) ? (result[0] as Record<string, unknown> | undefined)?.ok ?? null : null,
      checkedAt: new Date().toISOString(),
    });
  } catch (err) {
    logError('health.db_failed', { requestId: c.get('requestId'), ...errorSummary(err) });
    return c.json(
      {
        status: 'degraded',
        database: 'unreachable',
        checkedAt: new Date().toISOString(),
      },
      503
    );
  }
});

app.get('/api/v1', (c) => {
  return c.json({
    name: 'CampusOS API',
    version: 'v1',
    status: 'initialized',
  });
});

app.notFound((c) => {
  return c.json(
    {
      error: {
        code: 'NOT_FOUND',
        message: 'The requested resource was not found',
        requestId: c.get('requestId') || 'unknown',
      },
    },
    404
  );
});

app.onError((err, c) => {
  if (err instanceof AppError) {
    if (err.status >= 500) {
      logError('app.error', { code: err.code, requestId: c.get('requestId'), ...errorSummary(err) });
    }
    return c.json(
      {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
          requestId: c.get('requestId') || 'unknown',
        },
      },
      err.status as ContentfulStatusCode
    );
  }
  logError('app.unhandled_error', { requestId: c.get('requestId'), ...errorSummary(err) });
  return c.json(
    {
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
        requestId: c.get('requestId') || 'unknown',
      },
    },
    500
  );
});

export default app;

export type Env = {
  DATABASE_URL: string;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  // Optional per spec: AI fails closed (503 AI_UNAVAILABLE) when absent.
  OPENROUTER_API_KEY?: string;
  OPENROUTER_MODEL?: string;
  CORS_ORIGIN: string;
  APP_ENV: string;
};
