// Service layer: results, notes, assignments, submissions.
// Authorization + business rules per spec.md 5.8/5.10/5.11/5.12.

import type { Result, Note, Assignment, Submission } from '@campusos/db';
import * as learningRepo from '../repositories/learning';
import * as academicRepo from '../repositories/academic';
import * as peopleRepo from '../repositories/people';
import * as scope from '../lib/scope';
import { writeAudit } from '../lib/audit';
import { computeGrade } from '../lib/grades';
import { type ListQuery } from '../lib/pagination';
import { business, conflict, forbidden, notFound } from '../lib/errors';
import type { AuthCtx } from './people';

const numOf = (value: string | number | null | undefined): number | null =>
  value === null || value === undefined ? null : Number(value);

/**
 * Subject-level write authorization: admins manage any subject, faculty only
 * subjects they are assigned to (spec.md §3.1/§3.2).
 */
async function assertCanManageSubject(ctx: AuthCtx, userId: string, subjectId: string): Promise<void> {
  if (ctx.role === 'admin') return;
  const facultyId = await scope.requireFacultyIdForUser(ctx.db, userId);
  await scope.assertFacultyAssigned(ctx.db, facultyId, subjectId);
}

// Results --------------------------------------------------------------------

export interface ResultInput {
  studentId: string;
  subjectId: string;
  academicTerm: string;
  assessmentType: 'exam' | 'assignment' | 'quiz' | 'project' | 'presentation';
  marksObtained: number;
  maxMarks: number;
  grade?: string;
}

function validateResult(input: ResultInput) {
  if (input.maxMarks <= 0) {
    throw business('INVALID_MAX_MARKS', 'Maximum marks must be greater than 0');
  }
  if (input.marksObtained < 0) {
    throw business('INVALID_MARKS', 'Marks cannot be negative');
  }
  if (input.marksObtained > input.maxMarks) {
    throw business('MARKS_EXCEED_MAXIMUM', 'Marks obtained cannot exceed maximum marks');
  }
}

export async function createResult(ctx: AuthCtx, input: ResultInput): Promise<Result> {
  validateResult(input);
  const created = await learningRepo.insertResult(ctx.db, {
    ...input,
    marksObtained: String(input.marksObtained),
    maxMarks: String(input.maxMarks),
    // Grade is derived centrally when not entered manually (spec.md §5.8).
    grade: input.grade ?? computeGrade(input.marksObtained, input.maxMarks),
    publicationState: 'draft',
  });
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'result.created',
    resourceType: 'result',
    resourceId: created.id,
    requestId: ctx.requestId,
    metadata: { studentId: input.studentId, subjectId: input.subjectId },
  });
  return created;
}

export async function updateResult(ctx: AuthCtx, id: string, patch: Partial<ResultInput> & { publicationState?: 'draft' | 'published' | 'archived' }): Promise<Result> {
  const existing = await learningRepo.getResultById(ctx.db, id);
  if (!existing) throw notFound('Result');

  // Faculty may only modify results of subjects they are assigned to.
  if (patch.studentId !== undefined || patch.subjectId !== undefined || patch.assessmentType !== undefined) {
    throw forbidden('Student/subject/type association cannot be changed on an existing result');
  }

  const merged: ResultInput = {
    studentId: existing.studentId,
    subjectId: existing.subjectId,
    academicTerm: patch.academicTerm ?? existing.academicTerm,
    assessmentType: existing.assessmentType,
    marksObtained: patch.marksObtained ?? Number(existing.marksObtained),
    maxMarks: patch.maxMarks ?? Number(existing.maxMarks),
  };
  validateResult(merged);

  const wasPublished = existing.publicationState === 'published';
  // Grade: manual entry wins; otherwise recompute when marks change.
  let grade = existing.grade;
  if (patch.grade !== undefined) {
    grade = patch.grade;
  } else if (patch.marksObtained !== undefined || patch.maxMarks !== undefined) {
    grade = computeGrade(merged.marksObtained, merged.maxMarks);
  }
  const updated = await learningRepo.updateResult(ctx.db, id, {
    academicTerm: patch.academicTerm,
    marksObtained: String(merged.marksObtained),
    maxMarks: String(merged.maxMarks),
    grade: grade ?? undefined,
    publicationState: patch.publicationState,
    publishedAt: patch.publicationState === 'published' && !wasPublished ? new Date() : existing.publishedAt,
  });
  if (!updated) throw notFound('Result');
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'result.updated',
    resourceType: 'result',
    resourceId: id,
    requestId: ctx.requestId,
    metadata: {
      published: patch.publicationState === 'published' && !wasPublished ? true : undefined,
    },
  });
  return updated;
}

/** Publish a result (visibility flips for students when published). */
export async function publishResult(ctx: AuthCtx, id: string): Promise<Result> {
  return updateResult(ctx, id, { publicationState: 'published' });
}

export async function deleteResult(ctx: AuthCtx, id: string) {
  const existing = await learningRepo.getResultById(ctx.db, id);
  if (!existing) throw notFound('Result');
  await learningRepo.deleteResult(ctx.db, id);
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'result.deleted',
    resourceType: 'result',
    resourceId: id,
    requestId: ctx.requestId,
  });
}

