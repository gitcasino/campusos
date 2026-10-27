// API routes: students, faculty, admin user accounts (/api/v1/...).

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth/middleware';
import * as people from '../services/people';
import { listQuerySchema } from '../lib/pagination';
import type { Env } from '../index';
import type { User, Session } from '../auth/config';
import type { Database } from '../db/client';

type V = {
  user?: User;
  session?: Session;
  requestId: string;
  db: Database;
};

const uuidSchema = z.string().uuid('Invalid id');

const studentCreateSchema = z.object({
  userId: z.string().uuid(),
  registrationNumber: z.string().min(1).max(64),
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  dateOfBirth: z.string().date().optional(),
  email: z.string().email(),
  phone: z.string().max(32).optional(),
  programId: z.string().uuid().optional(),
  currentSemester: z.number().int().min(1).max(20).optional(),
  admissionYear: z.number().int().min(1950).max(2100).optional(),
  enrollmentStatus: z.enum(['active', 'suspended', 'graduated', 'withdrawn', 'archived']).optional(),
});

const studentPatchSchema = studentCreateSchema.partial().omit({ userId: true, registrationNumber: true });

const facultyCreateSchema = z.object({
  userId: z.string().uuid(),
  staffId: z.string().min(1).max(64),
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  email: z.string().email(),
  phone: z.string().max(32).optional(),
  department: z.string().max(120).optional(),
  employmentStatus: z.enum(['active', 'on_leave', 'terminated', 'retired']).optional(),
});

const facultyPatchSchema = facultyCreateSchema.partial().omit({ userId: true, staffId: true });

const rolePatchSchema = z.object({
  role: z.enum(['admin', 'faculty', 'student']),
});

const profilePatchSchema = z.object({
  firstName: z.string().min(1).max(100).optional(),
  lastName: z.string().min(1).max(100).optional(),
  phone: z.string().max(32).optional(),
  dateOfBirth: z.union([z.string().date(), z.literal('')]).optional(),
  bio: z.string().max(500).optional(),
});

const accountCreateSchema = z.object({
  name: z.string().min(1).max(255),
  email: z.string().email(),
  password: z.string().min(8).max(128),
  role: z.enum(['admin', 'faculty', 'student']),
  staffId: z.string().min(1).max(64).optional(),
  department: z.string().max(120).optional(),
});

function ctxFor(c: { get: (k: string) => unknown }): people.AuthCtx {
  return {
    db: c.get('db') as people.AuthCtx['db'],
    actorUserId: (c.get('user') as { id: string } | undefined)?.id ?? null,
    requestId: c.get('requestId') as string,
    role: ((c.get('user') as { role?: string } | undefined)?.role as people.AuthCtx['role']) ?? null,
  };
}

function queryFor(c: { req: { query: (k: string) => string | undefined } }) {
  const parsed = listQuerySchema.safeParse({
    page: c.req.query('page'),
    pageSize: c.req.query('pageSize'),
    q: c.req.query('q'),
  });
  return parsed.success ? parsed.data : listQuerySchema.parse({});
}

