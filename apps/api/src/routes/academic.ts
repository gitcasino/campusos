// API routes: academic structure — courses, subjects, offerings,
// faculty-subject assignments + timetable + exams (/api/v1/...).

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth/middleware';
import * as academic from '../services/academic';
import * as schedule from '../services/schedule';
import { listQueryFromRequest } from '../lib/pagination';
import * as scopeLib from '../lib/scope';
import { authCtxFor, type RouteVariables } from '../lib/auth-context';
import {
  durationSemestersSchema,
  semesterSchema,
  uuidSchema as uuid,
  weekdaySchema as weekday,
} from '../lib/validation';
import type { Env } from '../index';

export function createAcademicRoutes() {
  const routes = new Hono<{ Bindings: Env; Variables: RouteVariables }>();
  routes.use('*', requireAuth);

  // Courses (programs) ---------------------------------------------------
  routes.get('/courses', async (c) => {
    const query = listQueryFromRequest(c);
    const isActive = c.req.query('isActive') === undefined ? undefined : c.req.query('isActive') === 'true';
    return c.json(await academic.listCourses(authCtxFor(c), query, { isActive }));
  });

  const courseSchema = z.object({
    code: z.string().min(1).max(32),
    name: z.string().min(1).max(160),
    description: z.string().max(2000).optional(),
    durationSemesters: durationSemestersSchema,
    isActive: z.boolean().optional(),
  });

  routes.post('/courses', requireRole('admin'), zValidator('json', courseSchema), async (c) => {
    const created = await academic.createCourse(authCtxFor(c), c.req.valid('json'));
    return c.json({ course: created }, 201);
  });

  routes.patch('/courses/:id', requireRole('admin'), zValidator('json', courseSchema.partial()), zValidator('param', z.object({ id: uuid })), async (c) => {
    const updated = await academic.updateCourse(authCtxFor(c), c.req.valid('param').id, c.req.valid('json'));
    return c.json({ course: updated });
  });

  // Archival instead of hard delete (students reference programs).
  routes.delete('/courses/:id', requireRole('admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    const updated = await academic.updateCourse(authCtxFor(c), c.req.valid('param').id, { isActive: false });
    return c.json({ course: updated, message: 'Program archived' });
  });

  // Subjects ---------------------------------------------------------------
  routes.get('/subjects', async (c) => {
    const query = listQueryFromRequest(c);
    const isActive = c.req.query('isActive') === undefined ? undefined : c.req.query('isActive') === 'true';
    return c.json(await academic.listSubjects(authCtxFor(c), query, { isActive }));
  });

  const subjectSchema = z.object({
    code: z.string().min(1).max(32),
    name: z.string().min(1).max(160),
    description: z.string().max(2000).optional(),
    isActive: z.boolean().optional(),
  });

  routes.post('/subjects', requireRole('admin'), zValidator('json', subjectSchema), async (c) => {
    const created = await academic.createSubject(authCtxFor(c), c.req.valid('json'));
    return c.json({ subject: created }, 201);
  });

  routes.patch('/subjects/:id', requireRole('admin'), zValidator('json', subjectSchema.partial()), zValidator('param', z.object({ id: uuid })), async (c) => {
    const updated = await academic.updateSubject(authCtxFor(c), c.req.valid('param').id, c.req.valid('json'));
    return c.json({ subject: updated });
  });

  routes.delete('/subjects/:id', requireRole('admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    const updated = await academic.updateSubject(authCtxFor(c), c.req.valid('param').id, { isActive: false });
    return c.json({ subject: updated, message: 'Subject archived' });
  });

  // Subject offerings -------------------------------------------------------
  routes.get('/subject-offerings', async (c) => {
    const query = listQueryFromRequest(c);
    const result = await academic.listOfferings(authCtxFor(c), query, {
      courseId: c.req.query('courseId') || undefined,
      subjectId: c.req.query('subjectId') || undefined,
      semester: c.req.query('semester') ? Number(c.req.query('semester')) : undefined,
    });
    return c.json(result);
  });

  const offeringSchema = z.object({
    courseId: uuid,
    subjectId: uuid,
    semester: semesterSchema,
    isRequired: z.boolean().optional(),
    credits: z.number().int().min(0).max(20).optional(),
  });

  routes.post('/subject-offerings', requireRole('admin'), zValidator('json', offeringSchema), async (c) => {
    const created = await academic.createOffering(authCtxFor(c), c.req.valid('json'));
    return c.json({ offering: created }, 201);
  });

  routes.delete('/subject-offerings/:id', requireRole('admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    await academic.deleteOffering(authCtxFor(c), c.req.valid('param').id);
    return c.json({ message: 'Offering removed' });
  });

  // Faculty-subject assignments --------------------------------------------
  routes.get('/faculty-subjects', requireRole('admin', 'faculty'), async (c) => {
    const ctx = authCtxFor(c);
    const query = listQueryFromRequest(c);
    const filter: { facultyId?: string; subjectId?: string } = {
      subjectId: c.req.query('subjectId') || undefined,
    };
    const user = c.get('user')!;
    if (user.role === 'faculty') {
      // Faculty see only their own assignments (scope narrowed server-side).
      filter.facultyId = await scopeLib.requireFacultyIdForUser(ctx.db, user.id);
    } else {
      filter.facultyId = c.req.query('facultyId') || undefined;
    }
    return c.json(await academic.listFacultySubjects(ctx, query, filter));
  });

  const facultySubjectSchema = z.object({
    facultyId: uuid,
    subjectId: uuid,
  });

  routes.post('/faculty-subjects', requireRole('admin'), zValidator('json', facultySubjectSchema), async (c) => {
    const created = await academic.createFacultySubject(authCtxFor(c), c.req.valid('json'));
    return c.json({ facultySubject: created }, 201);
  });

  routes.delete('/faculty-subjects/:id', requireRole('admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    await academic.deleteFacultySubject(authCtxFor(c), c.req.valid('param').id);
    return c.json({ message: 'Assignment removed' });
  });

  return routes;
}

