// Authentication routes for CampusOS API
// Per spec.md: /api/v1/auth endpoints

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { isAPIError } from 'better-auth/api';
import { getCookies } from 'better-auth/cookies';
import type { Auth, Session, SessionResolution, User } from './config';
import { authMiddleware, forwardAuthCookies, requireAuth, requireRole } from './middleware';
import { createRateLimiter } from '../lib/rateLimit';
import { writeBestEffortAudit } from '../lib/audit';
import { logInfo, logWarn, errorSummary } from '../lib/log';
import type { Database } from '../db/client';

type AuthVariables = {
  user?: User;
  session?: Session;
  sessionResolution?: SessionResolution;
  requestId: string;
  db?: Database;
};

// Per-route rate limits (spec.md §16: login/password endpoints).
const RATE_WINDOW_MS = 15 * 60 * 1000;

// Factory function to create routes with auth getter
export function createAuthRoutes(getAuth: (_c: { get: (_key: string) => Auth }) => Auth) {
  const routes = new Hono<{ Variables: AuthVariables }>();

  // Limiters are created per factory so counters are isolated per app.
  const loginLimiter = createRateLimiter<{ Variables: AuthVariables }>({
    name: 'auth-login',
    limit: 10,
    windowMs: RATE_WINDOW_MS,
    code: 'AUTH_RATE_LIMITED',
  });
  // Anonymous traffic is limited per IP; authenticated changes are limited
  // per user ID so unrelated unauthenticated requests cannot exhaust a
  // signed-in user's bucket.
  const passwordIpLimiter = createRateLimiter<{ Variables: AuthVariables }>({
    name: 'auth-password-ip',
    limit: 10,
    windowMs: RATE_WINDOW_MS,
    code: 'AUTH_RATE_LIMITED',
    skipAuthenticated: true,
  });
  const passwordLimiter = createRateLimiter<{ Variables: AuthVariables }>({
    name: 'auth-password',
    limit: 10,
    windowMs: RATE_WINDOW_MS,
    code: 'AUTH_RATE_LIMITED',
    identify: (c) => {
      const user = c.get('user');
      return user ? `user:${user.id}` : null;
    },
  });
  // Apply auth middleware to all routes to populate user/session
  routes.use('*', async (c, next) => {
    const auth = getAuth(c);
    await authMiddleware(auth)(c, next);
  });

  // POST /api/v1/auth/login
  routes.post(
    '/login',
    loginLimiter,
    zValidator('json', loginSchema),
    async (c) => {
      const auth = getAuth(c);
      const { email, password } = c.req.valid('json');
      const requestId = c.get('requestId');
      const db = c.get('db');

      if (!db) {
        return c.json(
          {
            error: {
              code: 'AUTH_UNAVAILABLE',
              message: 'Authentication temporarily unavailable',
              requestId,
            },
          },
          503
        );
      }

      try {
        const { getUserByEmail } = await import('../repositories/people');
        const account = await getUserByEmail(db, email);
        if (account?.disabledAt) {
          await writeBestEffortAudit(db, {
            actorUserId: account.id,
            action: 'auth.failure',
            resourceType: 'user',
            resourceId: account.id,
            requestId,
            metadata: { reason: 'account_disabled' },
          });
          return c.json(
            {
              error: {
                code: 'ACCOUNT_DISABLED',
                message: 'This account has been disabled. Contact an administrator.',
                requestId,
              },
            },
            403
          );
        }
      } catch (err) {
        logWarn('login.disabled_check_failed', { requestId, ...errorSummary(err) });
        return c.json(
          {
            error: {
              code: 'AUTH_UNAVAILABLE',
              message: 'Authentication temporarily unavailable',
              requestId,
            },
          },
          503
        );
      }

      try {
        const result = await auth.api.signInEmail({
          body: { email, password },
          headers: c.req.raw.headers,
          returnHeaders: true,
        });

        const data = result.response;
        if (!data?.user) {
          await writeBestEffortAudit(db, {
            actorUserId: null,
            action: 'auth.failure',
            resourceType: 'user',
            requestId,
            metadata: { reason: 'invalid_credentials' },
          });
          return c.json(
            {
              error: {
                code: 'INVALID_CREDENTIALS',
                message: 'Invalid email or password',
                requestId,
              },
            },
            401
          );
        }

        forwardAuthCookies(c, result.headers);
        await writeBestEffortAudit(db, {
          actorUserId: data.user.id,
          action: 'user.login',
          resourceType: 'user',
          resourceId: data.user.id,
          requestId,
        });
        logInfo('auth.login', { requestId, userId: data.user.id });

        return c.json({
          user: toPublicUser(data.user),
        });
      } catch (err) {
        // Better Auth throws on invalid credentials; map to the stable
        // INVALID_CREDENTIALS contract instead of an opaque 500.
        await writeBestEffortAudit(db, {
          actorUserId: null,
          action: 'auth.failure',
          resourceType: 'user',
          requestId,
          metadata: { reason: 'invalid_credentials' },
        });
        logWarn('auth.login_failed', { requestId, ...errorSummary(err) });
        return c.json(
          {
            error: {
              code: 'INVALID_CREDENTIALS',
              message: 'Invalid email or password',
              requestId,
            },
          },
          401
        );
      }
    }
  );

  // POST /api/v1/auth/logout
  routes.post('/logout', requireAuth, async (c) => {
    const auth = getAuth(c);
    const requestId = c.get('requestId');
    const db = c.get('db');
    const session = c.get('session') as Session;
    const userId = c.get('user')?.id;

    try {
      const result = await auth.api.signOut({
        headers: c.req.raw.headers,
        returnHeaders: true,
      });

      // Better Auth swallows some storage failures while still returning a
      // success response. Verify the authoritative session row is gone before
      // claiming server-side logout.
      if (db) {
        const { findSessionForUser } = await import('../repositories/accounts');
        const stillActive = await findSessionForUser(db, session.id, session.userId);
        if (stillActive) {
          throw new Error('Server session still active after signOut');
        }
      }

      // Clearing cookies arrives on the signOut response headers.
      if (result?.headers) forwardAuthCookies(c, result.headers);

      await writeBestEffortAudit(db, {
        actorUserId: session.userId,
        action: 'session.logout',
        resourceType: 'session',
        resourceId: session.id,
        requestId,
      });
      logInfo('auth.logout', { requestId, userId });

      return c.json({
        message: 'Logged out successfully',
      });
    } catch (err) {
      logWarn('auth.logout_failed', {
        requestId,
        userId,
        ...errorSummary(err),
      });

      // The provider could not confirm server-side revocation. Clear every
      // Better Auth cookie locally so a failed logout cannot leave a browser
      // appearing signed in, but never claim the server session was revoked.
      clearAuthCookies(c, auth);

      return c.json(
        {
          error: {
            code: 'LOGOUT_UNAVAILABLE',
            message:
              'Logout could not be confirmed. Local session cookies were cleared; please try again.',
            requestId,
          },
        },
        503
      );
    }
  });

  // GET /api/v1/auth/me
  routes.get('/me', requireAuth, (c) => {
    const user = c.get('user') as User;
    const session = c.get('session') as Session;

    return c.json({
      user: toPublicUser(user),
      session: toPublicSession(session),
    });
  });

  // POST /api/v1/auth/change-password
  routes.post(
    '/change-password',
    passwordIpLimiter,
    requireAuth,
    passwordLimiter,
    zValidator('json', changePasswordSchema),
    async (c) => {
      const auth = getAuth(c);
      const { currentPassword, newPassword } = c.req.valid('json');
      const db = c.get('db');
      const user = c.get('user') as User;
      const requestId = c.get('requestId');

      try {
        // Better Auth's supported rotation flow revokes every existing
        // session and replaces the current one. The replacement token arrives
        // only in Set-Cookie; never surface it in JSON, logs, or audit.
        const result = await auth.api.changePassword({
          body: { currentPassword, newPassword, revokeOtherSessions: true },
          headers: c.req.raw.headers,
          returnHeaders: true,
        });

        forwardAuthCookies(c, result.headers);

        await writeBestEffortAudit(db, {
          actorUserId: user.id,
          action: 'user.password_changed',
          resourceType: 'user',
          resourceId: user.id,
          requestId,
        });
        logInfo('auth.password_changed', { requestId, userId: user.id });

        return c.json({
          message: 'Password changed successfully',
        });
      } catch (err) {
        const providerCode = providerErrorCode(err);

        if (
          providerCode === 'INVALID_PASSWORD' ||
          providerCode === 'CREDENTIAL_ACCOUNT_NOT_FOUND'
        ) {
          await writeBestEffortAudit(db, {
            actorUserId: user.id,
            action: 'user.password_change_failed',
            resourceType: 'user',
            resourceId: user.id,
            requestId,
            metadata: { reason: 'invalid_current_password' },
          });
          logWarn('auth.password_change_rejected', {
            requestId,
            userId: user.id,
            reason: 'invalid_current_password',
          });
          return c.json(
            {
              error: {
                code: 'PASSWORD_CHANGE_FAILED',
                message: 'Current password is incorrect',
                requestId,
              },
            },
            400
          );
        }

        if (
          providerCode === 'PASSWORD_TOO_SHORT' ||
          providerCode === 'PASSWORD_TOO_LONG'
        ) {
          await writeBestEffortAudit(db, {
            actorUserId: user.id,
            action: 'user.password_change_failed',
            resourceType: 'user',
            resourceId: user.id,
            requestId,
            metadata: { reason: 'invalid_new_password' },
          });
          logWarn('auth.password_change_rejected', {
            requestId,
            userId: user.id,
            reason: 'invalid_new_password',
          });
          return c.json(
            {
              error: {
                code: 'INVALID_NEW_PASSWORD',
                message: 'New password does not meet requirements',
                requestId,
              },
            },
            400
          );
        }

        if (
          providerCode === 'SESSION_EXPIRED' ||
          providerCode === 'SESSION_NOT_FRESH'
        ) {
          await writeBestEffortAudit(db, {
            actorUserId: user.id,
            action: 'user.password_change_failed',
            resourceType: 'user',
            resourceId: user.id,
            requestId,
            metadata: { reason: 'session_expired' },
          });
          logWarn('auth.password_change_rejected', {
            requestId,
            userId: user.id,
            reason: 'session_expired',
          });
          return c.json(
            {
              error: {
                code: 'SESSION_EXPIRED',
                message: 'Session expired. Sign in again.',
                requestId,
              },
            },
            401
          );
        }

        // Provider/DB outages and session-rotation failures are not credential
        // errors. Better Auth runs the password/session rotation in a
        // transaction, so a failure here must not be reported as success.
        await writeBestEffortAudit(db, {
          actorUserId: user.id,
          action: 'user.password_change_failed',
          resourceType: 'user',
          resourceId: user.id,
          requestId,
          metadata: { reason: providerCode ?? 'provider_unavailable' },
        });
        logWarn('auth.password_change_failed', {
          requestId,
          userId: user.id,
          reason: providerCode ?? 'provider_unavailable',
          ...errorSummary(err),
        });
        return c.json(
          {
            error: {
              code: 'PASSWORD_CHANGE_UNAVAILABLE',
              message: 'Password change temporarily unavailable',
              requestId,
            },
          },
          503
        );
      }
    }
  );

  // ------------------------------------------------------------------
  // Own sessions (spec.md §4.3: list/revoke the signed-in user's sessions)
  // ------------------------------------------------------------------

  // GET /api/v1/auth/my-sessions
  routes.get('/my-sessions', requireAuth, async (c) => {
    const db = c.get('db');
    const user = c.get('user') as User;
    const session = c.get('session') as Session;
    if (!db) return c.json({ sessions: [] });

    const { listSessionsForUser } = await import('../repositories/accounts');
    const rows = await listSessionsForUser(db, user.id);
    return c.json({
      sessions: rows.map((row) => ({
        id: row.id,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        expiresAt: row.expiresAt,
        ipAddress: row.ipAddress,
        userAgent: row.userAgent,
        current: row.token === session.token,
      })),
    });
  });

  // DELETE /api/v1/auth/my-sessions/:id (own sessions only)
  routes.delete(
    '/my-sessions/:id',
    requireAuth,
    zValidator('param', z.object({ id: z.string().uuid('Invalid id') })),
    async (c) => {
      const db = c.get('db');
      const auth = getAuth(c);
      const user = c.get('user') as User;
      const requestId = c.get('requestId');
      if (!db) {
        return c.json({ error: { code: 'NOT_FOUND', message: 'Session not found', requestId } }, 404);
      }
      const { id } = c.req.valid('param');
      const { findSessionForUser, deleteSessionById } = await import('../repositories/accounts');
      const target = await findSessionForUser(db, id, user.id);
      if (!target) {
        return c.json({ error: { code: 'NOT_FOUND', message: 'Session not found', requestId } }, 404);
      }
      try {
        await auth.api.revokeSession({
          body: { token: target.token },
          headers: c.req.raw.headers,
        });
      } catch {
        // Fall back to removing the row directly below.
      }
      await deleteSessionById(db, id);
      await writeBestEffortAudit(db, {
        actorUserId: user.id,
        action: 'session.revoked',
        resourceType: 'session',
        resourceId: id,
        requestId,
      });
      logInfo('auth.session_revoked', { requestId, userId: user.id, sessionId: id });
      return c.json({ message: 'Session revoked' });
    }
  );

  // Admin-only: revoke one exact database session for a target user.
  // Current-session revocation is allowed: the DB row is authoritative, so
  // with cookie caching disabled the caller's next request is unauthenticated.
  routes.post(
    '/revoke-session',
    requireAuth,
    requireRole('admin'),
    zValidator('json', revokeSessionSchema),
    async (c) => {
      const db = c.get('db');
      const actor = c.get('user') as User;
      const requestId = c.get('requestId');
      const { userId, sessionId } = c.req.valid('json');

      if (!db) {
        return c.json(
          {
            error: {
              code: 'AUTH_UNAVAILABLE',
              message: 'Authentication temporarily unavailable',
              requestId,
            },
          },
          503
        );
      }

      const { deleteSessionForUser } = await import('../repositories/accounts');
      const deleted = await deleteSessionForUser(db, sessionId, userId);
      if (!deleted) {
        return c.json(
          {
            error: {
              code: 'NOT_FOUND',
              message: 'Session not found',
              requestId,
            },
          },
          404
        );
      }

      await writeBestEffortAudit(db, {
        actorUserId: actor.id,
        action: 'session.revoked',
        resourceType: 'session',
        resourceId: sessionId,
        requestId,
        metadata: { targetUserId: userId },
      });
      logInfo('auth.session_revoked', {
        requestId,
        actorId: actor.id,
        targetUserId: userId,
        sessionId,
      });

      return c.json({
        message: 'Session revoked successfully',
      });
    }
  );

  // Admin-only: list one target user's active sessions from the database.
  routes.get(
    '/sessions',
    requireAuth,
    requireRole('admin'),
    zValidator('query', adminSessionListQuerySchema),
    async (c) => {
      const db = c.get('db');
      const requestId = c.get('requestId');
      const { userId, page, pageSize } = c.req.valid('query');

      if (!db) {
        return c.json(
          {
            error: {
              code: 'AUTH_UNAVAILABLE',
              message: 'Authentication temporarily unavailable',
              requestId,
            },
          },
          503
        );
      }

      const { getUserById } = await import('../repositories/people');
      const target = await getUserById(db, userId);
      if (!target) {
        return c.json(
          {
            error: {
              code: 'NOT_FOUND',
              message: 'User not found',
              requestId,
            },
          },
          404
        );
      }

      const { listSessionsForUserPage } = await import('../repositories/accounts');
      const { rows, total } = await listSessionsForUserPage(db, userId, {
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });

      return c.json({
        sessions: rows.map(toPublicSession),
        page,
        pageSize,
        total,
      });
    }
  );

  return routes;
}

