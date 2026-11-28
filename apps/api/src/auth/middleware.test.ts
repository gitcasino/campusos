// Authentication middleware tests

import { afterAll, beforeEach, describe, it, expect, vi } from 'vitest';
import { Hono } from 'hono';
import { authMiddleware, requireAuth, requireRole } from './middleware';
import type { Auth, Session, User } from './config';
import { writeBestEffortAudit } from '../lib/audit';
import type { Database } from '../db/client';

vi.mock('../lib/audit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/audit')>();
  return { ...actual, writeBestEffortAudit: vi.fn(async () => true) };
});

const warnSpy = vi.hoisted(() => vi.spyOn(console, 'warn').mockImplementation(() => {}));

// Mock auth instance
const createMockAuth = (user?: User | null, session?: Session | null) => ({
  api: {
    getSession: vi.fn().mockResolvedValue(
      user && session ? { user, session } : null
    ),
  },
} as unknown as Auth);

const createTestDb = (result: 'active' | 'disabled' | 'throw' = 'active') =>
  ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            if (result === 'throw') throw new Error('database unavailable');
            return result === 'disabled' ? [{ disabledAt: new Date() }] : [];
          },
        }),
      }),
    }),
  }) as unknown as Database;

const createTestApp = (auth: Auth, db: Database | null = createTestDb()) => {
  const app = new Hono<{
    Variables: { user?: User; session?: Session; requestId: string; db?: Database };
  }>();
  app.use('*', async (c, next) => {
    c.set('requestId', 'test-request-id');
    if (db) c.set('db', db);
    await next();
  });
  app.use('*', authMiddleware(auth));
  app.get('/protected', requireAuth, (c) => c.json({ user: c.get('user') }));
  app.get('/admin', requireAuth, requireRole('admin'), (c) => c.json({ admin: true }));
  app.get('/faculty', requireAuth, requireRole('faculty'), (c) => c.json({ faculty: true }));
  app.get('/student', requireAuth, requireRole('student'), (c) => c.json({ student: true }));
  return app;
};

const mockUser: User = {
  id: 'user-123',
  name: 'Test User',
  email: 'test@example.com',
  emailVerified: false,
  image: null,
  role: 'student',
  createdAt: new Date('2026-10-25T15:03:21.509Z'),
  updatedAt: new Date('2026-10-25T15:03:21.509Z'),
};

const mockAdminUser: User = {
  ...mockUser,
  id: 'admin-123',
  email: 'admin@example.com',
  role: 'admin',
};

const mockFacultyUser: User = {
  ...mockUser,
  id: 'faculty-123',
  email: 'faculty@example.com',
  role: 'faculty',
};

const mockSession: Session = {
  id: 'session-123',
  expiresAt: new Date(Date.now() + 86400000),
  token: 'token-123',
  createdAt: new Date(),
  updatedAt: new Date(),
  ipAddress: '127.0.0.1',
  userAgent: 'test-agent',
  userId: 'user-123',
};

afterAll(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.clearAllMocks();
});

function denialLog(reason: string) {
  return expect.objectContaining({
    level: 'warn',
    event: 'auth.request_denied',
    requestId: 'test-request-id',
    reason,
  });
}

function loggedWarnings() {
  return warnSpy.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
}

