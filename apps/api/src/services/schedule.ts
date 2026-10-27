// Service layer: class timetable and exam timetable entries
// (spec.md 5.6/5.7). Conflict policy: conflicting cohort/faculty rows are
// rejected with a stable error; time order is enforced in the DB and revalidated.

import type { TimetableEntry, ExamEntry } from '@campusos/db';
import type { Database } from '../db/client';
import * as scheduleRepo from '../repositories/schedule';
import * as academicRepo from '../repositories/academic';
import * as scope from '../lib/scope';
import { writeAudit } from '../lib/audit';
import { type ListQuery } from '../lib/pagination';
import { business, forbidden, notFound } from '../lib/errors';
import type { AuthCtx } from './people';

function assertTimeOrder(startTime: string, endTime: string, ctxMsg: string) {
  if (!(startTime < endTime)) {
    throw business('INVALID_TIME_RANGE', `${ctxMsg}: end time must be after start time`);
  }
}

// Class timetable ------------------------------------------------------------

export interface TimetableInput {
  courseId: string;
  semester: number;
  subjectId: string;
  facultyId: string;
  weekday: 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday';
  startTime: string;
  endTime: string;
  room: string;
  academicTerm: string;
  section?: string;
}

function validateTimetableInput(input: TimetableInput) {
  assertTimeOrder(input.startTime, input.endTime, 'Timetable entry');
  if (!input.subjectId) throw business('INVALID_SUBJECT', 'Class timetable entry requires a subject');
  if (!/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(input.startTime) || !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(input.endTime)) {
    throw business('INVALID_TIME_FORMAT', 'Times must use HH:MM[:SS] 24-hour format');
  }
}

/** Subject is offered for the given program/semester (spec 5.6 validation). */
async function assertSubjectOffered(db: Database, courseId: string, subjectId: string, semester: number) {
  const offerings = await academicRepo.listOfferings(db, { page: 1, pageSize: 1, q: undefined }, { courseId, subjectId, semester });
  if (offerings.total === 0) {
    throw business('SUBJECT_NOT_OFFERED', 'Subject is not offered for this program/semester');
  }
}

export async function createTimetableEntry(ctx: AuthCtx, input: TimetableInput): Promise<TimetableEntry> {
  validateTimetableInput(input);
  await assertSubjectOffered(ctx.db, input.courseId, input.subjectId, input.semester);
  const facultyRow = (await academicRepo.listFacultySubjects(ctx.db, { page: 1, pageSize: 1, q: undefined }, { facultyId: input.facultyId, subjectId: input.subjectId })).total;
  if (facultyRow === 0) {
    throw business('FACULTY_NOT_ASSIGNED', 'Faculty member is not assigned to this subject');
  }
  const conflicts = await scheduleRepo.findTimetableConflicts(ctx.db, {
    courseId: input.courseId,
    semester: input.semester,
    facultyId: input.facultyId,
    weekday: input.weekday,
    startTime: input.startTime,
    endTime: input.endTime,
    academicTerm: input.academicTerm,
  });
  if (conflicts.length > 0) {
    throw business('TIMETABLE_CONFLICT', 'A conflicting entry already exists for this cohort or faculty member', { conflicts });
  }
  const created = await scheduleRepo.insertTimetableEntry(ctx.db, input);
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'timetable_entry.created',
    resourceType: 'timetable_entry',
    resourceId: created.id,
    requestId: ctx.requestId,
  });
  return created;
}

export async function listTimetable(ctx: AuthCtx, query: ListQuery, filter: { courseId?: string; semester?: number; facultyId?: string; subjectId?: string; academicTerm?: string; weekday?: string }) {
  const { rows, total } = await scheduleRepo.listTimetableEntries(ctx.db, query, filter);
  return { data: rows.map((r) => ({ ...r.entry, courseCode: r.courseCode, courseName: r.courseName, subjectCode: r.subjectCode, subjectName: r.subjectName, facultyName: r.facultyName })), total, page: query.page, pageSize: query.pageSize };
}

export async function updateTimetableEntry(ctx: AuthCtx, id: string, patch: Partial<TimetableInput>): Promise<TimetableEntry> {
  const existing = await scheduleRepo.getTimetableEntryById(ctx.db, id);
  if (!existing) throw notFound('Timetable entry');
  const merged: TimetableInput = {
    courseId: patch.courseId ?? existing.courseId,
    semester: patch.semester ?? existing.semester,
    subjectId: patch.subjectId ?? existing.subjectId,
    facultyId: patch.facultyId ?? existing.facultyId,
    weekday: patch.weekday ?? existing.weekday,
    startTime: patch.startTime ?? existing.startTime,
    endTime: patch.endTime ?? existing.endTime,
    room: patch.room ?? existing.room,
    academicTerm: patch.academicTerm ?? existing.academicTerm,
  };
  validateTimetableInput(merged);
  await assertSubjectOffered(ctx.db, merged.courseId, merged.subjectId, merged.semester);
  const conflicts = await scheduleRepo.findTimetableConflicts(ctx.db, { ...merged, excludeId: id });
  if (conflicts.length > 0) {
    throw business('TIMETABLE_CONFLICT', 'A conflicting entry already exists for this cohort or faculty member', { conflicts });
  }
  const updated = await scheduleRepo.updateTimetableEntry(ctx.db, id, patch);
  if (!updated) throw notFound('Timetable entry');
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'timetable_entry.updated',
    resourceType: 'timetable_entry',
    resourceId: id,
    requestId: ctx.requestId,
  });
  return updated;
}

