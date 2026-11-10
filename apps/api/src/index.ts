import { Hono } from 'hono';
import { env } from 'hono/adapter';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { secureHeaders } from 'hono/secure-headers';
import { HTTPException } from 'hono/http-exception';
import { sql } from 'drizzle-orm';
import { createAuth } from './auth/config';
import { forwardAuthCookies } from './auth/middleware';
import { createAuthRoutes } from './auth/routes';
import { createDbClient, type Database } from './db/client';
import {
  cleanupExpiredRateLimitCounters,
  RATE_LIMIT_CLEANUP_BATCH_SIZE,
} from './repositories/rateLimit';
import { AppError } from './lib/errors';
import { logError, logWarn, errorSummary } from './lib/log';
import {
  constantTimeEqual,
  corsOrigins,
  isProductionRuntime,
  runtimeOrigins,
} from './lib/security';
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

const app = new Hono<{ Variables: Variables }>();

export type Env = {
  DATABASE_URL: string;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_MODEL?: string;
  CORS_ORIGIN: string;
  APP_ENV: string;
  HEALTH_DIAGNOSTICS_TOKEN?: string;
  CRON_SECRET?: string;
  VERCEL_ENV?: string;
  VERCEL?: string;
};

const HEALTH_PATHS = new Set([
  '/health',
  '/health/db',
  '/health/db/details',
]);

const RATE_LIMIT_CLEANUP_PATH = '/api/v1/internal/rate-limit-cleanup';
const RATE_LIMIT_CLEANUP_MAX_BATCHES = 10;
const NO_AUTH_PATHS = new Set([...HEALTH_PATHS, RATE_LIMIT_CLEANUP_PATH]);

// Initialize auth and db per request using runtime environment variables.
app.use('*', async (c, next) => {
  const requestId = crypto.randomUUID();
  c.set('requestId', requestId);

  const runtimeEnv = env<Env>(c);

  c.set('db', createDbClient(runtimeEnv.DATABASE_URL));

  if (!NO_AUTH_PATHS.has(c.req.path)) {
    const isProduction = isProductionRuntime(runtimeEnv);

    let auth: ReturnType<typeof createAuth>;
    try {
      auth = createAuth(
        runtimeEnv.DATABASE_URL,
        runtimeEnv.BETTER_AUTH_SECRET,
        runtimeEnv.BETTER_AUTH_URL,
        runtimeOrigins(runtimeEnv, isProduction),
        isProduction
      );
    } catch (err) {
      logError('auth.config_invalid', {
        requestId,
        ...errorSummary(err),
      });

      return c.json(
        {
          error: {
            code: 'AUTH_CONFIGURATION_INVALID',
            message: 'Authentication is temporarily unavailable',
            requestId,
          },
        },
        503
      );
    }

    c.set('auth', auth);

    const sessionResult = await auth.api.getSession({
      headers: c.req.raw.headers,
      returnHeaders: true,
    });

    if (sessionResult?.headers) {
      forwardAuthCookies(c, sessionResult.headers);
    }

    const sessionData = sessionResult?.response;

    if (sessionData?.session && sessionData?.user) {
      c.set('user', sessionData.user);
      c.set('session', sessionData.session);
    }
  }

  await next();
});

app.use('*', logger());
app.use('*', secureHeaders());

app.use('*', async (c, next) => {
  const runtimeEnv = env<Env>(c);

  const corsOrigin = corsOrigins(runtimeEnv);

  const corsMiddlewareHandler = cors({
    origin: corsOrigin,
    credentials: true,
    allowMethods: [
      'GET',
      'POST',
      'PUT',
      'PATCH',
      'DELETE',
      'OPTIONS',
    ],
    allowHeaders: ['Content-Type', 'Authorization'],
    exposeHeaders: ['Content-Length'],
    maxAge: 600,
  });

  return corsMiddlewareHandler(c, next);
});

// CSRF: strict origin verification on state-changing requests.
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

