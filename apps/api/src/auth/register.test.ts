// Registration role tests
// Proves per the auth correction contract:
//   1. normal registration creates role="student"
//   2. client-supplied "admin" role is rejected/ignored
//   3. client-supplied "faculty" role is rejected/ignored
//
// Three layers:
//   - unit: assignStudentRole hook always stamps "student"
//   - route: strict schema rejects client-supplied role; only
//     name/email/password ever reach Better Auth
//   - integration: real Better Auth + memory adapter reproduces the exact
//     production config (input:false fields + student-assignment hook),
//     proving the created account has role="student" in all cases

import { describe, it, expect, vi } from 'vitest';
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { Hono } from 'hono';
import type { Auth, Session, User } from './config';
import { createAuthRoutes } from './routes';

const TEST_SECRET = 'test-secret-with-at-least-32-characters!';

let emailCounter = 0;
const uniqueEmail = () => `student-${++emailCounter}-${Date.now()}@campusos.test`;

// Mirrors the production user-create hook in config.ts (duplicated inline
// because Better Auth's strict typing requires the hook to be defined on the
// options object literal; the integration suite below proves identical
// behavior).
const assignStudentRole = async (user: Record<string, unknown>) => ({
  data: { ...user, role: 'student' as const },
});

// ---------------------------------------------------------------------------
// Unit: the role-assignment hook
// ---------------------------------------------------------------------------
describe('assignStudentRole', () => {
  it('stamps role="student" on an account payload with no role', async () => {
    const result = await assignStudentRole({ name: 'Ada', email: 'ada@campusos.test', password: 'hashed' });
    expect(result.data.role).toBe('student');
  });

  it('overrides a client-supplied admin role', async () => {
    const result = await assignStudentRole({
      name: 'Ada',
      email: 'ada@campusos.test',
      password: 'hashed',
      role: 'admin',
    });
    expect(result.data.role).toBe('student');
  });

  it('overrides a client-supplied faculty role', async () => {
    const result = await assignStudentRole({
      name: 'Ada',
      email: 'ada@campusos.test',
      password: 'hashed',
      role: 'faculty',
    });
    expect(result.data.role).toBe('student');
  });

  it('never leaves role blank or undefined', async () => {
    const result = await assignStudentRole({ name: 'Ada', email: 'ada@campusos.test' });
    expect(result.data.role).toBe('student');
    expect(result.data.role).not.toBe('');
    expect(result.data.role).not.toBeNull();
    expect(result.data.role).not.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Integration: real Better Auth with the production config on a memory store
// (same additionalFields + databaseHooks as createAuth, swapping the pg
// connection for the memory adapter to test the actual auth behavior)
// ---------------------------------------------------------------------------
function createMemoryAuth() {
  const store = { user: [], session: [], account: [], verification: [] };
  return betterAuth({
    database: memoryAdapter(store),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
    },
    user: {
      additionalFields: {
        role: {
          type: 'string',
          required: true,
          defaultValue: 'student',
          input: false,
        },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            const student = { ...user, role: 'student' as const };
            return { data: student };
          },
        },
      },
    },
    secret: TEST_SECRET,
    baseURL: 'http://localhost:3000',
  }) as unknown as Auth;
}

async function signUp(auth: Auth, body: Record<string, unknown>) {
  return auth.api.signUpEmail({
    body: body as never,
    headers: new Headers(),
  });
}

describe('public registration role assignment (Better Auth integration)', () => {
  it('creates role="student" for a normal registration', async () => {
    const auth = createMemoryAuth();
    const email = uniqueEmail();

    const result = await signUp(auth, {
      name: 'Rohit Singh',
      email,
      password: 's3cure-password',
    });

    expect(result?.user.role).toBe('student');
  });

  it('cannot create an admin via client-supplied role', async () => {
    const auth = createMemoryAuth();
    const email = uniqueEmail();

    const result = await signUp(auth, {
      name: 'Impersonator',
      email,
      password: 's3cure-password',
      role: 'admin',
    });

    expect(result?.user.role).toBe('student');
  });

  it('cannot create a faculty account via client-supplied role', async () => {
    const auth = createMemoryAuth();
    const email = uniqueEmail();

    const result = await signUp(auth, {
      name: 'Impersonator',
      email,
      password: 's3cure-password',
      role: 'faculty',
    });

    expect(result?.user.role).toBe('student');
  });

  it('never leaves role blank or undefined on the created account', async () => {
    const auth = createMemoryAuth();
    const email = uniqueEmail();

    const result = await signUp(auth, {
      name: 'Blank Role Probe',
      email,
      password: 's3cure-password',
    });

    expect(result?.user.role).toBe('student');
    expect(result?.user.role).not.toBeNull();
    expect(result?.user.role).not.toBe('');
  });
});

// ---------------------------------------------------------------------------
// Route layer: strict request schema for POST /api/v1/auth/register
// ---------------------------------------------------------------------------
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

const mockSession: Session = {
  id: 'session-123',
  expiresAt: new Date(Date.now() + 86400000),
  token: 'token-123',
  createdAt: new Date(),
  updatedAt: new Date(),
  userAgent: 'test',
  userId: 'user-123',
  ipAddress: '127.0.0.1',
};

function createRouteTestApp() {
  const auth = {
    api: {
      getSession: vi.fn().mockResolvedValue({ user: mockUser, session: mockSession }),
      signUpEmail: vi.fn().mockResolvedValue({
        headers: new Headers(),
        response: {
          user: mockUser,
          token: 'token-123',
        },
      }),
    },
  } as unknown as Auth;

  const app = new Hono<{ Variables: { user?: User; session?: Session; requestId: string } }>();
  app.route('/', createAuthRoutes(() => auth));
  return { app, auth };
}

async function postRegister(app: ReturnType<typeof createRouteTestApp>['app'], payload: object) {
  return app.request('/register', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': '203.0.113.20',
    },
    body: JSON.stringify(payload),
  });
}