export async function deleteTimetableEntry(ctx: AuthCtx, id: string) {
  const existing = await scheduleRepo.getTimetableEntryById(ctx.db, id);
  if (!existing) throw notFound('Timetable entry');
  await scheduleRepo.deleteTimetableEntry(ctx.db, id);
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'timetable_entry.deleted',
    resourceType: 'timetable_entry',
    resourceId: id,
    requestId: ctx.requestId,
  });
}

// Exam timetable -------------------------------------------------------------

export interface ExamInput {
  courseId: string;
  semester: number;
  subjectId: string;
  examDate: string;
  startTime: string;
  endTime: string;
  venue: string;
  academicTerm: string;
}

export async function createExamEntry(ctx: AuthCtx, input: ExamInput): Promise<ExamEntry> {
  assertTimeOrder(input.startTime, input.endTime, 'Exam entry');
  await assertSubjectOffered(ctx.db, input.courseId, input.subjectId, input.semester);
  const conflicts = await scheduleRepo.findExamConflicts(ctx.db, {
    courseId: input.courseId,
    semester: input.semester,
    examDate: input.examDate,
    startTime: input.startTime,
    endTime: input.endTime,
    academicTerm: input.academicTerm,
  });
  if (conflicts.length > 0) {
    throw business('EXAM_CONFLICT', 'This cohort already has an overlapping exam scheduled at that date and time', { conflicts });
  }
  const created = await scheduleRepo.insertExamEntry(ctx.db, input);
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'exam_entry.created',
    resourceType: 'exam_entry',
    resourceId: created.id,
    requestId: ctx.requestId,
  });
  return created;
}

export async function updateExamEntry(ctx: AuthCtx, id: string, patch: Partial<ExamInput>): Promise<ExamEntry> {
  const existing = await scheduleRepo.getExamEntryById(ctx.db, id);
  if (!existing) throw notFound('Exam entry');
  const merged: ExamInput = {
    courseId: patch.courseId ?? existing.courseId,
    semester: patch.semester ?? existing.semester,
    subjectId: patch.subjectId ?? existing.subjectId,
    examDate: patch.examDate ?? existing.examDate,
    startTime: patch.startTime ?? existing.startTime,
    endTime: patch.endTime ?? existing.endTime,
    venue: patch.venue ?? existing.venue,
    academicTerm: patch.academicTerm ?? existing.academicTerm,
  };
  assertTimeOrder(merged.startTime, merged.endTime, 'Exam entry');
  const conflicts = await scheduleRepo.findExamConflicts(ctx.db, { ...merged, excludeId: id });
  if (conflicts.length > 0) {
    throw business('EXAM_CONFLICT', 'This cohort already has an overlapping exam scheduled at that date and time', { conflicts });
  }
  const updated = await scheduleRepo.updateExamEntry(ctx.db, id, patch);
  if (!updated) throw notFound('Exam entry');
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'exam_entry.updated',
    resourceType: 'exam_entry',
    resourceId: id,
    requestId: ctx.requestId,
  });
  return updated;
}

/** Publish/unpublish an exam entry (spec 5.7). */
export async function publishExamEntry(ctx: AuthCtx, id: string, state: 'draft' | 'published' | 'archived'): Promise<ExamEntry> {
  const updated = await scheduleRepo.updateExamEntry(ctx.db, id, { publicationState: state });
  if (!updated) throw notFound('Exam entry');
  if (state === 'published') {
    const conflicts = await scheduleRepo.findExamConflicts(ctx.db, {
      courseId: updated.courseId,
      semester: updated.semester,
      examDate: updated.examDate,
      startTime: updated.startTime,
      endTime: updated.endTime,
      academicTerm: updated.academicTerm,
      excludeId: id,
    });
    if (conflicts.length > 0) {
      throw business('EXAM_CONFLICT', 'Cannot publish: the cohort has an overlapping published exam', { conflicts });
    }
  }
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'exam_entry.published',
    resourceType: 'exam_entry',
    resourceId: id,
    requestId: ctx.requestId,
    metadata: { state },
  });
  return updated;
}

export async function deleteExamEntry(ctx: AuthCtx, id: string) {
  const existing = await scheduleRepo.getExamEntryById(ctx.db, id);
  if (!existing) throw notFound('Exam entry');
  if (existing.publicationState === 'published') {
    throw business('EXAM_PUBLISHED', 'Unpublish the exam entry before deleting it');
  }
  await scheduleRepo.deleteExamEntry(ctx.db, id);
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'exam_entry.deleted',
    resourceType: 'exam_entry',
    resourceId: id,
    requestId: ctx.requestId,
  });
}

// Faculty scope ---------------------------------------------------------------

export async function assertFacultyExamSubject(ctx: AuthCtx, facultyId: string, subjectId: string) {
  await scope.assertFacultyAssigned(ctx.db, facultyId, subjectId);
}

export async function assertNotStudent(cmd: string) {
  throw forbidden(`${cmd} is not available for student accounts`);
}