app.use('*', async (c, next) => {
  if (SAFE_METHODS.has(c.req.method)) {
    return next();
  }

  const runtimeEnv = env<Env>(c);

  const origin = c.req.header('Origin');

  if (origin) {
    const allowed = runtimeOrigins(runtimeEnv);
    const normalized = origin.replace(/\/+$/, '');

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

// Validation-error envelope.
app.use('*', async (c, next) => {
  await next();

  if (c.res.status !== 400) {
    return;
  }

  const contentType =
    c.res.headers.get('content-type') ?? '';

  if (!contentType.includes('application/json')) {
    return;
  }

  let body: unknown;

  try {
    body = await c.res.clone().json();
  } catch {
    return;
  }

  if (typeof body !== 'object' || body === null) {
    return;
  }

  const parsed = body as {
    success?: boolean;
    error?: {
      name?: string;
      message?: string;
      issues?: Array<{
        path?: Array<string | number>;
        message?: string;
      }>;
    };
  };

  if (parsed.success !== false) {
    return;
  }

  const issues = validationIssues(parsed.error);

  if (!issues || issues.length === 0) {
    return;
  }

  const message =
    typeof issues[0]?.message === 'string' && issues[0].message
      ? issues[0].message
      : 'Request validation failed';

  c.res = new Response(
    JSON.stringify({
      error: {
        code: 'VALIDATION_FAILED',
        message,
        details: issues.map((issue) => ({
          path: (issue.path ?? []).map(String).join('.'),
          message:
            typeof issue.message === 'string' && issue.message
              ? issue.message
              : 'Invalid input',
        })),
        requestId: c.get('requestId') || 'unknown',
      },
    }),
    {
      status: 400,
      headers: {
        'content-type': 'application/json',
      },
    }
  );
});

// Authentication.
app.route(
  '/api/v1/auth',
  createAuthRoutes((c) => c.get('auth'))
);

// Domain routes.
app.route(
  '/api/v1/people',
  createPeopleRoutes()
);

app.route(
  '/api/v1/academic',
  createAcademicRoutes()
);

app.route(
  '/api/v1/schedule',
  createScheduleRoutes()
);

app.route(
  '/api/v1/learning',
  createLearningRoutes()
);

app.route(
  '/api/v1/ops',
  createOpsRoutes()
);

app.route(
  '/api/v1/ai',
  createAiRoutes()
);

// Public liveness probe.
app.get('/health', (c) => {
  return c.json({ status: 'ok' });
});

// Public database readiness probe.
app.get('/health/db', async (c) => {
  try {
    await c.get('db').execute(sql`select 1 as ok`);
    return c.json({ status: 'ok' });
  } catch (err) {
    logError('health.db_failed', {
      requestId: c.get('requestId'),
      ...errorSummary(err),
    });

    return c.json({ status: 'degraded' }, 503);
  }
});

// Authorized database diagnostics.
app.get('/health/db/details', async (c) => {
  const runtimeEnv = env<Env>(c);
  const expectedToken =
    runtimeEnv.HEALTH_DIAGNOSTICS_TOKEN?.trim();

  if (!expectedToken) {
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
  }

  const authorization = c.req.header('Authorization') ?? '';
  const providedToken = authorization.startsWith('Bearer ')
    ? authorization.slice('Bearer '.length)
    : '';

  if (!constantTimeEqual(providedToken, expectedToken)) {
    return c.json(
      {
        error: {
          code: 'UNAUTHENTICATED',
          message: 'Valid diagnostics token required',
          requestId: c.get('requestId') || 'unknown',
        },
      },
      401
    );
  }

  try {
    const result = await c.get('db').execute(
      sql`select 1 as ok`
    );

    return c.json({
      status: 'ok',
      database: 'reachable',
      probe: Array.isArray(result)
        ? (
            result[0] as
              | Record<string, unknown>
              | undefined
          )?.ok ?? null
        : null,
      checkedAt: new Date().toISOString(),
    });
  } catch (err) {
    logError('health.db_failed', {
      requestId: c.get('requestId'),
      ...errorSummary(err),
    });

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

// Vercel Cron: bounded cleanup of expired rate-limit counters.
app.get(RATE_LIMIT_CLEANUP_PATH, async (c) => {
  const runtimeEnv = env<Env>(c);
  const expectedToken = runtimeEnv.CRON_SECRET?.trim();

  if (!expectedToken) {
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
  }

  const authorization = c.req.header('Authorization') ?? '';
  const providedToken = authorization.startsWith('Bearer ')
    ? authorization.slice('Bearer '.length)
    : '';

  if (!constantTimeEqual(providedToken, expectedToken)) {
    return c.json(
      {
        error: {
          code: 'UNAUTHENTICATED',
          message: 'Valid cron token required',
          requestId: c.get('requestId') || 'unknown',
        },
      },
      401
    );
  }

  try {
    const now = new Date();
    let deleted = 0;

    for (let batch = 0; batch < RATE_LIMIT_CLEANUP_MAX_BATCHES; batch += 1) {
      const deletedInBatch = await cleanupExpiredRateLimitCounters(
        c.get('db'),
        now
      );
      deleted += deletedInBatch;

      if (deletedInBatch < RATE_LIMIT_CLEANUP_BATCH_SIZE) break;
    }

    return c.json({ deleted });
  } catch (err) {
    logError('rate_limit.cleanup_failed', {
      requestId: c.get('requestId'),
      ...errorSummary(err),
    });

    return c.json(
      {
        error: {
          code: 'RATE_LIMIT_CLEANUP_FAILED',
          message: 'Rate-limit cleanup temporarily unavailable',
          requestId: c.get('requestId') || 'unknown',
        },
      },
      503
    );
  }
});

// API information.
app.get('/api/v1', (c) => {
  return c.json({
    name: 'CampusOS API',
    version: 'v1',
    status: 'initialized',
  });
});

// Not found.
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

// Global error handler.
app.onError((err, c) => {
  // Hono's JSON validator turns an unparsable body into HTTPException(400).
  // Map it through the shared validation contract instead of the generic 500
  // path, without exposing parser/tooling details.
  if (err instanceof HTTPException && err.status === 400) {
    logWarn('request.malformed_json', {
      requestId: c.get('requestId') || 'unknown',
    });

    return c.json(
      {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Malformed JSON in request body',
          requestId:
            c.get('requestId') || 'unknown',
        },
      },
      400
    );
  }

  if (err instanceof AppError) {
    if (err.status >= 500) {
      logError('app.error', {
        code: err.code,
        requestId: c.get('requestId'),
        ...errorSummary(err),
      });
    }

    return c.json(
      {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details
            ? { details: err.details }
            : {}),
          requestId:
            c.get('requestId') || 'unknown',
        },
      },
      err.status as ContentfulStatusCode
    );
  }

  logError('app.unhandled_error', {
    requestId: c.get('requestId'),
    ...errorSummary(err),
  });

  return c.json(
    {
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
        requestId:
          c.get('requestId') || 'unknown',
      },
    },
    500
  );
});

type ValidationIssue = {
  path?: Array<string | number>;
  message?: string;
};

function validationIssues(error: {
  name?: string;
  message?: string;
  issues?: ValidationIssue[];
} | undefined): ValidationIssue[] | null {
  if (!error) return null;

  if (Array.isArray(error.issues)) return error.issues;

  // zod v4 serializes a ZodError as { name, message: JSON.stringify(issues) }.
  if (error.name === 'ZodError' && typeof error.message === 'string') {
    try {
      const issues = JSON.parse(error.message) as unknown;
      if (Array.isArray(issues)) return issues as ValidationIssue[];
    } catch {
      return null;
    }
  }

  return null;
}

export default app;