// ---------------------------------------------------------------------
// Timetable + exam routes
// ---------------------------------------------------------------------

export function createScheduleRoutes() {
  const routes = new Hono<{ Bindings: Env; Variables: RouteVariables }>();
  routes.use('*', requireAuth);

  const timetableSchema = z.object({
    courseId: uuid,
    semester: semesterSchema,
    subjectId: uuid,
    facultyId: uuid,
    weekday,
    startTime: z.string().min(4).max(8),
    endTime: z.string().min(4).max(8),
    room: z.string().min(1).max(120),
    academicTerm: z.string().min(1).max(64),
    section: z.string().max(32).optional(),
  });

  routes.get('/timetable', async (c) => {
    const ctx = authCtxFor(c);
    const query = listQueryFromRequest(c);
    const user = c.get('user')!;

    let filter: { courseId?: string; semester?: number; facultyId?: string; subjectId?: string; academicTerm?: string; weekday?: string } = {
      courseId: c.req.query('courseId') || undefined,
      semester: c.req.query('semester') ? Number(c.req.query('semester')) : undefined,
      subjectId: c.req.query('subjectId') || undefined,
      academicTerm: c.req.query('academicTerm') || undefined,
      weekday: (c.req.query('weekday') as 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday') || undefined,
    };

    // Role scoping (spec 5.6: role-appropriate visibility).
    if (user.role === 'student') {
      const cohort = await scopeLib.studentCohortForUser(ctx.db, user.id);
      if (!cohort) {
        return c.json({ data: [], total: 0, page: 1, pageSize: query.pageSize });
      }
      filter = { ...filter, courseId: cohort.programId, semester: cohort.currentSemester };
    } else if (user.role === 'faculty') {
      const facultyId = await scopeLib.facultyIdForUser(ctx.db, user.id);
      if (!facultyId) return c.json({ data: [], total: 0, page: 1, pageSize: query.pageSize });
      filter = { ...filter, facultyId };
    }

    return c.json(await schedule.listTimetable(ctx, query, filter));
  });

  routes.post('/timetable', requireRole('admin'), zValidator('json', timetableSchema), async (c) => {
    const created = await schedule.createTimetableEntry(authCtxFor(c), c.req.valid('json'));
    return c.json({ entry: created }, 201);
  });

  routes.patch('/timetable/:id', requireRole('admin'), zValidator('json', timetableSchema.partial()), zValidator('param', z.object({ id: uuid })), async (c) => {
    const updated = await schedule.updateTimetableEntry(authCtxFor(c), c.req.valid('param').id, c.req.valid('json'));
    return c.json({ entry: updated });
  });

  routes.delete('/timetable/:id', requireRole('admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    await schedule.deleteTimetableEntry(authCtxFor(c), c.req.valid('param').id);
    return c.json({ message: 'Timetable entry removed' });
  });

  // Exams ---------------------------------------------------------------
  const examSchema = z.object({
    courseId: uuid,
    semester: semesterSchema,
    subjectId: uuid,
    examDate: z.string().date(),
    startTime: z.string().min(4).max(8),
    endTime: z.string().min(4).max(8),
    venue: z.string().min(1).max(160),
    academicTerm: z.string().min(1).max(64),
  });

  routes.get('/exams', async (c) => {
    const ctx = authCtxFor(c);
    const query = listQueryFromRequest(c);
    const user = c.get('user')!;

    let filter: { courseId?: string; semester?: number; subjectId?: string; academicTerm?: string; publicationState?: 'draft' | 'published' | 'archived' } = {
      subjectId: c.req.query('subjectId') || undefined,
      academicTerm: c.req.query('academicTerm') || undefined,
      courseId: c.req.query('courseId') || undefined,
      semester: c.req.query('semester') ? Number(c.req.query('semester')) : undefined,
    };

    if (user.role === 'student') {
      // Students see only published exams for their own cohort.
      const cohort = await scopeLib.studentCohortForUser(ctx.db, user.id);
      if (!cohort) {
        return c.json({ data: [], total: 0, page: 1, pageSize: query.pageSize });
      }
      filter = { ...filter, courseId: cohort.programId, semester: cohort.currentSemester, publicationState: 'published' };
    }

    return c.json(await schedule.listExamEntries(ctx, query, filter));
  });

  routes.post('/exams', requireRole('admin'), zValidator('json', examSchema), async (c) => {
    const created = await schedule.createExamEntry(authCtxFor(c), c.req.valid('json'));
    return c.json({ exam: created }, 201);
  });

  routes.patch('/exams/:id', requireRole('admin'), zValidator('json', examSchema.partial()), zValidator('param', z.object({ id: uuid })), async (c) => {
    const updated = await schedule.updateExamEntry(authCtxFor(c), c.req.valid('param').id, c.req.valid('json'));
    return c.json({ exam: updated });
  });

  routes.patch('/exams/:id/publish', requireRole('admin'), zValidator('json', z.object({ state: z.enum(['draft', 'published', 'archived']) })), zValidator('param', z.object({ id: uuid })), async (c) => {
    const updated = await schedule.publishExamEntry(authCtxFor(c), c.req.valid('param').id, c.req.valid('json').state);
    return c.json({ exam: updated });
  });

  routes.delete('/exams/:id', requireRole('admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    await schedule.deleteExamEntry(authCtxFor(c), c.req.valid('param').id);
    return c.json({ message: 'Exam entry removed' });
  });

  return routes;
}
