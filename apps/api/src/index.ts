import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { secureHeaders } from 'hono/secure-headers';

type Variables = {
  requestId: string;
};

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

app.use('*', logger());
app.use('*', secureHeaders());
app.use('*', async (c, next) => {
  const requestId = crypto.randomUUID();
  c.set('requestId', requestId);
  await next();
});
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

app.get('/health', (c) => {
  return c.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    env: c.env.APP_ENV,
  });
});

app.get('/health/db', (c) => {
  return c.json({
    status: 'ok',
    message: 'Database health check endpoint - not implemented yet',
  });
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
  console.error('Application error:', err);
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
  OPENROUTER_API_KEY: string;
  OPENROUTER_MODEL: string;
  CORS_ORIGIN: string;
  APP_ENV: string;
};