export function createPeopleRoutes() {
  const routes = new Hono<{ Bindings: Env; Variables: V }>();

  routes.use('*', requireAuth);

  // ------------------------------------------------------------------
  // Own profile (any authenticated role; spec.md §4.3)
  // ------------------------------------------------------------------
  routes.get('/profile', async (c) => {
    const ctx = ctxFor(c);
    const user = c.get('user')!;
    return c.json({ profile: await people.getOwnProfile(ctx, user.id) });
  });

  routes.patch('/profile', zValidator('json', profilePatchSchema), async (c) => {
    const ctx = ctxFor(c);
    const user = c.get('user')!;
    const updated = await people.updateOwnProfile(ctx, user.id, c.req.valid('json'));
    return c.json({ profile: updated });
  });

  // ------------------------------------------------------------------
  // Students
  // ------------------------------------------------------------------
  routes.get(
    '/students',
    requireRole('admin', 'faculty'),
    async (c) => {
      const ctx = ctxFor(c);
      const query = queryFor(c);
      const filter: import('../repositories/people').StudentFilter = {
        programId: c.req.query('programId') || undefined,
        semester: c.req.query('semester') ? Number(c.req.query('semester')) : undefined,
        enrollmentStatus: (c.req.query('enrollmentStatus') as 'active' | 'suspended' | 'graduated' | 'withdrawn' | 'archived') || undefined,
        admissionYear: c.req.query('admissionYear') ? Number(c.req.query('admissionYear')) : undefined,
      };
      const result = await people.searchStudents(ctx, query, filter);
      return c.json(result);
    }
  );

  routes.get('/students/me', requireRole('student'), async (c) => {
    const ctx = ctxFor(c);
    const user = c.get('user')!;
    const studentProfile = await people.getOwnStudent(ctx, user.id);
    return c.json({ student: studentProfile });
  });

  routes.get(
    '/students/:id',
    requireRole('admin', 'faculty'),
    zValidator('param', z.object({ id: uuidSchema })),
    async (c) => {
      const ctx = ctxFor(c);
      const studentProfile = await people.getStudent(ctx, c.req.valid('param').id);
      return c.json({ student: studentProfile });
    }
  );

  routes.post(
    '/students',
    requireRole('admin'),
    zValidator('json', studentCreateSchema),
    async (c) => {
      const ctx = ctxFor(c);
      const created = await people.createStudent(ctx, c.req.valid('json'));
      return c.json({ student: created }, 201);
    }
  );

  routes.patch(
    '/students/:id',
    requireRole('admin'),
    zValidator('json', studentPatchSchema),
    zValidator('param', z.object({ id: uuidSchema })),
    async (c) => {
      const ctx = ctxFor(c);
      const updated = await people.updateStudent(ctx, c.req.valid('param').id, c.req.valid('json'));
      return c.json({ student: updated });
    }
  );

  // Archival instead of hard delete (records must survive).
  routes.delete(
    '/students/:id',
    requireRole('admin'),
    zValidator('param', z.object({ id: uuidSchema })),
    async (c) => {
      const ctx = ctxFor(c);
      await people.archiveStudent(ctx, c.req.valid('param').id);
      return c.json({ message: 'Student archived' });
    }
  );

  // ------------------------------------------------------------------
  // Faculty
  // ------------------------------------------------------------------
  routes.get(
    '/faculty',
    requireRole('admin', 'faculty'),
    async (c) => {
      const ctx = ctxFor(c);
      const query = queryFor(c);
      const result = await people.listFaculty(ctx, query, {
        department: c.req.query('department') || undefined,
        employmentStatus: (c.req.query('employmentStatus') as 'active' | 'on_leave' | 'terminated' | 'retired') || undefined,
      });
      return c.json(result);
    }
  );

  routes.get(
    '/faculty/:id',
    requireRole('admin', 'faculty'),
    zValidator('param', z.object({ id: uuidSchema })),
    async (c) => {
      const ctx = ctxFor(c);
      const row = await people.getFaculty(ctx, c.req.valid('param').id);
      return c.json({ faculty: row });
    }
  );

  routes.post(
    '/faculty',
    requireRole('admin'),
    zValidator('json', facultyCreateSchema),
    async (c) => {
      const ctx = ctxFor(c);
      const created = await people.createFaculty(ctx, c.req.valid('json'));
      return c.json({ faculty: created }, 201);
    }
  );

  routes.patch(
    '/faculty/:id',
    requireRole('admin'),
    zValidator('json', facultyPatchSchema),
    zValidator('param', z.object({ id: uuidSchema })),
    async (c) => {
      const ctx = ctxFor(c);
      const updated = await people.updateFaculty(ctx, c.req.valid('param').id, c.req.valid('json'));
      return c.json({ faculty: updated });
    }
  );

  // ------------------------------------------------------------------
  // Admin user accounts (role assignment is an authorized server-side act)
  // ------------------------------------------------------------------
  routes.get('/admin/users', requireRole('admin'), async (c) => {
    const ctx = ctxFor(c);
    const query = queryFor(c);
    const result = await people.listAdminUsers(ctx, query, {
      role: (c.req.query('role') as 'admin' | 'faculty' | 'student') || undefined,
    });
    return c.json(result);
  });

  routes.patch(
    '/admin/users/:id/role',
    requireRole('admin'),
    zValidator('json', rolePatchSchema),
    zValidator('param', z.object({ id: uuidSchema })),
    async (c) => {
      const ctx = ctxFor(c);
      const { id } = c.req.valid('param');
      const { role } = c.req.valid('json');
      if (c.get('user')!.id === id && role !== 'admin') {
        return c.json({ error: { code: 'SELF_DEMOTION_BLOCKED', message: 'Admins cannot change their own role away from admin', requestId: c.get('requestId') } }, 422);
      }
      const updated = await people.setUserRole(ctx, id, role);
      return c.json({ user: updated });
    }
  );

  // Direct staff provisioning (spec.md §4.3: admin-created accounts with a
  // server-controlled role — public registration stays student-only).
  routes.post('/admin/users', requireRole('admin'), zValidator('json', accountCreateSchema), async (c) => {
    const ctx = ctxFor(c);
    const created = await people.createAccount(ctx, c.req.valid('json'));
    return c.json({ user: created }, 201);
  });

  // Deactivation: blocks login and revokes all sessions of the target.
  routes.post(
    '/admin/users/:id/disable',
    requireRole('admin'),
    zValidator('param', z.object({ id: uuidSchema })),
    async (c) => {
      const ctx = ctxFor(c);
      const { id } = c.req.valid('param');
      const user = await people.setAccountDisabled(ctx, id, true);
      return c.json({ user });
    }
  );

  routes.post(
    '/admin/users/:id/enable',
    requireRole('admin'),
    zValidator('param', z.object({ id: uuidSchema })),
    async (c) => {
      const ctx = ctxFor(c);
      const { id } = c.req.valid('param');
      const user = await people.setAccountDisabled(ctx, id, false);
      return c.json({ user });
    }
  );

  routes.delete(
    '/admin/users/:id',
    requireRole('admin'),
    zValidator('param', z.object({ id: uuidSchema })),
    async (c) => {
      const ctx = ctxFor(c);
      await people.deleteAccount(ctx, c.req.valid('param').id);
      return c.json({ message: 'Account deleted' });
    }
  );

  return routes;
}
