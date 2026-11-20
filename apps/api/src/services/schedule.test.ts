// Mocked service-layer tests for services/schedule.ts.
// Repositories (schedule + academic), lib/scope, and lib/audit are mocked;
// lib/errors and lib/pagination stay real, service logic stays real.
// Timetable and exam writes validate time order, offering, faculty assignment
// and conflicts before atomic repository writes; failed validation or
// conditional writes never reach the audit trail.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../db/client';
import { writeAudit } from '../lib/audit';
import type { ListQuery } from '../lib/pagination';
import * as academicRepo from '../repositories/academic';
import * as scheduleRepo from '../repositories/schedule';
import * as scope from '../lib/scope';
import type { AuthCtx } from '../lib/auth-context';
import {
  assertFacultyExamSubject,
  assertNotStudent,
  createExamEntry,
  createTimetableEntry,
  deleteExamEntry,
  deleteTimetableEntry,
  listExamEntries,
  listTimetable,
  publishExamEntry,
  updateExamEntry,
  updateTimetableEntry,
  type ExamInput,
  type TimetableInput,
} from './schedule';

vi.mock('../repositories/schedule');
vi.mock('../repositories/academic');
vi.mock('../lib/scope');
vi.mock('../lib/audit');

const db = {} as Database;
const ctx: AuthCtx = { db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };
const query: ListQuery = { page: 2, pageSize: 10 };

/** Assert mocks were invoked in the given order (strictly increasing). */
function expectSequence(...mocks: Array<{ mock: { invocationCallOrder: number[] } }>) {
  const orders = mocks.map((m) => m.mock.invocationCallOrder[0]);
  for (let i = 1; i < orders.length; i++) {
    expect(orders[i]).toBeGreaterThan(orders[i - 1]);
  }
}

function mockOffered(total = 1) {
  vi.mocked(academicRepo.listOfferings).mockResolvedValue({ rows: [], total } as never);
}

function mockAssigned(total = 1) {
  vi.mocked(academicRepo.listFacultySubjects).mockResolvedValue({ rows: [], total } as never);
}

const ttInput: TimetableInput = {
  courseId: 'c-1',
  semester: 3,
  subjectId: 's-1',
  facultyId: 'f-1',
  weekday: 'monday',
  startTime: '09:00',
  endTime: '10:00',
  room: 'R-101',
  academicTerm: '2026-S1',
};