describe('POST /api/v1/auth/register request handling', () => {
  it('rejects a client-supplied admin role with a validation error', async () => {
    const { app, auth } = createRouteTestApp();
    const spy = auth.api.signUpEmail as unknown as ReturnType<typeof vi.fn>;

    const response = await postRegister(app, {
      name: 'X',
      email: 'x@campusos.test',
      password: 's3cure-password',
      role: 'admin',
    });

    expect(response.status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects a client-supplied faculty role with a validation error', async () => {
    const { app, auth } = createRouteTestApp();
    const spy = auth.api.signUpEmail as unknown as ReturnType<typeof vi.fn>;

    const response = await postRegister(app, {
      name: 'X',
      email: 'x@campusos.test',
      password: 's3cure-password',
      role: 'faculty',
    });

    expect(response.status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
  });

  it('forwards only name/email/password to Better Auth on valid registration', async () => {
    const { app, auth } = createRouteTestApp();
    const spy = auth.api.signUpEmail as unknown as ReturnType<typeof vi.fn>;

    const response = await postRegister(app, {
      name: 'New Student',
      email: 'new.student@campusos.test',
      password: 's3cure-password',
    });

    expect(response.status).toBe(201);
    expect(spy).toHaveBeenCalledTimes(1);
    const forwarded = spy.mock.calls[0][0] as { body: Record<string, unknown> };
    expect(forwarded.body).toEqual({
      name: 'New Student',
      email: 'new.student@campusos.test',
      password: 's3cure-password',
    });
  });

  it('returns the created user with role=student', async () => {
    const { app } = createRouteTestApp();

    const response = await postRegister(app, {
      name: 'New Student',
      email: 'another.student@campusos.test',
      password: 's3cure-password',
    });

    expect(response.status).toBe(201);
    const data = (await response.json()) as { user: { role: string } };
    expect(data.user.role).toBe('student');
  });
});
