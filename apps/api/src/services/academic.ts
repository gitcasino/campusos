// Service layer: programs (courses), subjects, subject offerings,
// faculty-subject assignments (spec.md 5.4/5.5).

import type { Course, Subject } from '@campusos/db';
import * as academicRepo from '../repositories/academic';
import * as peopleRepo from '../repositories/people';
import { writeAudit } from '../lib/audit';
import { type ListQuery } from '../lib/pagination';
import { DURATION_SEMESTERS_MIN, SEMESTER_MIN } from '../lib/validation';
import { business, conflict, notFound } from '../lib/errors';
import type { AuthCtx } from '../lib/auth-context';
import type { Database } from '../db/client';

// Courses (programs) ---------------------------------------------------------

export interface CourseInput {
  code: string;
  name: string;
  description?: string;
  durationSemesters: number;
  isActive?: boolean;
}

export async function createCourse(ctx: AuthCtx, input: CourseInput): Promise<Course> {
  if (input.durationSemesters < DURATION_SEMESTERS_MIN) {
    throw business('INVALID_DURATION', 'Program duration must be at least 1 semester');
  }
  const created = await academicRepo.insertCourse(ctx.db, input);
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'course.created',
    resourceType: 'course',
    resourceId: created.id,
    requestId: ctx.requestId,
    metadata: { code: created.code },
  });
  return created;
}

export async function updateCourse(ctx: AuthCtx, id: string, patch: Partial<CourseInput>): Promise<Course> {
  const updated = await academicRepo.updateCourse(ctx.db, id, patch);
  if (!updated) throw notFound('Program');
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'course.updated',
    resourceType: 'course',
    resourceId: id,
    requestId: ctx.requestId,
  });
  return updated;
}

export async function listCourses(ctx: AuthCtx, query: ListQuery, filter: { isActive?: boolean }) {
  const { rows, total } = await academicRepo.listCourses(ctx.db, query, filter);
  return { data: rows, total, page: query.page, pageSize: query.pageSize };
}

// Subjects -------------------------------------------------------------------

export interface SubjectInput {
  code: string;
  name: string;
  description?: string;
  isActive?: boolean;
}

export async function createSubject(ctx: AuthCtx, input: SubjectInput): Promise<Subject> {
  const created = await academicRepo.insertSubject(ctx.db, input);
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'subject.created',
    resourceType: 'subject',
    resourceId: created.id,
    requestId: ctx.requestId,
    metadata: { code: created.code },
  });
  return created;
}

export async function updateSubject(ctx: AuthCtx, id: string, patch: Partial<SubjectInput>): Promise<Subject> {
  const updated = await academicRepo.updateSubject(ctx.db, id, patch);
  if (!updated) throw notFound('Subject');
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'subject.updated',
    resourceType: 'subject',
    resourceId: id,
    requestId: ctx.requestId,
  });
  return updated;
}

export async function listSubjects(ctx: AuthCtx, query: ListQuery, filter: { isActive?: boolean }) {
  const { rows, total } = await academicRepo.listSubjects(ctx.db, query, filter);
  return { data: rows, total, page: query.page, pageSize: query.pageSize };
}

// Subject offerings ----------------------------------------------------------

export interface OfferingInput {
  courseId: string;
  subjectId: string;
  semester: number;
  isRequired?: boolean;
  credits?: number;
}

export const SUBJECT_NOT_OFFERED_MESSAGE = 'Subject is not offered for this program/semester';

export interface OfferingContext {
  courseId: string;
  subjectId: string;
  semester: number;
}

export async function assertOfferingContext(db: Database, context: OfferingContext): Promise<void> {
  const [courseRow, subjectRow] = await Promise.all([
    academicRepo.getCourseById(db, context.courseId),
    academicRepo.getSubjectById(db, context.subjectId),
  ]);
  if (!courseRow) throw notFound('Program');
  if (!subjectRow) throw notFound('Subject');
  if (context.semester < SEMESTER_MIN || context.semester > courseRow.durationSemesters) {
    throw business(
      'SEMESTER_OUT_OF_RANGE',
      `Semester must be between 1 and ${courseRow.durationSemesters} for ${courseRow.code}`
    );
  }
  const offering = await academicRepo.listOfferings(db, { page: 1, pageSize: 1 }, context);
  if (offering.total === 0) {
    throw business('SUBJECT_NOT_OFFERED', SUBJECT_NOT_OFFERED_MESSAGE);
  }
}

