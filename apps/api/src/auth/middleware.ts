// Authentication middleware for Hono
// Extracts and validates session from request cookies/headers

import { createMiddleware } from 'hono/factory';
import type { Auth, Session, User } from './config';
import type { Database } from '../db/client';

type AuthVariables = {
  user?: User;
  session?: Session;
  requestId: string;
  db?: Database;
};

type HeaderWriter = {
  header: (_name: string, _value: string, _options?: { append?: boolean }) => void;
};

export const forwardAuthCookies = (c: HeaderWriter, headers: Headers) => {
  const headerish = headers as unknown as { getSetCookie?: () => string[] };
  const cookies = typeof headerish.getSetCookie === 'function' ? headerish.getSetCookie() : [];
  for (const cookie of cookies) {
    if (cookie) c.header('Set-Cookie', cookie, { append: true });
  }
};

export const authMiddleware = (auth: Auth) =>
  createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const sessionData = await auth.api.getSession({
      headers: c.req.raw.headers,
    });

    if (sessionData?.session && sessionData?.user) {
      c.set('user', sessionData.user);
      c.set('session', sessionData.session);
    }

    await next();
  });

export const requireAuth = createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
  const user = c.get('user');
  const session = c.get('session');

  if (!user || !session) {
    return c.json(
      {
        error: {
          code: 'UNAUTHENTICATED',
          message: 'Authentication required',
          requestId: c.get('requestId'),
        },
      },
      401
    );
  }

  const db = c.get('db');
  if (!db) {
    return c.json(
      {
        error: {
          code: 'AUTH_UNAVAILABLE',
          message: 'Authentication temporarily unavailable',
          requestId: c.get('requestId'),
        },
      },
      503
    );
  }

  try {
    const { isUserDisabled } = await import('../repositories/accounts');
    if (await isUserDisabled(db, user.id)) {
      return c.json(
        {
          error: {
            code: 'ACCOUNT_DISABLED',
            message: 'This account has been disabled. Contact an administrator.',
            requestId: c.get('requestId'),
          },
        },
        403
      );
    }
  } catch {
    return c.json(
      {
        error: {
          code: 'AUTH_UNAVAILABLE',
          message: 'Authentication temporarily unavailable',
          requestId: c.get('requestId'),
        },
      },
      503
    );
  }

  await next();
});


export const requireRole = (...roles: Array<'admin' | 'faculty' | 'student'>) =>
  createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const user = c.get('user');

    if (!user) {
      return c.json(
        {
          error: {
            code: 'UNAUTHENTICATED',
            message: 'Authentication required',
            requestId: c.get('requestId'),
          },
        },
        401
      );
    }

    if (!roles.includes(user.role as 'admin' | 'faculty' | 'student')) {
      return c.json(
        {
          error: {
            code: 'FORBIDDEN',
            message: 'Insufficient permissions',
            requestId: c.get('requestId'),
          },
        },
        403
      );
    }

    await next();
  });

export const optionalAuth = (auth: Auth) =>
  createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const sessionData = await auth.api.getSession({
      headers: c.req.raw.headers,
    });

    if (sessionData?.session && sessionData?.user) {
      c.set('user', sessionData.user);
      c.set('session', sessionData.session);
    }

    await next();
  });
