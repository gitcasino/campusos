// Authentication routes for CampusOS API
// Per spec.md: /api/v1/auth endpoints

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { hashPassword } from 'better-auth/crypto';
import type { Auth, Session, User } from './config';
import { authMiddleware, requireAuth, requireRole } from './middleware';
import { createRateLimiter } from '../lib/rateLimit';
import { logInfo, logWarn, errorSummary } from '../lib/log';
import type { Database } from '../db/client';

type AuthVariables = {
  user?: User;
  session?: Session;
  requestId: string;
  db?: Database;
};

// Per-route rate limits (spec.md §16: login/registration/password endpoints).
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
  const registerLimiter = createRateLimiter<{ Variables: AuthVariables }>({
    name: 'auth-register',
    limit: 20,
    windowMs: RATE_WINDOW_MS,
    code: 'AUTH_RATE_LIMITED',
  });
  const passwordLimiter = createRateLimiter<{ Variables: AuthVariables }>({
    name: 'auth-password',
    limit: 10,
    windowMs: RATE_WINDOW_MS,
    code: 'AUTH_RATE_LIMITED',
  });
  const resetLimiter = createRateLimiter<{ Variables: AuthVariables }>({
    name: 'auth-reset',
    limit: 30,
    windowMs: RATE_WINDOW_MS,
    code: 'AUTH_RATE_LIMITED',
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
      // db is set by the main middleware in index.ts (absent only in tests).
      const db = c.get('db');

      if (db) {
        try {
          // Disabled accounts must not authenticate (spec.md §6/§4.3).
          const { getUserByEmail } = await import('../repositories/people');
          const account = await getUserByEmail(db, email);
          if (account?.disabledAt) {
            await audit(db, {
              actorUserId: account.id,
              action: 'auth.failure',
              resourceType: 'user',
              resourceId: account.id,
              requestId,
              metadata: { reason: 'account_disabled', email },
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
        }
      }

      try {
        const result = await auth.api.signInEmail({
          body: { email, password },
          headers: c.req.raw.headers,
          returnHeaders: true,
        });

        const data = result.response;
        if (!data?.user) {
          await audit(db, { actorUserId: null, action: 'auth.failure', resourceType: 'user', requestId, metadata: { email } });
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
        await audit(db, {
          actorUserId: data.user.id,
          action: 'user.login',
          resourceType: 'user',
          resourceId: data.user.id,
          requestId,
        });
        logInfo('auth.login', { requestId, userId: data.user.id });

        return c.json({
          user: data.user,
          token: data.token,
        });
      } catch (err) {
        // Better Auth throws on invalid credentials; map to the stable
        // INVALID_CREDENTIALS contract instead of an opaque 500.
        await audit(db, {
          actorUserId: null,
          action: 'auth.failure',
          resourceType: 'user',
          requestId,
          metadata: { email },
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

  // POST /api/v1/auth/register
  routes.post(
    '/register',
    registerLimiter,
    zValidator('json', registerSchema),
    async (c) => {
      const auth = getAuth(c);
      const { name, email, password } = c.req.valid('json');
      // db is set by the main middleware in index.ts
      const db = c.get('db');

      try {
        const result = await auth.api.signUpEmail({
          body: { name, email, password },
          headers: c.req.raw.headers,
          returnHeaders: true,
        });

        forwardAuthCookies(c, result.headers);

        // Auto-create student profile so student-scoped pages (dashboard,
        // timetable, exams, results, fees, assignments) have a row to join on.
        // Best-effort: if it fails the account is still created; admin can
        // complete the profile later via /api/v1/people/students.
        // Dynamic import: services/people pulls in @campusos/db (resolved via
        // tsconfig paths by the wrangler bundle, but not by the test runner).
        if (db) {
          try {
            const { createStudent } = await import('../services/people');
            const userId = result.response.user.id;
            const parts = name.trim().split(/\s+/);
            const firstName = parts[0] || 'Student';
            const lastName = parts.slice(1).join(' ') || 'User';
            const [nameLocal] = email.split('@');
            await createStudent(
              {
                db,
                actorUserId: userId,
                requestId: c.get('requestId') as string,
              },
              {
                userId,
                registrationNumber: `STU-${nameLocal.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12)}`,
                firstName,
                lastName,
                email,
                currentSemester: 1,
              }
            );
          } catch {
            // Profile already exists or creation failed — proceed anyway.
          }
        }

        return c.json(
          {
            user: result.response.user,
            token: result.response.token,
          },
          201
        );
      } catch {
        return c.json(
          {
            error: {
              code: 'REGISTRATION_FAILED',
              message: 'Email already registered or registration failed',
              requestId: c.get('requestId'),
            },
          },
          409
        );
      }
    }
  );

  // POST /api/v1/auth/logout
  routes.post('/logout', requireAuth, async (c) => {
    const auth = getAuth(c);

    const result = await auth.api.signOut({
      headers: c.req.raw.headers,
      returnHeaders: true,
    });

    // Clearing cookies arrives on the signOut response headers.
    if (result?.headers) forwardAuthCookies(c, result.headers);

    return c.json({
      message: 'Logged out successfully',
    });
  });

  // GET /api/v1/auth/me
  routes.get('/me', requireAuth, (c) => {
    const user = c.get('user') as User;
    const session = c.get('session') as Session;

    return c.json({
      user,
      session,
    });
  });

  // POST /api/v1/auth/change-password
  routes.post(
    '/change-password',
    passwordLimiter,
    requireAuth,
    zValidator('json', changePasswordSchema),
    async (c) => {
      const auth = getAuth(c);
      const { currentPassword, newPassword } = c.req.valid('json');
      const db = c.get('db');
      const user = c.get('user') as User;
      const requestId = c.get('requestId');

      try {
        await auth.api.changePassword({
          body: { currentPassword, newPassword },
          headers: c.req.raw.headers,
        });

        await audit(db, {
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
      } catch {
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
      logInfo('auth.session_revoked', { requestId, userId: user.id, sessionId: id });
      return c.json({ message: 'Session revoked' });
    }
  );

  // ------------------------------------------------------------------
  // Admin-mediated password reset (spec.md §4/§6: no public reset flow;
  // admins set a new password and all sessions are revoked).
  // ------------------------------------------------------------------
  routes.post(
    '/reset-password',
    requireAuth,
    requireRole('admin'),
    resetLimiter,
    zValidator('json', resetPasswordSchema),
    async (c) => {
      const db = c.get('db');
      const requestId = c.get('requestId');
      const actor = c.get('user') as User;
      const { userId, newPassword } = c.req.valid('json');

      if (!db) {
        return c.json({ error: { code: 'INTERNAL_SERVER_ERROR', message: 'Database unavailable', requestId } }, 500);
      }

      const { getUserById } = await import('../repositories/people');
      const target = await getUserById(db, userId);
      if (!target) {
        return c.json({ error: { code: 'NOT_FOUND', message: 'User not found', requestId } }, 404);
      }

      const hashed = await hashPassword(newPassword);
      const { upsertCredentialPassword, deleteSessionsForUser } = await import('../repositories/accounts');
      await upsertCredentialPassword(db, userId, hashed);
      // A reset invalidates every existing session for the account.
      await deleteSessionsForUser(db, userId);

      const { writeAudit } = await import('../lib/audit');
      await writeAudit(db, {
        actorUserId: actor.id,
        action: 'user.password_reset',
        resourceType: 'user',
        resourceId: userId,
        requestId,
        metadata: { targetEmail: target.email },
      });
      logInfo('auth.password_reset', { requestId, actorId: actor.id, userId });

      return c.json({ message: 'Password reset successfully; all sessions revoked' });
    }
  );

  // Admin-only: revoke user session
  routes.post(
    '/revoke-session',
    requireAuth,
    requireRole('admin'),
    zValidator('json', revokeSessionSchema),
    async (c) => {
      const auth = getAuth(c);
      const { token } = c.req.valid('json');

      await auth.api.revokeSession({
        body: { token },
        headers: c.req.raw.headers,
      });

      return c.json({
        message: 'Session revoked successfully',
      });
    }
  );

  // Admin-only: list all sessions
  routes.get(
    '/sessions',
    requireAuth,
    requireRole('admin'),
    async (c) => {
      const auth = getAuth(c);
      const sessions = await auth.api.listSessions({
        headers: c.req.raw.headers,
      });

      return c.json({
        sessions,
      });
    }
  );

  return routes;
}

// Audit helper: never blocks or fails the auth flow (spec.md §8).
async function audit(
  db: Database | undefined,
  input: {
    actorUserId: string | null;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    requestId?: string | null;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  if (!db) return;
  try {
    const { writeAudit } = await import('../lib/audit');
    await writeAudit(db, input);
  } catch (err) {
    logWarn('audit.write_failed', { action: input.action, ...errorSummary(err) });
  }
}

// Validation schemas (defined at bottom to avoid forward reference issues)

// Better Auth sets session cookies via response headers of its internal API
// calls; forward them onto our own response so cookie-based clients keep
// their session (workers runtime exposes Headers.getSetCookie).
const forwardAuthCookies = (
  c: { header: (name: string, value: string, options?: { append?: boolean }) => void },
  headers: Headers
) => {
  const headerish = headers as unknown as { getSetCookie?: () => string[] };
  const baker = typeof headerish.getSetCookie === 'function' ? headerish.getSetCookie() : [];
  for (const cookie of baker) {
    if (cookie) c.header('Set-Cookie', cookie, { append: true });
  }
};

const loginSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

// Strict: unrecognized keys (e.g. client-supplied role) are rejected outright
const registerSchema = z.strictObject({
  name: z.string().min(1, 'Name is required').max(255),
  email: z.string().email('Invalid email address'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z.string().min(8, 'New password must be at least 8 characters'),
});

const resetPasswordSchema = z.object({
  userId: z.string().uuid('Invalid user id'),
  newPassword: z.string().min(8, 'New password must be at least 8 characters'),
});

const revokeSessionSchema = z.object({
  token: z.string().min(1, 'Token is required'),
});