export async function createOffering(ctx: AuthCtx, input: OfferingInput) {
  const [courseRow, subjectRow] = await Promise.all([
    academicRepo.getCourseById(ctx.db, input.courseId),
    academicRepo.getSubjectById(ctx.db, input.subjectId),
  ]);
  if (!courseRow) throw notFound('Program');
  if (!subjectRow) throw notFound('Subject');
  const semester = input.semester ?? 1;
  if (semester < SEMESTER_MIN || semester > courseRow.durationSemesters) {
    throw business('SEMESTER_OUT_OF_RANGE', `Semester must be between 1 and ${courseRow.durationSemesters} for ${courseRow.code}`);
  }
  try {
    const created = await academicRepo.insertOffering(ctx.db, {
      courseId: input.courseId,
      subjectId: input.subjectId,
      semester,
      isRequired: input.isRequired,
      credits: input.credits,
    });
    await writeAudit(ctx.db, {
      actorUserId: ctx.actorUserId,
      action: 'offering.created',
      resourceType: 'subject_offering',
      resourceId: created.id,
      requestId: ctx.requestId,
      metadata: { course: courseRow.code, subject: subjectRow.code, semester },
    });
    return created;
  } catch (err) {
    // Unique (course, subject, semester) violation surfaces as a conflict.
    if (isUniqueViolation(err)) {
      throw conflict('This subject is already offered in that program/semester');
    }
    throw err;
  }
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

function offeringDependencyError(dependencies: academicRepo.OfferingDependencyCounts) {
  return business(
    'OFFERING_HAS_DEPENDENCIES',
    'Offering has dependent academic records and cannot be deleted',
    { dependencies }
  );
}

function hasOfferingDependencies(dependencies: academicRepo.OfferingDependencyCounts): boolean {
  return Object.values(dependencies).some((count) => count > 0);
}

export async function deleteOffering(ctx: AuthCtx, id: string) {
  const existing = await academicRepo.getOfferingById(ctx.db, id);
  if (!existing) throw notFound('Offering');
  const dependencies = await academicRepo.countOfferingDependencies(ctx.db, existing);
  if (hasOfferingDependencies(dependencies)) throw offeringDependencyError(dependencies);
  const deleted = await academicRepo.deleteOfferingAtomically(ctx.db, id);
  if (!deleted) {
    const current = await academicRepo.getOfferingById(ctx.db, id);
    if (!current) throw notFound('Offering');
    const currentDependencies = await academicRepo.countOfferingDependencies(ctx.db, current);
    if (hasOfferingDependencies(currentDependencies)) {
      throw offeringDependencyError(currentDependencies);
    }
    throw business('OFFERING_WRITE_REJECTED', 'Offering could not be deleted');
  }
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'offering.deleted',
    resourceType: 'subject_offering',
    resourceId: id,
    requestId: ctx.requestId,
  });
}

export async function listOfferings(ctx: AuthCtx, query: ListQuery, filter: { courseId?: string; subjectId?: string; semester?: number }) {
  const { rows, total } = await academicRepo.listOfferings(ctx.db, query, filter);
  return { data: rows, total, page: query.page, pageSize: query.pageSize };
}

// Faculty-subject assignments ------------------------------------------------

export async function createFacultySubject(ctx: AuthCtx, input: { facultyId: string; subjectId: string }) {
  const [facultyRow, subjectRow] = await Promise.all([
    peopleRepo.getFacultyById(ctx.db, input.facultyId),
    academicRepo.getSubjectById(ctx.db, input.subjectId),
  ]);
  if (!facultyRow) throw notFound('Faculty');
  if (!subjectRow) throw notFound('Subject');
  try {
    const created = await academicRepo.insertFacultySubject(ctx.db, input);
    await writeAudit(ctx.db, {
      actorUserId: ctx.actorUserId,
      action: 'faculty_subject.created',
      resourceType: 'faculty_subject',
      resourceId: created.id,
      requestId: ctx.requestId,
      metadata: { faculty: facultyRow.staffId, subject: subjectRow.code },
    });
    return created;
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw conflict('Faculty member is already assigned to this subject');
    }
    throw err;
  }
}

export async function deleteFacultySubject(ctx: AuthCtx, id: string) {
  const existing = await academicRepo.getFacultySubjectById(ctx.db, id);
  if (!existing) throw notFound('Faculty subject assignment');
  const timetableEntries = await academicRepo.countFacultySubjectTimetableEntries(ctx.db, id);
  if (timetableEntries > 0) {
    throw business(
      'FACULTY_SUBJECT_HAS_TIMETABLE_ENTRIES',
      'Faculty subject assignment is used by timetable entries',
      { timetableEntries }
    );
  }
  const deleted = await academicRepo.deleteFacultySubject(ctx.db, id);
  if (!deleted) {
    const current = await academicRepo.getFacultySubjectById(ctx.db, id);
    if (!current) throw notFound('Faculty subject assignment');
    const currentCount = await academicRepo.countFacultySubjectTimetableEntries(ctx.db, id);
    if (currentCount > 0) {
      throw business(
        'FACULTY_SUBJECT_HAS_TIMETABLE_ENTRIES',
        'Faculty subject assignment is used by timetable entries',
        { timetableEntries: currentCount }
      );
    }
    throw business('FACULTY_SUBJECT_DELETE_REJECTED', 'Faculty subject assignment could not be deleted');
  }
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'faculty_subject.deleted',
    resourceType: 'faculty_subject',
    resourceId: id,
    requestId: ctx.requestId,
  });
}

export async function listFacultySubjects(
  ctx: AuthCtx,
  query: ListQuery,
  filter: { facultyId?: string; subjectId?: string }
) {
  // Scope narrowing (faculty see only their own assignments) happens in the
  // route before calling this service function.
  const { rows, total } = await academicRepo.listFacultySubjects(ctx.db, query, filter);
  return { data: rows, total, page: query.page, pageSize: query.pageSize };
}