const examInput: ExamInput = {
  courseId: 'c-1',
  semester: 3,
  subjectId: 's-1',
  examDate: '2026-12-01',
  startTime: '09:00',
  endTime: '11:00',
  venue: 'Hall A',
  academicTerm: '2026-S1',
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe('assertNotStudent', () => {
  it('rejects every command with FORBIDDEN and the command name in the message', async () => {
    await expect(assertNotStudent('Publish exams')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
      message: 'Publish exams is not available for student accounts',
    });
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('assertFacultyExamSubject', () => {
  it('delegates straight to scope.assertFacultyAssigned with exact ids and no audit', async () => {
    await assertFacultyExamSubject(ctx, 'f-1', 's-1');

    expect(scope.assertFacultyAssigned).toHaveBeenCalledTimes(1);
    expect(scope.assertFacultyAssigned).toHaveBeenCalledWith(db, 'f-1', 's-1');
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('createTimetableEntry', () => {
  it('runs validation → offering → faculty → conflicts, then writes atomically and audits', async () => {
    mockOffered();
    mockAssigned();
    vi.mocked(scheduleRepo.findTimetableConflicts).mockResolvedValue([] as never);
    const created = { id: 't-1', ...ttInput };
    vi.mocked(scheduleRepo.createTimetableEntryAtomically).mockResolvedValue(created as never);

    const out = await createTimetableEntry(ctx, ttInput);

    expect(out).toEqual(created);
    expect(academicRepo.listOfferings).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 1, q: undefined },
      { courseId: 'c-1', subjectId: 's-1', semester: 3 },
    );
    expect(academicRepo.listFacultySubjects).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 1, q: undefined },
      { facultyId: 'f-1', subjectId: 's-1' },
    );
    expect(scheduleRepo.findTimetableConflicts).toHaveBeenCalledWith(db, ttInput);
    expect(scheduleRepo.createTimetableEntryAtomically).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ ...ttInput, id: expect.any(String) }),
    );
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'timetable_entry.created',
      resourceType: 'timetable_entry',
      resourceId: 't-1',
      requestId: 'req-1',
    });
    expectSequence(
      vi.mocked(academicRepo.listOfferings),
      vi.mocked(academicRepo.listFacultySubjects),
      vi.mocked(scheduleRepo.findTimetableConflicts),
      vi.mocked(scheduleRepo.createTimetableEntryAtomically),
      vi.mocked(writeAudit),
    );
  });

  it('rejects end <= start with INVALID_TIME_RANGE before any lookup', async () => {
    await expect(
      createTimetableEntry(ctx, { ...ttInput, startTime: '10:00', endTime: '09:00' }),
    ).rejects.toMatchObject({
      code: 'INVALID_TIME_RANGE',
      status: 422,
      message: 'Timetable entry: end time must be after start time',
    });
    expect(academicRepo.listOfferings).not.toHaveBeenCalled();
    expect(scheduleRepo.createTimetableEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('checks subject presence before time format (INVALID_SUBJECT wins for both violations)', async () => {
    await expect(
      createTimetableEntry(ctx, { ...ttInput, subjectId: '', startTime: '25:00', endTime: '26:00' }),
    ).rejects.toMatchObject({
      code: 'INVALID_SUBJECT',
      status: 422,
      message: 'Class timetable entry requires a subject',
    });
    expect(academicRepo.listOfferings).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects ordered but malformed times with INVALID_TIME_FORMAT', async () => {
    await expect(
      createTimetableEntry(ctx, { ...ttInput, startTime: '09:00', endTime: '09:61' }),
    ).rejects.toMatchObject({
      code: 'INVALID_TIME_FORMAT',
      status: 422,
      message: 'Times must use HH:MM[:SS] 24-hour format',
    });
    expect(academicRepo.listOfferings).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects SUBJECT_NOT_OFFERED with exact lookup args and stops', async () => {
    mockOffered(0);

    await expect(createTimetableEntry(ctx, ttInput)).rejects.toMatchObject({
      code: 'SUBJECT_NOT_OFFERED',
      status: 422,
      message: 'Subject is not offered for this program/semester',
    });
    expect(academicRepo.listOfferings).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 1, q: undefined },
      { courseId: 'c-1', subjectId: 's-1', semester: 3 },
    );
    expect(academicRepo.listFacultySubjects).not.toHaveBeenCalled();
    expect(scheduleRepo.findTimetableConflicts).not.toHaveBeenCalled();
    expect(scheduleRepo.createTimetableEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects FACULTY_NOT_ASSIGNED after the offering check and stops', async () => {
    mockOffered();
    mockAssigned(0);

    await expect(createTimetableEntry(ctx, ttInput)).rejects.toMatchObject({
      code: 'FACULTY_NOT_ASSIGNED',
      status: 422,
      message: 'Faculty member is not assigned to this subject',
    });
    expect(academicRepo.listFacultySubjects).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 1, q: undefined },
      { facultyId: 'f-1', subjectId: 's-1' },
    );
    expect(scheduleRepo.findTimetableConflicts).not.toHaveBeenCalled();
    expect(scheduleRepo.createTimetableEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it.each([
    ['faculty', { id: 'faculty-clash', courseId: 'c-2', semester: 3 }],
    ['room', { id: 'room-clash', courseId: 'c-3', semester: 3 }],
    ['class-section', { id: 'section-clash', courseId: 'c-1', semester: 3 }],
  ] as const)('surfaces %s double-booking with conflict details and skips the write', async (_kind, conflict) => {
    mockOffered();
    mockAssigned();
    const conflicts = [conflict];
    vi.mocked(scheduleRepo.findTimetableConflicts).mockResolvedValue(conflicts as never);

    await expect(createTimetableEntry(ctx, ttInput)).rejects.toMatchObject({
      code: 'TIMETABLE_CONFLICT',
      status: 422,
      message: 'A conflicting entry already exists for this cohort or faculty member',
      details: { conflicts },
    });
    expect(scheduleRepo.createTimetableEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('revalidates after a conditional write miss and writes no audit', async () => {
    mockOffered();
    mockAssigned();
    vi.mocked(scheduleRepo.findTimetableConflicts).mockResolvedValueOnce([] as never);
    vi.mocked(scheduleRepo.createTimetableEntryAtomically).mockResolvedValue(null as never);
    const conflicts = [{ id: 't-9', courseId: 'c-1', semester: 3 }];
    vi.mocked(scheduleRepo.findTimetableConflicts).mockResolvedValueOnce(conflicts as never);

    await expect(createTimetableEntry(ctx, ttInput)).rejects.toMatchObject({
      code: 'TIMETABLE_CONFLICT',
      details: { conflicts },
    });
    expect(scheduleRepo.createTimetableEntryAtomically).toHaveBeenCalledTimes(1);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('propagates atomic write failures without auditing', async () => {
    mockOffered();
    mockAssigned();
    vi.mocked(scheduleRepo.findTimetableConflicts).mockResolvedValue([] as never);
    const err = new Error('db down');
    vi.mocked(scheduleRepo.createTimetableEntryAtomically).mockRejectedValue(err);

    await expect(createTimetableEntry(ctx, ttInput)).rejects.toBe(err);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('listExamEntries', () => {
  it('flattens joined rows into entry fields plus codes/names and returns the envelope', async () => {
    const entry = { id: 'e-1', courseId: 'c-1', examDate: '2026-05-01' };
    vi.mocked(scheduleRepo.listExamEntries).mockResolvedValue({
      rows: [
        {
          entry: entry as never,
          courseCode: 'CS',
          subjectCode: 'CS101',
          subjectName: 'Intro',
        },
      ],
      total: 4,
    } as never);
    const filter = { courseId: 'c-1', publicationState: 'published' as const };

    const out = await listExamEntries(ctx, query, filter);

    expect(out).toEqual({
      data: [
        {
          id: 'e-1',
          courseId: 'c-1',
          examDate: '2026-05-01',
          courseCode: 'CS',
          subjectCode: 'CS101',
          subjectName: 'Intro',
        },
      ],
      total: 4,
      page: 2,
      pageSize: 10,
    });
    expect(scheduleRepo.listExamEntries).toHaveBeenCalledWith(db, query, filter);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('listTimetable', () => {
  it('flattens joined rows into entry fields plus codes/names and returns the envelope', async () => {
    const entry = { id: 't-1', courseId: 'c-1', startTime: '09:00' };
    vi.mocked(scheduleRepo.listTimetableEntries).mockResolvedValue({
      rows: [
        {
          entry: entry as never,
          courseCode: 'CS',
          courseName: 'Computer Science',
          subjectCode: 'CS101',
          subjectName: 'Intro',
          facultyName: 'Dr. Ada',
        },
      ],
      total: 9,
    } as never);
    const filter = { courseId: 'c-1', weekday: 'monday' };

    const out = await listTimetable(ctx, query, filter);

    expect(out).toEqual({
      data: [
        {
          id: 't-1',
          courseId: 'c-1',
          startTime: '09:00',
          courseCode: 'CS',
          courseName: 'Computer Science',
          subjectCode: 'CS101',
          subjectName: 'Intro',
          facultyName: 'Dr. Ada',
        },
      ],
      total: 9,
      page: 2,
      pageSize: 10,
    });
    expect(scheduleRepo.listTimetableEntries).toHaveBeenCalledWith(db, query, filter);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('updateTimetableEntry', () => {
  const existing = {
    id: 't-1',
    courseId: 'c-1',
    semester: 3,
    subjectId: 's-1',
    facultyId: 'f-1',
    weekday: 'monday',
    startTime: '09:00',
    endTime: '10:00',
    room: 'R-101',
    academicTerm: '2026-S1',
    section: 'A',
  };

  it('merges patch over existing, revalidates offering/faculty/conflicts, then writes atomically', async () => {
    vi.mocked(scheduleRepo.getTimetableEntryById).mockResolvedValue(existing as never);
    mockOffered();
    mockAssigned();
    vi.mocked(scheduleRepo.findTimetableConflicts).mockResolvedValue([] as never);
    const patched = { ...existing, room: 'R-202', section: 'B' };
    vi.mocked(scheduleRepo.updateTimetableEntryAtomically).mockResolvedValue(patched as never);
    const patch = { room: 'R-202', section: 'B' };

    const out = await updateTimetableEntry(ctx, 't-1', patch);

    expect(out).toEqual(patched);
    expect(academicRepo.listOfferings).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 1, q: undefined },
      { courseId: 'c-1', subjectId: 's-1', semester: 3 },
    );
    expect(academicRepo.listFacultySubjects).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 1, q: undefined },
      { facultyId: 'f-1', subjectId: 's-1' },
    );
    expect(scheduleRepo.findTimetableConflicts).toHaveBeenCalledWith(db, {
      courseId: 'c-1',
      semester: 3,
      subjectId: 's-1',
      facultyId: 'f-1',
      weekday: 'monday',
      startTime: '09:00',
      endTime: '10:00',
      room: 'R-202',
      academicTerm: '2026-S1',
      section: 'B',
      excludeId: 't-1',
    });
    expect(scheduleRepo.updateTimetableEntryAtomically).toHaveBeenCalledWith(db, 't-1', patch);
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'timetable_entry.updated',
      resourceType: 'timetable_entry',
      resourceId: 't-1',
      requestId: 'req-1',
    });
    expectSequence(
      vi.mocked(scheduleRepo.getTimetableEntryById),
      vi.mocked(academicRepo.listOfferings),
      vi.mocked(academicRepo.listFacultySubjects),
      vi.mocked(scheduleRepo.findTimetableConflicts),
      vi.mocked(scheduleRepo.updateTimetableEntryAtomically),
      vi.mocked(writeAudit),
    );
  });

  it('throws NOT_FOUND for a missing entry before validating or mutating', async () => {
    vi.mocked(scheduleRepo.getTimetableEntryById).mockResolvedValue(null as never);

    await expect(updateTimetableEntry(ctx, 'missing', { room: 'X' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Timetable entry not found',
    });
    expect(academicRepo.listOfferings).not.toHaveBeenCalled();
    expect(scheduleRepo.updateTimetableEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('validates the merged times (patch can break an otherwise valid entry)', async () => {
    vi.mocked(scheduleRepo.getTimetableEntryById).mockResolvedValue(existing as never);

    await expect(
      updateTimetableEntry(ctx, 't-1', { endTime: '08:00' }),
    ).rejects.toMatchObject({
      code: 'INVALID_TIME_RANGE',
      status: 422,
      message: 'Timetable entry: end time must be after start time',
    });
    expect(academicRepo.listOfferings).not.toHaveBeenCalled();
    expect(scheduleRepo.updateTimetableEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects SUBJECT_NOT_OFFERED on the merged row before conflict checking', async () => {
    vi.mocked(scheduleRepo.getTimetableEntryById).mockResolvedValue(existing as never);
    mockOffered(0);

    await expect(updateTimetableEntry(ctx, 't-1', { room: 'R-202' })).rejects.toMatchObject({
      code: 'SUBJECT_NOT_OFFERED',
      status: 422,
    });
    expect(academicRepo.listFacultySubjects).not.toHaveBeenCalled();
    expect(scheduleRepo.findTimetableConflicts).not.toHaveBeenCalled();
    expect(scheduleRepo.updateTimetableEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects an invalid faculty/subject pair on update instead of bypassing create validation', async () => {
    vi.mocked(scheduleRepo.getTimetableEntryById).mockResolvedValue(existing as never);
    mockOffered();
    mockAssigned(0);

    await expect(updateTimetableEntry(ctx, 't-1', { facultyId: 'f-2' })).rejects.toMatchObject({
      code: 'FACULTY_NOT_ASSIGNED',
      status: 422,
      message: 'Faculty member is not assigned to this subject',
    });
    expect(academicRepo.listFacultySubjects).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 1, q: undefined },
      { facultyId: 'f-2', subjectId: 's-1' },
    );
    expect(scheduleRepo.findTimetableConflicts).not.toHaveBeenCalled();
    expect(scheduleRepo.updateTimetableEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it.each([
    ['faculty', { id: 'faculty-clash', courseId: 'c-2', semester: 3 }],
    ['room', { id: 'room-clash', courseId: 'c-3', semester: 3 }],
    ['class-section', { id: 'section-clash', courseId: 'c-1', semester: 3 }],
  ] as const)('rejects %s double-booking on update with excludeId and skips the write', async (_kind, conflict) => {
    vi.mocked(scheduleRepo.getTimetableEntryById).mockResolvedValue(existing as never);
    mockOffered();
    mockAssigned();
    const conflicts = [conflict];
    vi.mocked(scheduleRepo.findTimetableConflicts).mockResolvedValue(conflicts as never);

    await expect(updateTimetableEntry(ctx, 't-1', { room: 'R-202' })).rejects.toMatchObject({
      code: 'TIMETABLE_CONFLICT',
      status: 422,
      details: { conflicts },
    });
    expect(scheduleRepo.findTimetableConflicts).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ excludeId: 't-1' }),
    );
    expect(scheduleRepo.updateTimetableEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('revalidates after a conditional update miss and writes no audit', async () => {
    vi.mocked(scheduleRepo.getTimetableEntryById).mockResolvedValue(existing as never);
    mockOffered();
    mockAssigned();
    vi.mocked(scheduleRepo.findTimetableConflicts).mockResolvedValueOnce([] as never);
    vi.mocked(scheduleRepo.updateTimetableEntryAtomically).mockResolvedValue(null as never);
    const conflicts = [{ id: 't-9', courseId: 'c-1', semester: 3 }];
    vi.mocked(scheduleRepo.findTimetableConflicts).mockResolvedValueOnce(conflicts as never);

    await expect(updateTimetableEntry(ctx, 't-1', { room: 'R-202' })).rejects.toMatchObject({
      code: 'TIMETABLE_CONFLICT',
      details: { conflicts },
    });
    expect(scheduleRepo.updateTimetableEntryAtomically).toHaveBeenCalledTimes(1);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('maps a conditional update miss with no current row to NOT_FOUND', async () => {
    vi.mocked(scheduleRepo.getTimetableEntryById)
      .mockResolvedValueOnce(existing as never)
      .mockResolvedValueOnce(null as never);
    mockOffered();
    mockAssigned();
    vi.mocked(scheduleRepo.findTimetableConflicts).mockResolvedValue([] as never);
    vi.mocked(scheduleRepo.updateTimetableEntryAtomically).mockResolvedValue(null as never);

    await expect(updateTimetableEntry(ctx, 't-1', { room: 'R-202' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Timetable entry not found',
    });
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('deleteTimetableEntry', () => {
  it('deletes under the lock, then audits timetable_entry.deleted', async () => {
    vi.mocked(scheduleRepo.deleteTimetableEntryAtomically).mockResolvedValue(true as never);

    await deleteTimetableEntry(ctx, 't-1');

    expect(scheduleRepo.deleteTimetableEntryAtomically).toHaveBeenCalledWith(db, 't-1');
    expect(scheduleRepo.getTimetableEntryById).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'timetable_entry.deleted',
      resourceType: 'timetable_entry',
      resourceId: 't-1',
      requestId: 'req-1',
    });
  });

  it('maps a conditional delete miss with no current row to NOT_FOUND', async () => {
    vi.mocked(scheduleRepo.deleteTimetableEntryAtomically).mockResolvedValue(false as never);
    vi.mocked(scheduleRepo.getTimetableEntryById).mockResolvedValue(null as never);

    await expect(deleteTimetableEntry(ctx, 'missing')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Timetable entry not found',
    });
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('maps a conditional delete miss on an existing row to TIMETABLE_CONFLICT', async () => {
    vi.mocked(scheduleRepo.deleteTimetableEntryAtomically).mockResolvedValue(false as never);
    vi.mocked(scheduleRepo.getTimetableEntryById).mockResolvedValue({ id: 't-1' } as never);

    await expect(deleteTimetableEntry(ctx, 't-1')).rejects.toMatchObject({
      code: 'TIMETABLE_CONFLICT',
      status: 422,
    });
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('createExamEntry', () => {
  it('checks time order → offering → faculty → published conflicts, then inserts atomically and audits', async () => {
    mockOffered();
    mockAssigned();
    vi.mocked(scheduleRepo.findExamConflicts).mockResolvedValue([] as never);
    const created = { id: 'e-1', ...examInput };
    vi.mocked(scheduleRepo.createExamEntryAtomically).mockResolvedValue(created as never);

    const out = await createExamEntry(ctx, examInput);

    expect(out).toEqual(created);
    expect(academicRepo.listOfferings).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 1, q: undefined },
      { courseId: 'c-1', subjectId: 's-1', semester: 3 },
    );
    expect(academicRepo.listFacultySubjects).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 1, q: undefined },
      { subjectId: 's-1' },
    );
    expect(scheduleRepo.findExamConflicts).toHaveBeenCalledWith(db, {
      courseId: 'c-1',
      semester: 3,
      subjectId: 's-1',
      examDate: '2026-12-01',
      startTime: '09:00',
      endTime: '11:00',
      academicTerm: '2026-S1',
      excludeId: undefined,
    });
    expect(scheduleRepo.createExamEntryAtomically).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ ...examInput, id: expect.any(String) }),
    );
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'exam_entry.created',
      resourceType: 'exam_entry',
      resourceId: 'e-1',
      requestId: 'req-1',
    });
    expectSequence(
      vi.mocked(academicRepo.listOfferings),
      vi.mocked(academicRepo.listFacultySubjects),
      vi.mocked(scheduleRepo.findExamConflicts),
      vi.mocked(scheduleRepo.createExamEntryAtomically),
      vi.mocked(writeAudit),
    );
  });

  it('rejects end <= start with INVALID_TIME_RANGE before any lookup', async () => {
    await expect(
      createExamEntry(ctx, { ...examInput, startTime: '11:00', endTime: '11:00' }),
    ).rejects.toMatchObject({
      code: 'INVALID_TIME_RANGE',
      status: 422,
      message: 'Exam entry: end time must be after start time',
    });
    expect(academicRepo.listOfferings).not.toHaveBeenCalled();
    expect(scheduleRepo.findExamConflicts).not.toHaveBeenCalled();
    expect(scheduleRepo.createExamEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects SUBJECT_NOT_OFFERED and stops before conflict checking or writing', async () => {
    mockOffered(0);

    await expect(createExamEntry(ctx, examInput)).rejects.toMatchObject({
      code: 'SUBJECT_NOT_OFFERED',
      status: 422,
      message: 'Subject is not offered for this program/semester',
    });
    expect(academicRepo.listFacultySubjects).not.toHaveBeenCalled();
    expect(scheduleRepo.findExamConflicts).not.toHaveBeenCalled();
    expect(scheduleRepo.createExamEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects an unassigned faculty subject before conflict checking or writing', async () => {
    mockOffered();
    mockAssigned(0);

    await expect(createExamEntry(ctx, examInput)).rejects.toMatchObject({
      code: 'FACULTY_NOT_ASSIGNED',
      status: 422,
      message: 'No faculty member is assigned to this subject',
    });
    expect(scheduleRepo.findExamConflicts).not.toHaveBeenCalled();
    expect(scheduleRepo.createExamEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('surfaces EXAM_CONFLICT with conflict rows in details and skips the atomic insert', async () => {
    mockOffered();
    mockAssigned();
    const conflicts = [{ id: 'e-9' }];
    vi.mocked(scheduleRepo.findExamConflicts).mockResolvedValue(conflicts as never);

    await expect(createExamEntry(ctx, examInput)).rejects.toMatchObject({
      code: 'EXAM_CONFLICT',
      status: 422,
      message: 'This cohort already has an overlapping exam scheduled at that date and time',
      details: { conflicts },
    });
    expect(scheduleRepo.createExamEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('treats a conditional-insert miss as a conflict after revalidation and writes nothing', async () => {
    mockOffered();
    mockAssigned();
    vi.mocked(scheduleRepo.findExamConflicts).mockResolvedValueOnce([] as never);
    vi.mocked(scheduleRepo.createExamEntryAtomically).mockResolvedValue(null as never);
    const conflicts = [{ id: 'e-9' }];
    vi.mocked(scheduleRepo.findExamConflicts).mockResolvedValueOnce(conflicts as never);

    await expect(createExamEntry(ctx, examInput)).rejects.toMatchObject({
      code: 'EXAM_CONFLICT',
      details: { conflicts },
    });
    expect(scheduleRepo.createExamEntryAtomically).toHaveBeenCalledTimes(1);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('propagates atomic write failures without auditing', async () => {
    mockOffered();
    mockAssigned();
    vi.mocked(scheduleRepo.findExamConflicts).mockResolvedValue([] as never);
    const err = new Error('db down');
    vi.mocked(scheduleRepo.createExamEntryAtomically).mockRejectedValue(err);

    await expect(createExamEntry(ctx, examInput)).rejects.toBe(err);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('ordered but malformed times still pass schema-level format checks', async () => {
    mockOffered();
    mockAssigned();
    vi.mocked(scheduleRepo.findExamConflicts).mockResolvedValue([] as never);
    const created = { id: 'e-1' };
    vi.mocked(scheduleRepo.createExamEntryAtomically).mockResolvedValue(created as never);

    await createExamEntry(ctx, { ...examInput, startTime: '25:00', endTime: '26:00' });

    expect(scheduleRepo.createExamEntryAtomically).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ startTime: '25:00', endTime: '26:00' }),
    );
    expect(writeAudit).toHaveBeenCalledTimes(1);
  });
});

describe('updateExamEntry', () => {
  const existing = {
    id: 'e-1',
    courseId: 'c-1',
    semester: 3,
    subjectId: 's-1',
    examDate: '2026-12-01',
    startTime: '09:00',
    endTime: '11:00',
    venue: 'Hall A',
    academicTerm: '2026-S1',
    publicationState: 'draft',
  };

  it('merges, revalidates offering/faculty/conflicts, then updates atomically and audits', async () => {
    vi.mocked(scheduleRepo.getExamEntryById).mockResolvedValue(existing as never);
    mockOffered();
    mockAssigned();
    vi.mocked(scheduleRepo.findExamConflicts).mockResolvedValue([] as never);
    const patched = { ...existing, venue: 'Hall B' };
    vi.mocked(scheduleRepo.updateExamEntryAtomically).mockResolvedValue(patched as never);
    const patch = { venue: 'Hall B' };

    const out = await updateExamEntry(ctx, 'e-1', patch);

    expect(out).toEqual(patched);
    expect(scheduleRepo.findExamConflicts).toHaveBeenCalledWith(db, {
      courseId: 'c-1',
      semester: 3,
      subjectId: 's-1',
      examDate: '2026-12-01',
      startTime: '09:00',
      endTime: '11:00',
      academicTerm: '2026-S1',
      excludeId: 'e-1',
    });
    expect(scheduleRepo.updateExamEntryAtomically).toHaveBeenCalledWith(db, 'e-1', patch);
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'exam_entry.updated',
      resourceType: 'exam_entry',
      resourceId: 'e-1',
      requestId: 'req-1',
    });
    expectSequence(
      vi.mocked(scheduleRepo.getExamEntryById),
      vi.mocked(academicRepo.listOfferings),
      vi.mocked(academicRepo.listFacultySubjects),
      vi.mocked(scheduleRepo.findExamConflicts),
      vi.mocked(scheduleRepo.updateExamEntryAtomically),
      vi.mocked(writeAudit),
    );
  });

  it('revalidates the merged offering and faculty when the patch changes them', async () => {
    vi.mocked(scheduleRepo.getExamEntryById).mockResolvedValue(existing as never);
    mockOffered();
    mockAssigned();
    vi.mocked(scheduleRepo.findExamConflicts).mockResolvedValue([] as never);
    vi.mocked(scheduleRepo.updateExamEntryAtomically).mockResolvedValue(existing as never);

    await updateExamEntry(ctx, 'e-1', { courseId: 'c-2', semester: 4, subjectId: 's-2' });

    expect(academicRepo.listOfferings).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 1, q: undefined },
      { courseId: 'c-2', subjectId: 's-2', semester: 4 },
    );
    expect(academicRepo.listFacultySubjects).toHaveBeenCalledWith(
      db,
      { page: 1, pageSize: 1, q: undefined },
      { subjectId: 's-2' },
    );
    expect(scheduleRepo.findExamConflicts).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ courseId: 'c-2', semester: 4, subjectId: 's-2', excludeId: 'e-1' }),
    );
  });

  it('throws NOT_FOUND for a missing entry before validating or mutating', async () => {
    vi.mocked(scheduleRepo.getExamEntryById).mockResolvedValue(null as never);

    await expect(updateExamEntry(ctx, 'missing', { venue: 'X' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Exam entry not found',
    });
    expect(academicRepo.listOfferings).not.toHaveBeenCalled();
    expect(scheduleRepo.findExamConflicts).not.toHaveBeenCalled();
    expect(scheduleRepo.updateExamEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('validates the merged times before any lookup or write', async () => {
    vi.mocked(scheduleRepo.getExamEntryById).mockResolvedValue(existing as never);

    await expect(
      updateExamEntry(ctx, 'e-1', { startTime: '12:00', endTime: '11:00' }),
    ).rejects.toMatchObject({
      code: 'INVALID_TIME_RANGE',
      status: 422,
      message: 'Exam entry: end time must be after start time',
    });
    expect(academicRepo.listOfferings).not.toHaveBeenCalled();
    expect(scheduleRepo.findExamConflicts).not.toHaveBeenCalled();
    expect(scheduleRepo.updateExamEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects an invalid merged offering before conflict checking or writing', async () => {
    vi.mocked(scheduleRepo.getExamEntryById).mockResolvedValue(existing as never);
    mockOffered(0);

    await expect(updateExamEntry(ctx, 'e-1', { courseId: 'c-2' })).rejects.toMatchObject({
      code: 'SUBJECT_NOT_OFFERED',
      status: 422,
    });
    expect(scheduleRepo.findExamConflicts).not.toHaveBeenCalled();
    expect(scheduleRepo.updateExamEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects an invalid merged faculty assignment before conflict checking or writing', async () => {
    vi.mocked(scheduleRepo.getExamEntryById).mockResolvedValue(existing as never);
    mockOffered();
    mockAssigned(0);

    await expect(updateExamEntry(ctx, 'e-1', { subjectId: 's-2' })).rejects.toMatchObject({
      code: 'FACULTY_NOT_ASSIGNED',
      status: 422,
    });
    expect(scheduleRepo.findExamConflicts).not.toHaveBeenCalled();
    expect(scheduleRepo.updateExamEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects EXAM_CONFLICT with excludeId and skips the atomic update', async () => {
    vi.mocked(scheduleRepo.getExamEntryById).mockResolvedValue(existing as never);
    mockOffered();
    mockAssigned();
    const conflicts = [{ id: 'e-9' }];
    vi.mocked(scheduleRepo.findExamConflicts).mockResolvedValue(conflicts as never);

    await expect(updateExamEntry(ctx, 'e-1', { venue: 'Hall B' })).rejects.toMatchObject({
      code: 'EXAM_CONFLICT',
      status: 422,
      message: 'This cohort already has an overlapping exam scheduled at that date and time',
      details: { conflicts },
    });
    expect(scheduleRepo.findExamConflicts).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ excludeId: 'e-1' }),
    );
    expect(scheduleRepo.updateExamEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('throws NOT_FOUND when the conditional update matches no row and skips the audit', async () => {
    vi.mocked(scheduleRepo.getExamEntryById).mockResolvedValue(existing as never);
    mockOffered();
    mockAssigned();
    vi.mocked(scheduleRepo.findExamConflicts).mockResolvedValue([] as never);
    vi.mocked(scheduleRepo.updateExamEntryAtomically).mockResolvedValue(null as never);

    await expect(updateExamEntry(ctx, 'e-1', { venue: 'Hall B' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Exam entry not found',
    });
    expect(scheduleRepo.updateExamEntryAtomically).toHaveBeenCalledTimes(1);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('publishExamEntry', () => {
  const stored = {
    id: 'e-1',
    courseId: 'c-1',
    semester: 3,
    subjectId: 's-1',
    examDate: '2026-12-01',
    startTime: '09:00',
    endTime: '11:00',
    venue: 'Hall A',
    academicTerm: '2026-S1',
    publicationState: 'draft',
  };

  it('throws NOT_FOUND for a missing entry before any validation, write or audit', async () => {
    vi.mocked(scheduleRepo.getExamEntryById).mockResolvedValue(null as never);

    await expect(publishExamEntry(ctx, 'missing', 'published')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Exam entry not found',
    });
    expect(academicRepo.listOfferings).not.toHaveBeenCalled();
    expect(scheduleRepo.findExamConflicts).not.toHaveBeenCalled();
    expect(scheduleRepo.publishExamEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('published + conflict: validates first, writes nothing and leaves no audit', async () => {
    vi.mocked(scheduleRepo.getExamEntryById).mockResolvedValue(stored as never);
    mockOffered();
    mockAssigned();
    const conflicts = [{ id: 'e-9' }];
    vi.mocked(scheduleRepo.findExamConflicts).mockResolvedValue(conflicts as never);

    await expect(publishExamEntry(ctx, 'e-1', 'published')).rejects.toMatchObject({
      code: 'EXAM_CONFLICT',
      status: 422,
      message: 'Cannot publish: the cohort has an overlapping published exam',
      details: { conflicts },
    });
    expect(scheduleRepo.findExamConflicts).toHaveBeenCalledWith(db, {
      courseId: 'c-1',
      semester: 3,
      subjectId: 's-1',
      examDate: '2026-12-01',
      startTime: '09:00',
      endTime: '11:00',
      academicTerm: '2026-S1',
      excludeId: 'e-1',
    });
    expectSequence(
      vi.mocked(scheduleRepo.getExamEntryById),
      vi.mocked(academicRepo.listOfferings),
      vi.mocked(academicRepo.listFacultySubjects),
      vi.mocked(scheduleRepo.findExamConflicts),
    );
    expect(scheduleRepo.publishExamEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('published with invalid offering never reaches the atomic write', async () => {
    vi.mocked(scheduleRepo.getExamEntryById).mockResolvedValue(stored as never);
    mockOffered(0);

    await expect(publishExamEntry(ctx, 'e-1', 'published')).rejects.toMatchObject({
      code: 'SUBJECT_NOT_OFFERED',
      status: 422,
    });
    expect(scheduleRepo.findExamConflicts).not.toHaveBeenCalled();
    expect(scheduleRepo.publishExamEntryAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('published without conflicts audits exam_entry.published with state metadata', async () => {
    vi.mocked(scheduleRepo.getExamEntryById).mockResolvedValue(stored as never);
    mockOffered();
    mockAssigned();
    vi.mocked(scheduleRepo.findExamConflicts).mockResolvedValue([] as never);
    const updated = { ...stored, publicationState: 'published' };
    vi.mocked(scheduleRepo.publishExamEntryAtomically).mockResolvedValue(updated as never);

    const out = await publishExamEntry(ctx, 'e-1', 'published');

    expect(out).toEqual(updated);
    expect(scheduleRepo.publishExamEntryAtomically).toHaveBeenCalledWith(db, 'e-1', 'published');
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'exam_entry.published',
      resourceType: 'exam_entry',
      resourceId: 'e-1',
      requestId: 'req-1',
      metadata: { state: 'published' },
    });
    expectSequence(
      vi.mocked(scheduleRepo.getExamEntryById),
      vi.mocked(scheduleRepo.findExamConflicts),
      vi.mocked(scheduleRepo.publishExamEntryAtomically),
      vi.mocked(writeAudit),
    );
  });

  it('a conditional publication miss revalidates and writes no audit', async () => {
    vi.mocked(scheduleRepo.getExamEntryById).mockResolvedValue(stored as never);
    mockOffered();
    mockAssigned();
    vi.mocked(scheduleRepo.findExamConflicts).mockResolvedValueOnce([] as never);
    vi.mocked(scheduleRepo.publishExamEntryAtomically).mockResolvedValue(null as never);
    const conflicts = [{ id: 'e-9' }];
    vi.mocked(scheduleRepo.findExamConflicts).mockResolvedValueOnce(conflicts as never);

    await expect(publishExamEntry(ctx, 'e-1', 'published')).rejects.toMatchObject({
      code: 'EXAM_CONFLICT',
      details: { conflicts },
    });
    expect(scheduleRepo.publishExamEntryAtomically).toHaveBeenCalledTimes(1);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it.each(['draft', 'archived'] as const)(
    '%s state: skips conflict validation and audits with state metadata',
    async (state) => {
      vi.mocked(scheduleRepo.getExamEntryById).mockResolvedValue(stored as never);
      vi.mocked(scheduleRepo.publishExamEntryAtomically).mockResolvedValue(stored as never);

      const out = await publishExamEntry(ctx, 'e-1', state);

      expect(out).toEqual(stored);
      expect(scheduleRepo.publishExamEntryAtomically).toHaveBeenCalledWith(db, 'e-1', state);
      expect(academicRepo.listOfferings).not.toHaveBeenCalled();
      expect(scheduleRepo.findExamConflicts).not.toHaveBeenCalled();
      expect(writeAudit).toHaveBeenCalledWith(db, {
        actorUserId: 'user-1',
        action: 'exam_entry.published',
        resourceType: 'exam_entry',
        resourceId: 'e-1',
        requestId: 'req-1',
        metadata: { state },
      });
      expectSequence(
        vi.mocked(scheduleRepo.getExamEntryById),
        vi.mocked(scheduleRepo.publishExamEntryAtomically),
        vi.mocked(writeAudit),
      );
    },
  );
});

describe('deleteExamEntry', () => {
  it('throws NOT_FOUND when the conditional delete misses a missing entry', async () => {
    vi.mocked(scheduleRepo.deleteExamEntryAtomically).mockResolvedValue(false as never);
    vi.mocked(scheduleRepo.getExamEntryById).mockResolvedValue(null as never);

    await expect(deleteExamEntry(ctx, 'missing')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Exam entry not found',
    });
    expect(scheduleRepo.deleteExamEntryAtomically).toHaveBeenCalledWith(db, 'missing');
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('refuses a published entry with EXAM_PUBLISHED after the conditional delete misses', async () => {
    vi.mocked(scheduleRepo.deleteExamEntryAtomically).mockResolvedValue(false as never);
    vi.mocked(scheduleRepo.getExamEntryById).mockResolvedValue({
      id: 'e-1',
      publicationState: 'published',
    } as never);

    await expect(deleteExamEntry(ctx, 'e-1')).rejects.toMatchObject({
      code: 'EXAM_PUBLISHED',
      status: 422,
      message: 'Unpublish the exam entry before deleting it',
    });
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('deletes a draft entry and audits exam_entry.deleted in order', async () => {
    vi.mocked(scheduleRepo.deleteExamEntryAtomically).mockResolvedValue(true as never);

    await deleteExamEntry(ctx, 'e-1');

    expect(scheduleRepo.deleteExamEntryAtomically).toHaveBeenCalledWith(db, 'e-1');
    expect(scheduleRepo.getExamEntryById).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'exam_entry.deleted',
      resourceType: 'exam_entry',
      resourceId: 'e-1',
      requestId: 'req-1',
    });
    expectSequence(
      vi.mocked(scheduleRepo.deleteExamEntryAtomically),
      vi.mocked(writeAudit),
    );
  });
});