export function validateFacultyResultsScope(facultyId: string | null): string | null {
  return facultyId;
}

export async function listResultsForFaculty(ctx: AuthCtx, userId: string, query: ListQuery, filter: { subjectId?: string; academicTerm?: string }) {
  const facultyId = await scope.requireFacultyIdForUser(ctx.db, userId);
  const subjectIds = await academicRepo.subjectIdsForFaculty(ctx.db, facultyId);
  const result = await learningRepo.listResults(ctx.db, query, { subjectIds, ...filter });
  return { data: result.rows, total: result.total, page: query.page, pageSize: query.pageSize };
}

// Notes ----------------------------------------------------------------------

export interface NoteInput {
  title: string;
  content: string;
  subjectId: string;
  courseId: string;
  semester: number;
  publicationState?: 'draft' | 'published' | 'archived';
}

async function createNoteIn(ctx: AuthCtx, userId: string, input: NoteInput): Promise<Note> {
  await assertCanManageSubject(ctx, userId, input.subjectId);
  const created = await learningRepo.insertNote(ctx.db, {
    ...input,
    authorId: userId,
  });
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'note.created',
    resourceType: 'note',
    resourceId: created.id,
    requestId: ctx.requestId,
  });
  return created;
}

export async function createNote(ctx: AuthCtx, userId: string, input: NoteInput): Promise<Note> {
  return createNoteIn(ctx, userId, { ...input, publicationState: input.publicationState ?? 'draft' });
}

export async function updateNote(ctx: AuthCtx, userId: string, id: string, patch: Partial<NoteInput>): Promise<Note> {
  const existing = await learningRepo.getNoteById(ctx.db, id);
  if (!existing) throw notFound('Note');
  await assertCanManageSubject(ctx, userId, existing.subjectId);
  // Moving the note to another subject requires manage rights on the target.
  if (patch.subjectId !== undefined && patch.subjectId !== existing.subjectId) {
    await assertCanManageSubject(ctx, userId, patch.subjectId);
  }
  const updated = await learningRepo.updateNote(ctx.db, id, patch);
  if (!updated) throw notFound('Note');
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'note.updated',
    resourceType: 'note',
    resourceId: id,
    requestId: ctx.requestId,
  });
  return updated;
}

export async function deleteNote(ctx: AuthCtx, userId: string, id: string) {
  const existing = await learningRepo.getNoteById(ctx.db, id);
  if (!existing) throw notFound('Note');
  await assertCanManageSubject(ctx, userId, existing.subjectId);
  await learningRepo.deleteNote(ctx.db, id);
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'note.deleted',
    resourceType: 'note',
    resourceId: id,
    requestId: ctx.requestId,
  });
}

// Assignments ----------------------------------------------------------------

export interface AssignmentInput {
  title: string;
  description: string;
  subjectId: string;
  courseId: string;
  semester: number;
  issueDate: string;
  dueDate: string;
  maxMarks: number;
  publicationState?: 'draft' | 'published' | 'archived';
}

function validateAssignment(input: AssignmentInput) {
  if (input.maxMarks <= 0) throw business('INVALID_MAX_MARKS', 'Maximum marks must be greater than 0');
  if (input.dueDate < input.issueDate) {
    throw business('DUE_BEFORE_ISSUE', 'Due date cannot precede the issue date');
  }
}

export async function createAssignment(ctx: AuthCtx, userId: string, input: AssignmentInput): Promise<Assignment> {
  validateAssignment(input);
  await assertCanManageSubject(ctx, userId, input.subjectId);
  const created = await learningRepo.insertAssignment(ctx.db, {
    ...input,
    maxMarks: String(input.maxMarks),
    authorId: userId,
    publicationState: input.publicationState ?? 'draft',
  });
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'assignment.created',
    resourceType: 'assignment',
    resourceId: created.id,
    requestId: ctx.requestId,
    metadata: { subjectId: input.subjectId, courseId: input.courseId, semester: input.semester },
  });
  return created;
}

export async function updateAssignment(ctx: AuthCtx, userId: string, id: string, patch: Partial<AssignmentInput>): Promise<Assignment> {
  const existing = await learningRepo.getAssignmentById(ctx.db, id);
  if (!existing) throw notFound('Assignment');
  await assertCanManageSubject(ctx, userId, existing.subjectId);
  // Moving the assignment to another subject requires manage rights on the target.
  if (patch.subjectId !== undefined && patch.subjectId !== existing.subjectId) {
    await assertCanManageSubject(ctx, userId, patch.subjectId);
  }
  const merged: AssignmentInput = {
    title: patch.title ?? existing.title,
    description: patch.description ?? existing.description,
    subjectId: existing.subjectId,
    courseId: patch.courseId ?? existing.courseId,
    semester: patch.semester ?? existing.semester,
    issueDate: patch.issueDate ?? existing.issueDate,
    dueDate: patch.dueDate ?? existing.dueDate,
    maxMarks: patch.maxMarks ?? Number(existing.maxMarks),
  };
  validateAssignment(merged);
  const updated = await learningRepo.updateAssignment(ctx.db, id, {
    ...patch,
    maxMarks: patch.maxMarks !== undefined ? String(patch.maxMarks) : undefined,
  });
  if (!updated) throw notFound('Assignment');
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'assignment.updated',
    resourceType: 'assignment',
    resourceId: id,
    requestId: ctx.requestId,
  });
  return updated;
}

