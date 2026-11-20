// API routes: results, notes, assignments, submissions (/api/v1/...).

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth/middleware';
import * as learning from '../services/learning';
import * as learningRepo from '../repositories/learning';
import * as scopeLib from '../lib/scope';
import { listQueryFromRequest } from '../lib/pagination';
import { authCtxFor, type RouteVariables } from '../lib/auth-context';
import { publicationStateSchema, semesterSchema, uuidSchema as uuid } from '../lib/validation';
import { badRequest, notFound } from '../lib/errors';
import type { Env } from '../index';

export function createLearningRoutes() {
  const routes = new Hono<{ Bindings: Env; Variables: RouteVariables }>();
  routes.use('*', requireAuth);

  const pubState = publicationStateSchema;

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
    const ctx = authCtxFor(c);
    const query = listQueryFromRequest(c);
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
    const ctx = authCtxFor(c);
    const input = c.req.valid('json');
    // The subject assignment of the acting faculty member is enforced by the
    // service, like for the other learning canvasses.
    const created = await learning.createResult(ctx, input);
    return c.json({ result: created }, 201);
  });

  routes.patch('/results/:id', requireRole('admin', 'faculty'), zValidator('json', resultSchema.partial().extend({ publicationState: pubState.optional() })), zValidator('param', z.object({ id: uuid })), async (c) => {
    const ctx = authCtxFor(c);
    const patch = c.req.valid('json');
    // The subject assignment of the acting faculty member is enforced by the
    // service, like for the other learning canvasses.
    const updated = await learning.updateResult(ctx, c.req.valid('param').id, patch);
    return c.json({ result: updated });
  });

  routes.delete('/results/:id', requireRole('admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    await learning.deleteResult(authCtxFor(c), c.req.valid('param').id);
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
    semester: semesterSchema,
    publicationState: pubState.optional(),
  });

  routes.get('/notes', async (c) => {
    const ctx = authCtxFor(c);
    const query = listQueryFromRequest(c);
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
      filter.subjectIds = await scopeLib.subjectIdsForFaculty(ctx.db, facultyId);
      filter.courseId = c.req.query('courseId') || undefined;
      filter.semester = c.req.query('semester') ? Number(c.req.query('semester')) : undefined;
    } else if (user.role === 'student') {
      const cohort = await scopeLib.studentCohortForUser(ctx.db, user.id);
      if (!cohort) {
        return c.json({ data: [], total: 0, page: 1, pageSize: query.pageSize });
      }
      filter.publicationState = 'published';
      filter.courseId = cohort.programId;
      filter.semester = cohort.currentSemester;
    } else {
      filter.courseId = c.req.query('courseId') || undefined;
      filter.semester = c.req.query('semester') ? Number(c.req.query('semester')) : undefined;
      filter.publicationState = (c.req.query('publicationState') as 'draft' | 'published' | 'archived') || undefined;
    }

    const { rows, total } = await learningRepo.listNotes(ctx.db, query, filter);
    return c.json({ data: rows, total, page: query.page, pageSize: query.pageSize });
  });

  routes.post('/notes', requireRole('faculty', 'admin'), zValidator('json', noteSchema), async (c) => {
    const ctx = authCtxFor(c);
    const user = c.get('user')!;
    const created = await learning.createNote(ctx, user.id, c.req.valid('json'));
    return c.json({ note: created }, 201);
  });

  routes.patch('/notes/:id', requireRole('faculty', 'admin'), zValidator('json', noteSchema.partial()), zValidator('param', z.object({ id: uuid })), async (c) => {
    const ctx = authCtxFor(c);
    const user = c.get('user')!;
    const updated = await learning.updateNote(ctx, user.id, c.req.valid('param').id, c.req.valid('json'));
    return c.json({ note: updated });
  });

  routes.delete('/notes/:id', requireRole('faculty', 'admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    const ctx = authCtxFor(c);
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
    semester: semesterSchema,
    issueDate: z.string().date(),
    dueDate: z.string().date(),
    maxMarks: z.number().positive(),
    publicationState: pubState.optional(),
  });

  routes.get('/assignments', async (c) => {
    const ctx = authCtxFor(c);
    const query = listQueryFromRequest(c);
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
      filter.subjectIds = await scopeLib.subjectIdsForFaculty(ctx.db, facultyId);
      filter.courseId = c.req.query('courseId') || undefined;
      filter.semester = c.req.query('semester') ? Number(c.req.query('semester')) : undefined;
    } else if (user.role === 'student') {
      // Students see published assignments for their cohort only — applied
      // in SQL so page sizes and totals remain correct.
      const cohort = await scopeLib.studentCohortForUser(ctx.db, user.id);
      if (!cohort) {
        return c.json({ data: [], total: 0, page: 1, pageSize: query.pageSize });
      }
      filter.publicationState = 'published';
      filter.courseId = cohort.programId;
      filter.semester = cohort.currentSemester;
    } else {
      filter.courseId = c.req.query('courseId') || undefined;
      filter.semester = c.req.query('semester') ? Number(c.req.query('semester')) : undefined;
    }

    const { rows, total } = await learningRepo.listAssignments(ctx.db, query, filter);
    return c.json({ data: rows, total, page: query.page, pageSize: query.pageSize });
  });

  routes.post('/assignments', requireRole('faculty', 'admin'), zValidator('json', assignmentSchema), async (c) => {
    const ctx = authCtxFor(c);
    const user = c.get('user')!;
    // Admin bypasses the faculty-subject assertion inside the service.
    const created = await learning.createAssignment(ctx, user.id, c.req.valid('json'));
    return c.json({ assignment: created }, 201);
  });

  routes.patch('/assignments/:id', requireRole('faculty', 'admin'), zValidator('json', assignmentSchema.partial()), zValidator('param', z.object({ id: uuid })), async (c) => {
    const ctx = authCtxFor(c);
    const user = c.get('user')!;
    const updated = await learning.updateAssignment(ctx, user.id, c.req.valid('param').id, c.req.valid('json'));
    return c.json({ assignment: updated });
  });

  routes.delete('/assignments/:id', requireRole('faculty', 'admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    const ctx = authCtxFor(c);
    const user = c.get('user')!;
    await learning.deleteAssignment(ctx, user.id, c.req.valid('param').id);
    return c.json({ message: 'Assignment deleted' });
  });

  // ------------------------------------------------------------------
  // Submissions
  // ------------------------------------------------------------------
  routes.get('/submissions', async (c) => {
    const ctx = authCtxFor(c);
    const query = listQueryFromRequest(c);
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
        throw badRequest('MISSING_ASSIGNMENT', 'assignmentId query parameter is required');
      }
      const assignment = await learningRepo.getAssignmentById(ctx.db, assignmentId);
      if (!assignment) {
        throw notFound('Assignment');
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
      const ctx = authCtxFor(c);
      const user = c.get('user')!;
      const { assignmentId, content } = c.req.valid('json');
      const row = await learning.upsertOwnSubmission(ctx, user.id, assignmentId, { content });
      return c.json({ submission: row }, 201);
    }
  );

  routes.get('/submissions/:id', async (c) => {
    const ctx = authCtxFor(c);
    const user = c.get('user')!;
    const parsed = uuid.safeParse(c.req.param('id'));
    if (!parsed.success) {
      throw badRequest('VALIDATION_ERROR', 'Invalid id');
    }
    const id = parsed.data;

    if (user.role === 'student') {
      const submission = await learning.getOwnSubmission(ctx, user.id, id);
      return c.json({ submission });
    }

    if (user.role === 'faculty') {
      const submission = await learningRepo.getSubmissionById(ctx.db, id);
      if (!submission) {
        throw notFound('Submission');
      }
      const assignment = await learningRepo.getAssignmentById(ctx.db, submission.assignmentId);
      if (!assignment) {
        throw notFound('Assignment');
      }
      const facultyId = await scopeLib.requireFacultyIdForUser(ctx.db, user.id);
      await scopeLib.assertFacultyAssigned(ctx.db, facultyId, assignment.subjectId);
      return c.json({ submission });
    }

    const submission = await learningRepo.getSubmissionById(ctx.db, id);
    if (!submission) {
      throw notFound('Submission');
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
      const ctx = authCtxFor(c);
      const user = c.get('user')!;
      const { marks, feedback, return: isReturn } = c.req.valid('json');
      const row = await learning.gradeSubmission(ctx, user.id, c.req.valid('param').id, { marks, feedback, return: isReturn });
      return c.json({ submission: row });
    }
  );

  return routes;
}
