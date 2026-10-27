// API routes: results, notes, assignments, submissions (/api/v1/...).

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth/middleware';
import * as learning from '../services/learning';
import * as learningRepo from '../repositories/learning';
import * as academicRepo from '../repositories/academic';
import * as peopleRepo from '../repositories/people';
import * as scopeLib from '../lib/scope';
import { listQuerySchema } from '../lib/pagination';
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

function ctxFor(c: { get: (k: string) => unknown }): AuthCtx {
  return {
    db: c.get('db') as Database,
    actorUserId: (c.get('user') as { id: string } | undefined)?.id ?? null,
    requestId: c.get('requestId') as string,
    role: ((c.get('user') as { role?: string } | undefined)?.role as AuthCtx['role']) ?? null,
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

export function createLearningRoutes() {
  const routes = new Hono<{ Bindings: Env; Variables: V }>();
  routes.use('*', requireAuth);

  const pubState = z.enum(['draft', 'published', 'archived']);

  // ------------------------------------------------------------------
  // Results
  // ------------------------------------------------------------------
  const resultSchema = z.object({
    studentId: uuid,
    subjectId: uuid,
    academicTerm: z.string().min(1).max(64),
    assessmentType: z.enum(['exam', 'assignment', 'quiz', 'project', 'presentation']),
    marksObtained: z.number(),
    maxMarks: z.number().positive(),
    grade: z.string().max(8).optional(),
  });

  routes.get('/results', async (c) => {
    const ctx = ctxFor(c);
    const query = queryFor(c);
    const user = c.get('user')!;

    if (user.role === 'admin') {
      const { rows, total } = await learningRepo.listResults(ctx.db, query, {
        studentId: c.req.query('studentId') || undefined,
        subjectId: c.req.query('subjectId') || undefined,
        academicTerm: c.req.query('academicTerm') || undefined,
      });
      return c.json({ data: rows, total, page: query.page, pageSize: query.pageSize });
    }

    if (user.role === 'faculty') {
      const result = await learning.listResultsForFaculty(
        ctx,
        user.id,
        query,
        {
          subjectId: c.req.query('subjectId') || undefined,
          academicTerm: c.req.query('academicTerm') || undefined,
        }
      );
      return c.json(result);
    }

    // Students see only their own published results.
    const studentId = await scopeLib.studentIdForUser(ctx.db, user.id);
    if (!studentId) return c.json({ data: [], total: 0, page: 1, pageSize: query.pageSize });
    const { rows, total } = await learningRepo.listResults(ctx.db, query, {
      studentId,
      publicationState: 'published',
      academicTerm: c.req.query('academicTerm') || undefined,
    });
    // Students never see internal review state.
    return c.json({
      data: rows.map((r) => ({ id: r.id, subjectCode: r.subjectCode, subjectName: r.subjectName, academicTerm: r.academicTerm, assessmentType: r.assessmentType, marksObtained: r.marksObtained, maxMarks: r.maxMarks, grade: r.grade, publishedAt: r.publishedAt })),
      total,
      page: query.page,
      pageSize: query.pageSize,
    });
  });

  routes.post('/results', requireRole('admin', 'faculty'), zValidator('json', resultSchema), async (c) => {
    const ctx = ctxFor(c);
    const user = c.get('user')!;
    const input = c.req.valid('json');
    if (user.role === 'faculty') {
      const facultyId = await scopeLib.requireFacultyIdForUser(ctx.db, user.id);
      await scopeLib.assertFacultyAssigned(ctx.db, facultyId, input.subjectId);
    }
    const created = await learning.createResult(ctx, input);
    return c.json({ result: created }, 201);
  });

  routes.patch('/results/:id', requireRole('admin', 'faculty'), zValidator('json', resultSchema.partial().extend({ publicationState: pubState.optional() })), zValidator('param', z.object({ id: uuid })), async (c) => {
    const ctx = ctxFor(c);
    const user = c.get('user')!;
    const patch = c.req.valid('json');
    if (user.role === 'faculty') {
      // Faculty may modify only results for their assigned subjects.
      const existing = await learningRepo.getResultById(ctx.db, c.req.valid('param').id);
      if (!existing) {
        return c.json({ error: { code: 'NOT_FOUND', message: 'Result not found', requestId: c.get('requestId') } }, 404);
      }
      const facultyId = await scopeLib.requireFacultyIdForUser(ctx.db, user.id);
      await scopeLib.assertFacultyAssigned(ctx.db, facultyId, existing.subjectId);
    }
    const updated = await learning.updateResult(ctx, c.req.valid('param').id, patch);
    return c.json({ result: updated });
  });

  routes.delete('/results/:id', requireRole('admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    await learning.deleteResult(ctxFor(c), c.req.valid('param').id);
    return c.json({ message: 'Result deleted' });
  });

  // ------------------------------------------------------------------
  // Notes
  // ------------------------------------------------------------------
  const noteSchema = z.object({
    title: z.string().min(1).max(200),
    content: z.string().min(1).max(20000),
    subjectId: uuid,
    courseId: uuid,
    semester: z.number().int().min(1).max(20),
    publicationState: pubState.optional(),
  });

  routes.get('/notes', async (c) => {
    const ctx = ctxFor(c);
    const query = queryFor(c);
    const user = c.get('user')!;

    const filter: {
      subjectIds?: string[];
      subjectId?: string;
      courseId?: string;
      semester?: number;
      publicationState?: 'draft' | 'published' | 'archived';
    } = {
      subjectId: c.req.query('subjectId') || undefined,
    };

    // Scope: faculty see drafts of their subjects; students see only
    // published notes for their program/semester cohort (server-side so
    // pagination totals stay truthful).
    if (user.role === 'faculty') {
      const facultyId = await scopeLib.requireFacultyIdForUser(ctx.db, user.id);
      filter.subjectIds = await academicRepo.subjectIdsForFaculty(ctx.db, facultyId);
      filter.courseId = c.req.query('courseId') || undefined;
      filter.semester = c.req.query('semester') ? Number(c.req.query('semester')) : undefined;
    } else if (user.role === 'student') {
      const studentProfile = await scopeLib.studentIdForUser(ctx.db, user.id);
      if (!studentProfile) return c.json({ data: [], total: 0, page: 1, pageSize: query.pageSize });
      const own = await peopleRepo.getStudentById(ctx.db, studentProfile);
      if (!own?.student.programId || !own.student.currentSemester) {
        return c.json({ data: [], total: 0, page: 1, pageSize: query.pageSize });
      }
      filter.publicationState = 'published';
      filter.courseId = own.student.programId;
      filter.semester = own.student.currentSemester;
    } else {
      filter.courseId = c.req.query('courseId') || undefined;
      filter.semester = c.req.query('semester') ? Number(c.req.query('semester')) : undefined;
      filter.publicationState = (c.req.query('publicationState') as 'draft' | 'published' | 'archived') || undefined;
    }

    const { rows, total } = await learningRepo.listNotes(ctx.db, query, filter);
    return c.json({ data: rows, total, page: query.page, pageSize: query.pageSize });
  });

  routes.post('/notes', requireRole('faculty', 'admin'), zValidator('json', noteSchema), async (c) => {
    const ctx = ctxFor(c);
    const user = c.get('user')!;
    const created = await learning.createNote(ctx, user.id, c.req.valid('json'));
    return c.json({ note: created }, 201);
  });

  routes.patch('/notes/:id', requireRole('faculty', 'admin'), zValidator('json', noteSchema.partial()), zValidator('param', z.object({ id: uuid })), async (c) => {
    const ctx = ctxFor(c);
    const user = c.get('user')!;
    const updated = await learning.updateNote(ctx, user.id, c.req.valid('param').id, c.req.valid('json'));
    return c.json({ note: updated });
  });

  routes.delete('/notes/:id', requireRole('faculty', 'admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    const ctx = ctxFor(c);
    const user = c.get('user')!;
    await learning.deleteNote(ctx, user.id, c.req.valid('param').id);
    return c.json({ message: 'Note deleted' });
  });

  // ------------------------------------------------------------------
  // Assignments
  // ------------------------------------------------------------------
  const assignmentSchema = z.object({
    title: z.string().min(1).max(200),
    description: z.string().min(1).max(5000),
    subjectId: uuid,
    courseId: uuid,
    semester: z.number().int().min(1).max(20),
    issueDate: z.string().date(),
    dueDate: z.string().date(),
    maxMarks: z.number().positive(),
    publicationState: pubState.optional(),
  });

  routes.get('/assignments', async (c) => {
    const ctx = ctxFor(c);
    const query = queryFor(c);
    const user = c.get('user')!;

    const filter: {
      subjectIds?: string[];
      subjectId?: string;
      courseId?: string;
      semester?: number;
      publicationState?: 'draft' | 'published' | 'archived';
    } = {
      subjectId: c.req.query('subjectId') || undefined,
      publicationState: (c.req.query('publicationState') as 'draft' | 'published' | 'archived') || undefined,
    };

    if (user.role === 'faculty') {
      const facultyId = await scopeLib.requireFacultyIdForUser(ctx.db, user.id);
      filter.subjectIds = await academicRepo.subjectIdsForFaculty(ctx.db, facultyId);
      filter.courseId = c.req.query('courseId') || undefined;
      filter.semester = c.req.query('semester') ? Number(c.req.query('semester')) : undefined;
    } else if (user.role === 'student') {
      // Students see published assignments for their cohort only — applied
      // in SQL so page sizes and totals remain correct.
      const studentProfile = await scopeLib.studentIdForUser(ctx.db, user.id);
      if (!studentProfile) return c.json({ data: [], total: 0, page: 1, pageSize: query.pageSize });
      const own = await peopleRepo.getStudentById(ctx.db, studentProfile);
      if (!own?.student.programId || !own.student.currentSemester) {
        return c.json({ data: [], total: 0, page: 1, pageSize: query.pageSize });
      }
      filter.publicationState = 'published';
      filter.courseId = own.student.programId;
      filter.semester = own.student.currentSemester;
    } else {
      filter.courseId = c.req.query('courseId') || undefined;
      filter.semester = c.req.query('semester') ? Number(c.req.query('semester')) : undefined;
    }

    const { rows, total } = await learningRepo.listAssignments(ctx.db, query, filter);
    return c.json({ data: rows, total, page: query.page, pageSize: query.pageSize });
  });

  routes.post('/assignments', requireRole('faculty', 'admin'), zValidator('json', assignmentSchema), async (c) => {
    const ctx = ctxFor(c);
    const user = c.get('user')!;
    // Admin bypasses the faculty-subject assertion inside the service.
    const created = await learning.createAssignment(ctx, user.id, c.req.valid('json'));
    return c.json({ assignment: created }, 201);
  });

  routes.patch('/assignments/:id', requireRole('faculty', 'admin'), zValidator('json', assignmentSchema.partial()), zValidator('param', z.object({ id: uuid })), async (c) => {
    const ctx = ctxFor(c);
    const user = c.get('user')!;
    const updated = await learning.updateAssignment(ctx, user.id, c.req.valid('param').id, c.req.valid('json'));
    return c.json({ assignment: updated });
  });

  routes.delete('/assignments/:id', requireRole('faculty', 'admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    const ctx = ctxFor(c);
    const user = c.get('user')!;
    await learning.deleteAssignment(ctx, user.id, c.req.valid('param').id);
    return c.json({ message: 'Assignment deleted' });
  });

  // ------------------------------------------------------------------
  // Submissions
  // ------------------------------------------------------------------
  routes.get('/submissions', async (c) => {
    const ctx = ctxFor(c);
    const query = queryFor(c);
    const user = c.get('user')!;

    if (user.role === 'admin') {
      const { rows, total } = await learningRepo.listSubmissions(ctx.db, query, {
        assignmentId: c.req.query('assignmentId') || undefined,
        status: (c.req.query('status') as 'not_submitted' | 'submitted' | 'late' | 'graded' | 'returned') || undefined,
      });
      return c.json({ data: rows, total, page: query.page, pageSize: query.pageSize });
    }

    if (user.role === 'faculty') {
      // Faculty see submissions for their assignments only.
      const assignmentId = c.req.query('assignmentId');
      if (!assignmentId) {
        return c.json({ error: { code: 'MISSING_ASSIGNMENT', message: 'assignmentId query parameter is required', requestId: c.get('requestId') } }, 400);
      }
      const assignment = await learningRepo.getAssignmentById(ctx.db, assignmentId);
      if (!assignment) {
        return c.json({ error: { code: 'NOT_FOUND', message: 'Assignment not found', requestId: c.get('requestId') } }, 404);
      }
      const facultyId = await scopeLib.requireFacultyIdForUser(ctx.db, user.id);
      await scopeLib.assertFacultyAssigned(ctx.db, facultyId, assignment.subjectId);
      const { rows, total } = await learningRepo.listSubmissions(ctx.db, query, {
        assignmentId,
        status: (c.req.query('status') as 'not_submitted' | 'submitted' | 'late' | 'graded' | 'returned') || undefined,
      });
      return c.json({ data: rows, total, page: query.page, pageSize: query.pageSize });
    }

    // Students see only their own submissions.
    const studentId = await scopeLib.studentIdForUser(ctx.db, user.id);
    if (!studentId) return c.json({ data: [], total: 0, page: 1, pageSize: query.pageSize });
    const { rows, total } = await learningRepo.listSubmissions(ctx.db, query, {
      studentId,
      assignmentId: c.req.query('assignmentId') || undefined,
    });
    return c.json({ data: rows, total, page: query.page, pageSize: query.pageSize });
  });

  routes.post(
    '/submissions',
    requireRole('student'),
    zValidator('json', z.object({ assignmentId: uuid, content: z.string().min(1).max(20000) })),
    async (c) => {
      const ctx = ctxFor(c);
      const user = c.get('user')!;
      const { assignmentId, content } = c.req.valid('json');
      const row = await learning.upsertOwnSubmission(ctx, user.id, assignmentId, { content });
      return c.json({ submission: row }, 201);
    }
  );

  routes.get('/submissions/:id', async (c) => {
    const ctx = ctxFor(c);
    const user = c.get('user')!;
    const parsed = z.string().uuid('Invalid id').safeParse(c.req.param('id'));
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid id', requestId: c.get('requestId') } }, 400);
    }
    const id = parsed.data;

    if (user.role === 'student') {
      const submission = await learning.getOwnSubmission(ctx, user.id, id);
      return c.json({ submission });
    }

    if (user.role === 'faculty') {
      const submission = await learningRepo.getSubmissionById(ctx.db, id);
      if (!submission) {
        return c.json({ error: { code: 'NOT_FOUND', message: 'Submission not found', requestId: c.get('requestId') } }, 404);
      }
      const assignment = await learningRepo.getAssignmentById(ctx.db, submission.assignmentId);
      if (!assignment) {
        return c.json({ error: { code: 'NOT_FOUND', message: 'Assignment not found', requestId: c.get('requestId') } }, 404);
      }
      const facultyId = await scopeLib.requireFacultyIdForUser(ctx.db, user.id);
      await scopeLib.assertFacultyAssigned(ctx.db, facultyId, assignment.subjectId);
      return c.json({ submission });
    }

    const submission = await learningRepo.getSubmissionById(ctx.db, id);
    if (!submission) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Submission not found', requestId: c.get('requestId') } }, 404);
    }
    return c.json({ submission });
  });

  const gradeSchema = z.object({
    marks: z.number().min(0),
    feedback: z.string().max(2000).optional(),
    return: z.boolean().optional().default(false),
  });

  routes.patch(
    '/submissions/:id/grade',
    requireRole('faculty', 'admin'),
    zValidator('json', gradeSchema),
    zValidator('param', z.object({ id: uuid })),
    async (c) => {
      const ctx = ctxFor(c);
      const user = c.get('user')!;
      const { marks, feedback, return: isReturn } = c.req.valid('json');
      const row = await learning.gradeSubmission(ctx, user.id, c.req.valid('param').id, { marks, feedback, return: isReturn });
      return c.json({ submission: row });
    }
  );

  return routes;
}
