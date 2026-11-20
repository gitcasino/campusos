// API routes: student and faculty profiles (/api/v1/...).

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth/middleware';
import * as people from '../services/people';
import { listQueryFromRequest } from '../lib/pagination';
import { authCtxFor, type RouteVariables } from '../lib/auth-context';
import {
  emailSchema,
  nameSchema,
  phoneSchema,
  semesterSchema,
  uuidReferenceSchema,
  uuidSchema,
} from '../lib/validation';
import type { Env } from '../index';

const studentPatchSchema = z.object({
  firstName: nameSchema.optional(),
  lastName: nameSchema.optional(),
  dateOfBirth: z.string().date().optional(),
  email: emailSchema.optional(),
  phone: phoneSchema.optional(),
  programId: uuidReferenceSchema.optional(),
  currentSemester: semesterSchema.optional(),
  admissionYear: z.number().int().min(1950).max(2100).optional(),
  enrollmentStatus: z.enum(['active', 'suspended', 'graduated', 'withdrawn', 'archived']).optional(),
});

const facultyPatchSchema = z.object({
  firstName: nameSchema.optional(),
  lastName: nameSchema.optional(),
  email: emailSchema.optional(),
  phone: phoneSchema.optional(),
  department: z.string().max(120).optional(),
  employmentStatus: z.enum(['active', 'on_leave', 'terminated', 'retired']).optional(),
});

const profilePatchSchema = z.object({
  firstName: nameSchema.optional(),
  lastName: nameSchema.optional(),
  phone: phoneSchema,
  dateOfBirth: z.union([z.string().date(), z.literal('')]).optional(),
  bio: z.string().max(500).optional(),
});

export function createPeopleRoutes() {
  const routes = new Hono<{ Bindings: Env; Variables: RouteVariables }>();

  routes.use('*', requireAuth);

  // ------------------------------------------------------------------
  // Own profile (any authenticated role; spec.md §4.3)
  // ------------------------------------------------------------------
  routes.get('/profile', async (c) => {
    const ctx = authCtxFor(c);
    const user = c.get('user')!;
    return c.json({ profile: await people.getOwnProfile(ctx, user.id) });
  });

  routes.patch('/profile', zValidator('json', profilePatchSchema), async (c) => {
    const ctx = authCtxFor(c);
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
      const ctx = authCtxFor(c);
      const query = listQueryFromRequest(c);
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
    const ctx = authCtxFor(c);
    const user = c.get('user')!;
    const studentProfile = await people.getOwnStudent(ctx, user.id);
    return c.json({ student: studentProfile });
  });

  routes.get(
    '/students/:id',
    requireRole('admin', 'faculty'),
    zValidator('param', z.object({ id: uuidSchema })),
    async (c) => {
      const ctx = authCtxFor(c);
      const studentProfile = await people.getStudent(ctx, c.req.valid('param').id);
      return c.json({ student: studentProfile });
    }
  );

  routes.patch(
    '/students/:id',
    requireRole('admin'),
    zValidator('json', studentPatchSchema),
    zValidator('param', z.object({ id: uuidSchema })),
    async (c) => {
      const ctx = authCtxFor(c);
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
      const ctx = authCtxFor(c);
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
      const ctx = authCtxFor(c);
      const query = listQueryFromRequest(c);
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
      const ctx = authCtxFor(c);
      const row = await people.getFaculty(ctx, c.req.valid('param').id);
      return c.json({ faculty: row });
    }
  );

  routes.patch(
    '/faculty/:id',
    requireRole('admin'),
    zValidator('json', facultyPatchSchema),
    zValidator('param', z.object({ id: uuidSchema })),
    async (c) => {
      const ctx = authCtxFor(c);
      const updated = await people.updateFaculty(ctx, c.req.valid('param').id, c.req.valid('json'));
      return c.json({ faculty: updated });
    }
  );

  return routes;
}
