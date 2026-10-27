// API routes: academic structure — courses, subjects, offerings,
// faculty-subject assignments + timetable + exams (/api/v1/...).

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth/middleware';
import * as academic from '../services/academic';
import * as schedule from '../services/schedule';
import { listQuerySchema } from '../lib/pagination';
import * as scopeLib from '../lib/scope';
import * as peopleRepo from '../repositories/people';
import * as scheduleRepo from '../repositories/schedule';
import type { AuthCtx } from '../services/people';
import type { Env } from '../index';
import type { User, Session } from '../auth/config';
import type { Database } from '../db/client';

type V = {
  user?: User;
  session?: Session;
  requestId: string;
  db: Database;
};

const uuid = z.string().uuid('Invalid id');
const weekday = z.enum(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']);

function ctxFor(c: { get: (k: string) => unknown }): AuthCtx {
  return {
    db: c.get('db') as Database,
    actorUserId: (c.get('user') as { id: string } | undefined)?.id ?? null,
    requestId: c.get('requestId') as string,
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

export function createAcademicRoutes() {
  const routes = new Hono<{ Bindings: Env; Variables: V }>();
  routes.use('*', requireAuth);

  // Courses (programs) ---------------------------------------------------
  routes.get('/courses', async (c) => {
    const query = queryFor(c);
    const isActive = c.req.query('isActive') === undefined ? undefined : c.req.query('isActive') === 'true';
    return c.json(await academic.listCourses(ctxFor(c), query, { isActive }));
  });

  const courseSchema = z.object({
    code: z.string().min(1).max(32),
    name: z.string().min(1).max(160),
    description: z.string().max(2000).optional(),
    durationSemesters: z.number().int().min(1).max(20),
    isActive: z.boolean().optional(),
  });

  routes.post('/courses', requireRole('admin'), zValidator('json', courseSchema), async (c) => {
    const created = await academic.createCourse(ctxFor(c), c.req.valid('json'));
    return c.json({ course: created }, 201);
  });

  routes.patch('/courses/:id', requireRole('admin'), zValidator('json', courseSchema.partial()), zValidator('param', z.object({ id: uuid })), async (c) => {
    const updated = await academic.updateCourse(ctxFor(c), c.req.valid('param').id, c.req.valid('json'));
    return c.json({ course: updated });
  });

  // Archival instead of hard delete (students reference programs).
  routes.delete('/courses/:id', requireRole('admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    const updated = await academic.updateCourse(ctxFor(c), c.req.valid('param').id, { isActive: false });
    return c.json({ course: updated, message: 'Program archived' });
  });

  // Subjects ---------------------------------------------------------------
  routes.get('/subjects', async (c) => {
    const query = queryFor(c);
    const isActive = c.req.query('isActive') === undefined ? undefined : c.req.query('isActive') === 'true';
    return c.json(await academic.listSubjects(ctxFor(c), query, { isActive }));
  });

  const subjectSchema = z.object({
    code: z.string().min(1).max(32),
    name: z.string().min(1).max(160),
    description: z.string().max(2000).optional(),
    isActive: z.boolean().optional(),
  });

  routes.post('/subjects', requireRole('admin'), zValidator('json', subjectSchema), async (c) => {
    const created = await academic.createSubject(ctxFor(c), c.req.valid('json'));
    return c.json({ subject: created }, 201);
  });

  routes.patch('/subjects/:id', requireRole('admin'), zValidator('json', subjectSchema.partial()), zValidator('param', z.object({ id: uuid })), async (c) => {
    const updated = await academic.updateSubject(ctxFor(c), c.req.valid('param').id, c.req.valid('json'));
    return c.json({ subject: updated });
  });

  routes.delete('/subjects/:id', requireRole('admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    const updated = await academic.updateSubject(ctxFor(c), c.req.valid('param').id, { isActive: false });
    return c.json({ subject: updated, message: 'Subject archived' });
  });

  // Subject offerings -------------------------------------------------------
  routes.get('/subject-offerings', async (c) => {
    const query = queryFor(c);
    const result = await academic.listOfferings(ctxFor(c), query, {
      courseId: c.req.query('courseId') || undefined,
      subjectId: c.req.query('subjectId') || undefined,
      semester: c.req.query('semester') ? Number(c.req.query('semester')) : undefined,
    });
    return c.json(result);
  });

  const offeringSchema = z.object({
    courseId: uuid,
    subjectId: uuid,
    semester: z.number().int().min(1).max(20),
    isRequired: z.boolean().optional(),
    credits: z.number().int().min(0).max(20).optional(),
  });

  routes.post('/subject-offerings', requireRole('admin'), zValidator('json', offeringSchema), async (c) => {
    const created = await academic.createOffering(ctxFor(c), c.req.valid('json'));
    return c.json({ offering: created }, 201);
  });

  routes.delete('/subject-offerings/:id', requireRole('admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    await academic.deleteOffering(ctxFor(c), c.req.valid('param').id);
    return c.json({ message: 'Offering removed' });
  });

  // Faculty-subject assignments --------------------------------------------
  routes.get('/faculty-subjects', async (c) => {
    const ctx = ctxFor(c);
    const query = queryFor(c);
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
    const created = await academic.createFacultySubject(ctxFor(c), c.req.valid('json'));
    return c.json({ facultySubject: created }, 201);
  });

  routes.delete('/faculty-subjects/:id', requireRole('admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    await academic.deleteFacultySubject(ctxFor(c), c.req.valid('param').id);
    return c.json({ message: 'Assignment removed' });
  });

  return routes;
}

// ---------------------------------------------------------------------
// Timetable + exam routes
// ---------------------------------------------------------------------

export function createScheduleRoutes() {
  const routes = new Hono<{ Bindings: Env; Variables: V }>();
  routes.use('*', requireAuth);

  const timetableSchema = z.object({
    courseId: uuid,
    semester: z.number().int().min(1).max(20),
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
    const ctx = ctxFor(c);
    const query = queryFor(c);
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
      const studentProfile = await scopeLib.studentIdForUser(ctx.db, user.id);
      if (!studentProfile) return c.json({ data: [], total: 0, page: 1, pageSize: query.pageSize });
      const own = await peopleRepo.getStudentById(ctx.db, studentProfile);
      if (!own?.student.programId || !own.student.currentSemester) {
        return c.json({ data: [], total: 0, page: 1, pageSize: query.pageSize });
      }
      filter = { ...filter, courseId: own.student.programId, semester: own.student.currentSemester };
    } else if (user.role === 'faculty') {
      const facultyId = await scopeLib.facultyIdForUser(ctx.db, user.id);
      if (!facultyId) return c.json({ data: [], total: 0, page: 1, pageSize: query.pageSize });
      filter = { ...filter, facultyId: c.req.query('facultyId') === undefined ? facultyId : filter.facultyId };
    }

    return c.json(await schedule.listTimetable(ctx, query, filter));
  });

  routes.post('/timetable', requireRole('admin'), zValidator('json', timetableSchema), async (c) => {
    const created = await schedule.createTimetableEntry(ctxFor(c), c.req.valid('json'));
    return c.json({ entry: created }, 201);
  });

  routes.patch('/timetable/:id', requireRole('admin'), zValidator('json', timetableSchema.partial()), zValidator('param', z.object({ id: uuid })), async (c) => {
    const updated = await schedule.updateTimetableEntry(ctxFor(c), c.req.valid('param').id, c.req.valid('json'));
    return c.json({ entry: updated });
  });

  routes.delete('/timetable/:id', requireRole('admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    await schedule.deleteTimetableEntry(ctxFor(c), c.req.valid('param').id);
    return c.json({ message: 'Timetable entry removed' });
  });

  // Exams ---------------------------------------------------------------
  const examSchema = z.object({
    courseId: uuid,
    semester: z.number().int().min(1).max(20),
    subjectId: uuid,
    examDate: z.string().date(),
    startTime: z.string().min(4).max(8),
    endTime: z.string().min(4).max(8),
    venue: z.string().min(1).max(160),
    academicTerm: z.string().min(1).max(64),
  });

  routes.get('/exams', async (c) => {
    const ctx = ctxFor(c);
    const query = queryFor(c);
    const user = c.get('user')!;

    let filter: { courseId?: string; semester?: number; subjectId?: string; academicTerm?: string; publicationState?: 'draft' | 'published' | 'archived' } = {
      subjectId: c.req.query('subjectId') || undefined,
      academicTerm: c.req.query('academicTerm') || undefined,
      courseId: c.req.query('courseId') || undefined,
      semester: c.req.query('semester') ? Number(c.req.query('semester')) : undefined,
    };

    if (user.role === 'student') {
      // Students see only published exams for their own cohort.
      const studentProfile = await scopeLib.studentIdForUser(ctx.db, user.id);
      if (!studentProfile) return c.json({ data: [], total: 0, page: 1, pageSize: query.pageSize });
      const own = await peopleRepo.getStudentById(ctx.db, studentProfile);
      if (!own?.student.programId || !own.student.currentSemester) {
        return c.json({ data: [], total: 0, page: 1, pageSize: query.pageSize });
      }
      filter = { ...filter, courseId: own.student.programId, semester: own.student.currentSemester, publicationState: 'published' };
    }

    const { rows, total } = await scheduleRepo.listExamEntries(ctx.db, query, filter);
    return c.json({
      data: rows.map((r) => ({ ...r.entry, courseCode: r.courseCode, subjectCode: r.subjectCode, subjectName: r.subjectName })),
      total,
      page: query.page,
      pageSize: query.pageSize,
    });
  });

  routes.post('/exams', requireRole('admin'), zValidator('json', examSchema), async (c) => {
    const created = await schedule.createExamEntry(ctxFor(c), c.req.valid('json'));
    return c.json({ exam: created }, 201);
  });

  routes.patch('/exams/:id', requireRole('admin'), zValidator('json', examSchema.partial()), zValidator('param', z.object({ id: uuid })), async (c) => {
    const updated = await schedule.updateExamEntry(ctxFor(c), c.req.valid('param').id, c.req.valid('json'));
    return c.json({ exam: updated });
  });

  routes.patch('/exams/:id/publish', requireRole('admin'), zValidator('json', z.object({ state: z.enum(['draft', 'published', 'archived']) })), zValidator('param', z.object({ id: uuid })), async (c) => {
    const updated = await schedule.publishExamEntry(ctxFor(c), c.req.valid('param').id, c.req.valid('json').state);
    return c.json({ exam: updated });
  });

  routes.delete('/exams/:id', requireRole('admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    await schedule.deleteExamEntry(ctxFor(c), c.req.valid('param').id);
    return c.json({ message: 'Exam entry removed' });
  });

  return routes;
}