describe('Auth Middleware', () => {
  describe('authMiddleware', () => {
    it('should populate user and session when valid session exists', async () => {
      const auth = createMockAuth(mockUser, mockSession);
      const app = createTestApp(auth);

      const res = await app.request('/protected', {
        headers: { cookie: 'session=valid' },
      });

      expect(res.status).toBe(200);
      const body = (await res.json()) as { user: User };
      expect(body.user).toMatchObject({
        id: mockUser.id,
        name: mockUser.name,
        email: mockUser.email,
        emailVerified: mockUser.emailVerified,
        image: mockUser.image,
        role: mockUser.role,
      });
      expect(body.user.createdAt).toBeDefined();
      expect(body.user.updatedAt).toBeDefined();
    });

    it('should not populate user when session is invalid', async () => {
      const auth = createMockAuth(null, null);
      const app = createTestApp(auth);

      const res = await app.request('/protected', {
        headers: { cookie: 'session=invalid' },
      });

      expect(res.status).toBe(401);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('UNAUTHENTICATED');
    });
  });

  describe('requireAuth', () => {
    it('should allow access with valid session', async () => {
      const auth = createMockAuth(mockUser, mockSession);
      const app = createTestApp(auth);

      const res = await app.request('/protected');

      expect(res.status).toBe(200);
      const body = (await res.json()) as { user: User };
      expect(body.user.id).toBe('user-123');
    });

    it('should reject access without session', async () => {
      const auth = createMockAuth(null, null);
      const app = createTestApp(auth);

      const res = await app.request('/protected');

      expect(res.status).toBe(401);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('UNAUTHENTICATED');
      expect(writeBestEffortAudit).not.toHaveBeenCalled();
      expect(loggedWarnings()).toContainEqual(denialLog('unauthenticated'));
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(mockUser.id);
    });

    it('should reject access when the account is disabled', async () => {
      const auth = createMockAuth(mockUser, mockSession);
      const app = createTestApp(auth, createTestDb('disabled'));

      const res = await app.request('/protected');

      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('ACCOUNT_DISABLED');
      expect(writeBestEffortAudit).not.toHaveBeenCalled();
      expect(loggedWarnings()).toContainEqual(denialLog('account_disabled'));
    });

    it('should fail closed when the disabled lookup throws', async () => {
      const auth = createMockAuth(mockUser, mockSession);
      const app = createTestApp(auth, createTestDb('throw'));

      const res = await app.request('/protected');

      expect(res.status).toBe(503);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('AUTH_UNAVAILABLE');
      expect(writeBestEffortAudit).not.toHaveBeenCalled();
      expect(loggedWarnings()).toContainEqual(denialLog('disabled_check_failed'));
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('database unavailable');
    });

    it('should fail closed when the database context is unavailable', async () => {
      const auth = createMockAuth(mockUser, mockSession);
      const app = createTestApp(auth, null);

      const res = await app.request('/protected');

      expect(res.status).toBe(503);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('AUTH_UNAVAILABLE');
      expect(writeBestEffortAudit).not.toHaveBeenCalled();
      expect(loggedWarnings()).toContainEqual(denialLog('auth_unavailable'));
    });
  });

  describe('requireRole', () => {
    it('should warn without auditing when no user is present', async () => {
      const auth = createMockAuth(null, null);
      const app = createTestApp(auth);

      const res = await app.request('/admin');

      expect(res.status).toBe(401);
      expect(writeBestEffortAudit).not.toHaveBeenCalled();
      expect(loggedWarnings()).toContainEqual(denialLog('unauthenticated'));
    });

    it('should allow admin access to admin route', async () => {
      const auth = createMockAuth(mockAdminUser, mockSession);
      const app = createTestApp(auth);

      const res = await app.request('/admin');

      expect(res.status).toBe(200);
    });

    it('should deny student access to admin route and audit the denial', async () => {
      const auth = createMockAuth(mockUser, mockSession);
      const app = createTestApp(auth);

      const res = await app.request('/admin');

      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('FORBIDDEN');
      expect(writeBestEffortAudit).toHaveBeenCalledTimes(1);
      expect(vi.mocked(writeBestEffortAudit).mock.calls[0][1]).toEqual({
        actorUserId: mockUser.id,
        action: 'auth.access_denied',
        resourceType: 'user',
        resourceId: mockUser.id,
        requestId: 'test-request-id',
        role: 'student',
        outcome: 'denied',
        metadata: { reason: 'insufficient_permissions' },
      });
      expect(JSON.stringify(vi.mocked(writeBestEffortAudit).mock.calls)).not.toContain(
        mockUser.email
      );
      expect(JSON.stringify(vi.mocked(writeBestEffortAudit).mock.calls)).not.toContain(
        mockSession.token
      );
    });

    it('should allow faculty access to faculty route', async () => {
      const auth = createMockAuth(mockFacultyUser, mockSession);
      const app = createTestApp(auth);

      const res = await app.request('/faculty');

      expect(res.status).toBe(200);
    });

    it('should deny student access to faculty route', async () => {
      const auth = createMockAuth(mockUser, mockSession);
      const app = createTestApp(auth);

      const res = await app.request('/faculty');

      expect(res.status).toBe(403);
      expect(vi.mocked(writeBestEffortAudit).mock.calls[0][1]).toEqual(
        expect.objectContaining({
          actorUserId: mockUser.id,
          action: 'auth.access_denied',
          outcome: 'denied',
        })
      );
    });

    it('should allow student access to student route', async () => {
      const auth = createMockAuth(mockUser, mockSession);
      const app = createTestApp(auth);

      const res = await app.request('/student');

      expect(res.status).toBe(200);
    });

    it('should deny admin access to student route (exact role match required)', async () => {
      const auth = createMockAuth(mockAdminUser, mockSession);
      const app = createTestApp(auth);

      const res = await app.request('/student');

      expect(res.status).toBe(403);
      expect(vi.mocked(writeBestEffortAudit).mock.calls[0][1]).toEqual(
        expect.objectContaining({
          actorUserId: mockAdminUser.id,
          action: 'auth.access_denied',
          role: 'admin',
          outcome: 'denied',
        })
      );
    });
  });
});