// Public response shapes: never include provider credentials (session tokens).
function toPublicUser(user: User) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    emailVerified: user.emailVerified,
    image: user.image,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

function toPublicSession(session: Session) {
  return {
    id: session.id,
    userId: session.userId,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    expiresAt: session.expiresAt,
    ipAddress: session.ipAddress,
    userAgent: session.userAgent,
  };
}

function providerErrorCode(err: unknown): string | undefined {
  if (!isAPIError(err)) return undefined;
  const body = (err as { body?: { code?: unknown } }).body;
  return typeof body?.code === 'string' ? body.code : undefined;
}

function clearAuthCookies(c: { header: (_name: string, _value: string, _options?: { append?: boolean }) => void }, auth: Auth) {
  let cookies: ReturnType<typeof getCookies>;
  try {
    cookies = getCookies(auth.options);
  } catch {
    return;
  }

  for (const cookie of [
    cookies.sessionToken,
    cookies.sessionData,
    cookies.dontRememberToken,
    cookies.accountData,
  ]) {
    const attributes = cookie.attributes;
    const parts = [`${cookie.name}=`, 'Max-Age=0', `Path=${attributes.path || '/'}`];

    if (attributes.httpOnly) parts.push('HttpOnly');
    if (attributes.secure) parts.push('Secure');
    if (attributes.sameSite) {
      const sameSite =
        attributes.sameSite.charAt(0).toUpperCase() +
        attributes.sameSite.slice(1).toLowerCase();
      parts.push(`SameSite=${sameSite}`);
    }
    if (attributes.domain) parts.push(`Domain=${attributes.domain}`);

    c.header('Set-Cookie', parts.join('; '), { append: true });
  }
}

// Validation schemas (defined at bottom to avoid forward reference issues)

const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .email('Invalid email address')
    .transform((email) => email.toLowerCase()),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must be at most 128 characters'),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters')
    .max(128, 'Password must be at most 128 characters'),
});

const adminSessionListQuerySchema = z.object({
  userId: z.string().uuid('Invalid user id'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const revokeSessionSchema = z.strictObject({
  userId: z.string().uuid('Invalid user id'),
  sessionId: z.string().uuid('Invalid session id'),
});
