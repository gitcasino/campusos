// Authentication middleware for Hono
// Extracts and validates session from request cookies/headers

import { createMiddleware } from 'hono/factory';
import type { Auth, Session, SessionResolution, User } from './config';
import { writeBestEffortAudit } from '../lib/audit';
import { logWarn } from '../lib/log';
import type { Database } from '../db/client';

type AuthVariables = {
  user?: User;
  session?: Session;
  sessionResolution?: SessionResolution;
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
    const resolved = c.get('sessionResolution');
    const sessionData =
      resolved !== undefined
        ? resolved?.response
        : await auth.api.getSession({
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
    logWarn('auth.request_denied', {
      requestId: c.get('requestId'),
      reason: 'unauthenticated',
    });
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
    logWarn('auth.request_denied', {
      requestId: c.get('requestId'),
      reason: 'auth_unavailable',
    });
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
      logWarn('auth.request_denied', {
        requestId: c.get('requestId'),
        reason: 'account_disabled',
      });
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
    logWarn('auth.request_denied', {
      requestId: c.get('requestId'),
      reason: 'disabled_check_failed',
    });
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
      logWarn('auth.request_denied', {
        requestId: c.get('requestId'),
        reason: 'unauthenticated',
      });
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
      await writeBestEffortAudit(c.get('db'), {
        actorUserId: user.id,
        action: 'auth.access_denied',
        resourceType: 'user',
        resourceId: user.id,
        requestId: c.get('requestId'),
        role: user.role,
        outcome: 'denied',
        metadata: { reason: 'insufficient_permissions' },
      });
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