export async function deleteAssignment(ctx: AuthCtx, userId: string, id: string) {
  const existing = await learningRepo.getAssignmentById(ctx.db, id);
  if (!existing) throw notFound('Assignment');
  await assertCanManageSubject(ctx, userId, existing.subjectId);
  await learningRepo.deleteAssignment(ctx.db, id);
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'assignment.deleted',
    resourceType: 'assignment',
    resourceId: id,
    requestId: ctx.requestId,
  });
}

// Submissions ----------------------------------------------------------------

export interface SubmissionInput {
  content?: string;
}

const LOCKED = ['graded', 'returned'];

function submissionStatusFor(now: Date, dueDate: string): 'submitted' | 'late' {
  const due = new Date(`${dueDate}T23:59:59.999Z`);
  return now.getTime() <= due.getTime() ? 'submitted' : 'late';
}

/** Student creates or updates their own submission (unique per assignment). */
export async function upsertOwnSubmission(
  ctx: AuthCtx,
  userId: string,
  assignmentId: string,
  input: SubmissionInput
): Promise<Submission> {
  const assignment = await learningRepo.getAssignmentById(ctx.db, assignmentId);
  if (!assignment) throw notFound('Assignment');
  if (assignment.publicationState !== 'published') {
    throw forbidden('Assignment is not published');
  }
  const studentId = await scope.requireStudentIdForUser(ctx.db, userId);
  const own = await peopleRepo.getStudentById(ctx.db, studentId);
  const programId = own?.student.programId;
  const currentSemester = own?.student.currentSemester;
  if (
    !programId ||
    currentSemester === null ||
    currentSemester === undefined ||
    !Number.isInteger(currentSemester) ||
    currentSemester < 1
  ) {
    throw forbidden('Student cohort is not configured');
  }
  // Students may submit only to assignments for their authoritative cohort.
  // A mismatch is reported as not found so assignment existence is not leaked.
  if (assignment.courseId !== programId || assignment.semester !== currentSemester) {
    throw notFound('Assignment');
  }
  const existing = await learningRepo.getSubmissionForStudent(ctx.db, assignmentId, studentId);
  if (existing && LOCKED.includes(existing.status)) {
    throw conflict('Submission already graded and cannot be changed', { status: existing.status });
  }
  if (!input.content || input.content.trim().length === 0) {
    throw business('SUBMISSION_EMPTY', 'Submission content is required');
  }
  const status = submissionStatusFor(new Date(), assignment.dueDate);
  const row = await learningRepo.upsertSubmission(ctx.db, {
    assignmentId,
    studentId,
    content: input.content,
    submittedAt: new Date(),
    status,
  });
  return row;
}

/** Faculty grading (authorization enforced by subject assignment). */
export async function gradeSubmission(
  ctx: AuthCtx,
  userId: string,
  submissionId: string,
  input: { marks: number; feedback?: string; return: boolean }
): Promise<Submission> {
  const existing = await learningRepo.getSubmissionById(ctx.db, submissionId);
  if (!existing) throw notFound('Submission');
  const assignment = await learningRepo.getAssignmentById(ctx.db, existing.assignmentId);
  if (!assignment) throw notFound('Assignment');
  await assertCanManageSubject(ctx, userId, assignment.subjectId);

  if (input.marks < 0) throw business('INVALID_MARKS', 'Marks cannot be negative');
  const max = Number(assignment.maxMarks);
  if (input.marks > max) {
    throw business('MARKS_EXCEED_MAXIMUM', `Marks cannot exceed the assignment maximum of ${max}`);
  }
  if (existing.status === 'not_submitted') {
    throw business('SUBMISSION_NOT_SUBMITTED', 'Cannot grade a submission that has no content yet');
  }

  const updated = await learningRepo.updateSubmission(ctx.db, submissionId, {
    marks: String(input.marks),
    feedback: input.feedback,
    gradedAt: new Date(),
    status: input.return ? 'returned' : 'graded',
  });
  if (!updated) throw notFound('Submission');
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'submission.graded',
    resourceType: 'submission',
    resourceId: submissionId,
    requestId: ctx.requestId,
    metadata: { marks: input.marks, returned: input.return },
  });
  return updated;
}

export async function getOwnSubmission(ctx: AuthCtx, userId: string, submissionId: string): Promise<Submission> {
  const existing = await learningRepo.getSubmissionById(ctx.db, submissionId);
  if (!existing) throw notFound('Submission');
  const studentId = await scope.requireStudentIdForUser(ctx.db, userId);
  if (existing.studentId !== studentId) {
    throw forbidden('Not your submission');
  }
  return existing;
}

export function marksForSubmission(submission: Submission) {
  return { marks: numOf(submission.marks) };
}
