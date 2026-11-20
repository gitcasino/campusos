// Batch 4A — service-layer tests for services/academic.ts.
// Repositories, lib/audit, and the people lookup are mocked; lib/errors,
// lib/pagination, and the service logic under test stay real.
// Quirks asserted as current behavior: semester defaults via `?? 1`,
// and repo getters return null at runtime while their inferred types omit it
// (`row ?? null` on a possibly-empty array is dead code to TS) — null mocks
// therefore use `as never`.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../db/client';
import { writeAudit } from '../lib/audit';
import type { ListQuery } from '../lib/pagination';
import * as academicRepo from '../repositories/academic';
import * as peopleRepo from '../repositories/people';
import type { AuthCtx } from '../lib/auth-context';
import {
  createCourse,
  createFacultySubject,
  createOffering,
  createSubject,
  deleteFacultySubject,
  deleteOffering,
  listCourses,
  listFacultySubjects,
  listOfferings,
  listSubjects,
  updateCourse,
  updateSubject,
} from './academic';

vi.mock('../repositories/academic');
vi.mock('../repositories/people');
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

beforeEach(() => {
  vi.resetAllMocks();
});

describe('createCourse', () => {
  const input = { code: 'CS', name: 'Computer Science', durationSemesters: 8 };

  it('inserts the program, audits course.created, and returns the row', async () => {
    const created = { id: 'c-1', code: 'CS', name: 'Computer Science', durationSemesters: 8, isActive: true };
    vi.mocked(academicRepo.insertCourse).mockResolvedValue(created as never);

    const out = await createCourse(ctx, input);

    expect(out).toEqual(created);
    expect(academicRepo.insertCourse).toHaveBeenCalledTimes(1);
    expect(academicRepo.insertCourse).toHaveBeenCalledWith(db, input);
    expect(writeAudit).toHaveBeenCalledTimes(1);
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'course.created',
      resourceType: 'course',
      resourceId: 'c-1',
      requestId: 'req-1',
      metadata: { code: 'CS' },
    });
    expectSequence(vi.mocked(academicRepo.insertCourse), vi.mocked(writeAudit));
  });

  it('rejects durationSemesters < 1 before touching the database', async () => {
    await expect(createCourse(ctx, { ...input, durationSemesters: 0 })).rejects.toMatchObject({
      code: 'INVALID_DURATION',
      status: 422,
      message: 'Program duration must be at least 1 semester',
    });
    expect(academicRepo.insertCourse).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('propagates insert failures without writing an audit entry', async () => {
    const err = new Error('db down');
    vi.mocked(academicRepo.insertCourse).mockRejectedValue(err);

    await expect(createCourse(ctx, input)).rejects.toBe(err);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('updateCourse', () => {
  it('updates the program and audits course.updated', async () => {
    const patched = { id: 'c-1', code: 'CS', name: 'CS refreshed', durationSemesters: 8, isActive: true };
    vi.mocked(academicRepo.updateCourse).mockResolvedValue(patched as never);
    const patch = { name: 'CS refreshed' };

    const out = await updateCourse(ctx, 'c-1', patch);

    expect(out).toBe(patched);
    expect(academicRepo.updateCourse).toHaveBeenCalledWith(db, 'c-1', patch);
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'course.updated',
      resourceType: 'course',
      resourceId: 'c-1',
      requestId: 'req-1',
    });
    expectSequence(vi.mocked(academicRepo.updateCourse), vi.mocked(writeAudit));
  });

  it('throws NOT_FOUND when the program does not exist and skips the audit', async () => {
    vi.mocked(academicRepo.updateCourse).mockResolvedValue(null as never);

    await expect(updateCourse(ctx, 'missing', { name: 'x' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Program not found',
    });
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('propagates repository failures without auditing', async () => {
    const err = new Error('db down');
    vi.mocked(academicRepo.updateCourse).mockRejectedValue(err);

    await expect(updateCourse(ctx, 'c-1', { name: 'x' })).rejects.toBe(err);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('listCourses', () => {
  it('delegates to the repository and returns the page envelope', async () => {
    const rows = [{ id: 'c-1' }, { id: 'c-2' }];
    vi.mocked(academicRepo.listCourses).mockResolvedValue({ rows: rows as never, total: 42 });
    const filter = { isActive: true };

    const out = await listCourses(ctx, query, filter);

    expect(out).toEqual({ data: rows, total: 42, page: 2, pageSize: 10 });
    expect(academicRepo.listCourses).toHaveBeenCalledTimes(1);
    expect(academicRepo.listCourses).toHaveBeenCalledWith(db, query, filter);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('createSubject', () => {
  it('inserts the subject, audits subject.created, and returns the row', async () => {
    const created = { id: 's-1', code: 'CS101', name: 'Intro', isActive: true };
    vi.mocked(academicRepo.insertSubject).mockResolvedValue(created as never);
    const input = { code: 'CS101', name: 'Intro' };

    const out = await createSubject(ctx, input);

    expect(out).toEqual(created);
    expect(academicRepo.insertSubject).toHaveBeenCalledWith(db, input);
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'subject.created',
      resourceType: 'subject',
      resourceId: 's-1',
      requestId: 'req-1',
      metadata: { code: 'CS101' },
    });
    expectSequence(vi.mocked(academicRepo.insertSubject), vi.mocked(writeAudit));
  });
});

describe('updateSubject', () => {
  it('updates the subject and audits subject.updated', async () => {
    const patched = { id: 's-1', code: 'CS101', name: 'Renamed', isActive: true };
    vi.mocked(academicRepo.updateSubject).mockResolvedValue(patched as never);
    const patch = { name: 'Renamed' };

    const out = await updateSubject(ctx, 's-1', patch);

    expect(out).toBe(patched);
    expect(academicRepo.updateSubject).toHaveBeenCalledWith(db, 's-1', patch);
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'subject.updated',
      resourceType: 'subject',
      resourceId: 's-1',
      requestId: 'req-1',
    });
    expectSequence(vi.mocked(academicRepo.updateSubject), vi.mocked(writeAudit));
  });

  it('throws NOT_FOUND when the subject does not exist and skips the audit', async () => {
    vi.mocked(academicRepo.updateSubject).mockResolvedValue(null as never);

    await expect(updateSubject(ctx, 'missing', { name: 'x' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Subject not found',
    });
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('listSubjects', () => {
  it('delegates to the repository and returns the page envelope', async () => {
    const rows = [{ id: 's-1' }];
    vi.mocked(academicRepo.listSubjects).mockResolvedValue({ rows: rows as never, total: 7 });
    const filter = { isActive: false };

    const out = await listSubjects(ctx, query, filter);

    expect(out).toEqual({ data: rows, total: 7, page: 2, pageSize: 10 });
    expect(academicRepo.listSubjects).toHaveBeenCalledWith(db, query, filter);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('createOffering', () => {
  const input = { courseId: 'c-1', subjectId: 's-1', semester: 3, isRequired: true, credits: 4 };
  const course = { id: 'c-1', code: 'CS', durationSemesters: 8 };
  const subject = { id: 's-1', code: 'CS101' };

  function mockLookups() {
    vi.mocked(academicRepo.getCourseById).mockResolvedValue(course as never);
    vi.mocked(academicRepo.getSubjectById).mockResolvedValue(subject as never);
  }

  it('validates both rows, inserts the offering, and audits with codes/semester', async () => {
    mockLookups();
    const created = { id: 'o-1', courseId: 'c-1', subjectId: 's-1', semester: 3, isRequired: true, credits: 4 };
    vi.mocked(academicRepo.insertOffering).mockResolvedValue(created as never);

    const out = await createOffering(ctx, input);

    expect(out).toEqual(created);
    expect(academicRepo.insertOffering).toHaveBeenCalledWith(db, {
      courseId: 'c-1',
      subjectId: 's-1',
      semester: 3,
      isRequired: true,
      credits: 4,
    });
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'offering.created',
      resourceType: 'subject_offering',
      resourceId: 'o-1',
      requestId: 'req-1',
      metadata: { course: 'CS', subject: 'CS101', semester: 3 },
    });
    expect(academicRepo.getCourseById).toHaveBeenCalledWith(db, 'c-1');
    expect(academicRepo.getSubjectById).toHaveBeenCalledWith(db, 's-1');
    expectSequence(
      vi.mocked(academicRepo.getCourseById),
      vi.mocked(academicRepo.getSubjectById),
      vi.mocked(academicRepo.insertOffering),
      vi.mocked(writeAudit),
    );
  });

  it('throws NOT_FOUND for a missing program (both lookups still run via Promise.all)', async () => {
    vi.mocked(academicRepo.getCourseById).mockResolvedValue(null as never);
    vi.mocked(academicRepo.getSubjectById).mockResolvedValue(subject as never);

    await expect(createOffering(ctx, input)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Program not found',
    });
    expect(academicRepo.getCourseById).toHaveBeenCalledWith(db, 'c-1');
    expect(academicRepo.getSubjectById).toHaveBeenCalledWith(db, 's-1');
    expect(academicRepo.getSubjectById).toHaveBeenCalledTimes(1);
    expect(academicRepo.insertOffering).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('throws NOT_FOUND for a missing subject', async () => {
    vi.mocked(academicRepo.getCourseById).mockResolvedValue(course as never);
    vi.mocked(academicRepo.getSubjectById).mockResolvedValue(null as never);

    await expect(createOffering(ctx, input)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Subject not found',
    });
    expect(academicRepo.insertOffering).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects semester below 1 with SEMESTER_OUT_OF_RANGE', async () => {
    mockLookups();

    await expect(createOffering(ctx, { ...input, semester: 0 })).rejects.toMatchObject({
      code: 'SEMESTER_OUT_OF_RANGE',
      status: 422,
      message: 'Semester must be between 1 and 8 for CS',
    });
    expect(academicRepo.insertOffering).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects semester above the program duration with SEMESTER_OUT_OF_RANGE', async () => {
    mockLookups();

    await expect(createOffering(ctx, { ...input, semester: 9 })).rejects.toMatchObject({
      code: 'SEMESTER_OUT_OF_RANGE',
      status: 422,
    });
    expect(academicRepo.insertOffering).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('defaults a missing semester to 1 before inserting', async () => {
    mockLookups();
    vi.mocked(academicRepo.insertOffering).mockResolvedValue({ id: 'o-1' } as never);

    await createOffering(ctx, { ...input, semester: undefined as unknown as number });

    expect(academicRepo.insertOffering).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ semester: 1 }),
    );
  });

  it('maps a unique (course, subject, semester) violation to CONFLICT without auditing', async () => {
    mockLookups();
    const pgErr = Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });
    vi.mocked(academicRepo.insertOffering).mockRejectedValue(pgErr);

    await expect(createOffering(ctx, input)).rejects.toMatchObject({
      code: 'CONFLICT',
      status: 409,
      message: 'This subject is already offered in that program/semester',
    });
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rethrows non-unique database errors unchanged', async () => {
    mockLookups();
    const pgErr = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    vi.mocked(academicRepo.insertOffering).mockRejectedValue(pgErr);

    await expect(createOffering(ctx, input)).rejects.toBe(pgErr);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('deleteOffering', () => {
  const offering = {
    id: 'o-1',
    courseId: 'c-1',
    subjectId: 's-1',
    semester: 3,
  };
  const zeroDependencies = {
    notes: 0,
    assignments: 0,
    submissions: 0,
    timetableEntries: 0,
    examEntries: 0,
    results: 0,
  };

  it('checks dependencies, deletes atomically, then audits offering.deleted in order', async () => {
    vi.mocked(academicRepo.getOfferingById).mockResolvedValue(offering as never);
    vi.mocked(academicRepo.countOfferingDependencies).mockResolvedValue(zeroDependencies);
    vi.mocked(academicRepo.deleteOfferingAtomically).mockResolvedValue(true);

    await deleteOffering(ctx, 'o-1');

    expect(academicRepo.getOfferingById).toHaveBeenCalledWith(db, 'o-1');
    expect(academicRepo.countOfferingDependencies).toHaveBeenCalledWith(db, offering);
    expect(academicRepo.deleteOfferingAtomically).toHaveBeenCalledWith(db, 'o-1');
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'offering.deleted',
      resourceType: 'subject_offering',
      resourceId: 'o-1',
      requestId: 'req-1',
    });
    expectSequence(
      vi.mocked(academicRepo.getOfferingById),
      vi.mocked(academicRepo.countOfferingDependencies),
      vi.mocked(academicRepo.deleteOfferingAtomically),
      vi.mocked(writeAudit),
    );
  });

  it('throws NOT_FOUND for a missing offering without deleting or auditing', async () => {
    vi.mocked(academicRepo.getOfferingById).mockResolvedValue(null as never);

    await expect(deleteOffering(ctx, 'missing')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Offering not found',
    });
    expect(academicRepo.countOfferingDependencies).not.toHaveBeenCalled();
    expect(academicRepo.deleteOfferingAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it.each([
    'notes',
    'assignments',
    'submissions',
    'timetableEntries',
    'examEntries',
    'results',
  ] as const)('refuses deletion when %s still exist and emits no audit event', async (key) => {
    const dependencies = { ...zeroDependencies, [key]: 1 };
    vi.mocked(academicRepo.getOfferingById).mockResolvedValue(offering as never);
    vi.mocked(academicRepo.countOfferingDependencies).mockResolvedValue(dependencies);

    await expect(deleteOffering(ctx, 'o-1')).rejects.toMatchObject({
      code: 'OFFERING_HAS_DEPENDENCIES',
      status: 422,
      message: 'Offering has dependent academic records and cannot be deleted',
      details: { dependencies },
    });

    expect(academicRepo.deleteOfferingAtomically).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rechecks a conditional delete miss and rejects without auditing', async () => {
    vi.mocked(academicRepo.getOfferingById)
      .mockResolvedValueOnce(offering as never)
      .mockResolvedValueOnce(offering as never);
    vi.mocked(academicRepo.countOfferingDependencies).mockResolvedValue(zeroDependencies);
    vi.mocked(academicRepo.deleteOfferingAtomically).mockResolvedValue(false);

    await expect(deleteOffering(ctx, 'o-1')).rejects.toMatchObject({
      code: 'OFFERING_WRITE_REJECTED',
    });

    expect(academicRepo.countOfferingDependencies).toHaveBeenCalledTimes(2);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('listOfferings', () => {
  it('delegates filter through and returns the page envelope', async () => {
    const rows = [{ id: 'o-1' }];
    vi.mocked(academicRepo.listOfferings).mockResolvedValue({ rows: rows as never, total: 3 });
    const filter = { courseId: 'c-1', semester: 2 };

    const out = await listOfferings(ctx, query, filter);

    expect(out).toEqual({ data: rows, total: 3, page: 2, pageSize: 10 });
    expect(academicRepo.listOfferings).toHaveBeenCalledWith(db, query, filter);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('createFacultySubject', () => {
  const input = { facultyId: 'f-1', subjectId: 's-1' };

  function mockLookups() {
    vi.mocked(peopleRepo.getFacultyById).mockResolvedValue({ id: 'f-1', staffId: 'STAFF-9' } as never);
    vi.mocked(academicRepo.getSubjectById).mockResolvedValue({ id: 's-1', code: 'CS101' } as never);
  }

  it('validates both rows, inserts the assignment, and audits with staffId/code', async () => {
    mockLookups();
    const created = { id: 'fs-1', facultyId: 'f-1', subjectId: 's-1' };
    vi.mocked(academicRepo.insertFacultySubject).mockResolvedValue(created as never);

    const out = await createFacultySubject(ctx, input);

    expect(out).toEqual(created);
    expect(academicRepo.insertFacultySubject).toHaveBeenCalledWith(db, input);
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'faculty_subject.created',
      resourceType: 'faculty_subject',
      resourceId: 'fs-1',
      requestId: 'req-1',
      metadata: { faculty: 'STAFF-9', subject: 'CS101' },
    });
    expect(peopleRepo.getFacultyById).toHaveBeenCalledWith(db, 'f-1');
    expect(academicRepo.getSubjectById).toHaveBeenCalledWith(db, 's-1');
    expectSequence(
      vi.mocked(peopleRepo.getFacultyById),
      vi.mocked(academicRepo.getSubjectById),
      vi.mocked(academicRepo.insertFacultySubject),
      vi.mocked(writeAudit),
    );
  });

  it('throws NOT_FOUND for a missing faculty member', async () => {
    vi.mocked(peopleRepo.getFacultyById).mockResolvedValue(null);
    vi.mocked(academicRepo.getSubjectById).mockResolvedValue({ id: 's-1', code: 'CS101' } as never);

    await expect(createFacultySubject(ctx, input)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Faculty not found',
    });
    expect(peopleRepo.getFacultyById).toHaveBeenCalledWith(db, 'f-1');
    expect(academicRepo.getSubjectById).toHaveBeenCalledWith(db, 's-1');
    expect(academicRepo.getSubjectById).toHaveBeenCalledTimes(1);
    expect(academicRepo.insertFacultySubject).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('throws NOT_FOUND for a missing subject', async () => {
    vi.mocked(peopleRepo.getFacultyById).mockResolvedValue({ id: 'f-1', staffId: 'STAFF-9' } as never);
    vi.mocked(academicRepo.getSubjectById).mockResolvedValue(null as never);

    await expect(createFacultySubject(ctx, input)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Subject not found',
    });
    expect(academicRepo.insertFacultySubject).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('maps a duplicate assignment (23505) to CONFLICT without auditing', async () => {
    mockLookups();
    const pgErr = Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });
    vi.mocked(academicRepo.insertFacultySubject).mockRejectedValue(pgErr);

    await expect(createFacultySubject(ctx, input)).rejects.toMatchObject({
      code: 'CONFLICT',
      status: 409,
      message: 'Faculty member is already assigned to this subject',
    });
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rethrows non-unique database errors unchanged', async () => {
    mockLookups();
    const pgErr = Object.assign(new Error('foreign key violation'), { code: '23503' });
    vi.mocked(academicRepo.insertFacultySubject).mockRejectedValue(pgErr);

    await expect(createFacultySubject(ctx, input)).rejects.toBe(pgErr);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('deleteFacultySubject', () => {
  const assignment = { id: 'fs-1', facultyId: 'f-1', subjectId: 's-1' };

  it('checks dependencies, deletes atomically, then audits', async () => {
    vi.mocked(academicRepo.getFacultySubjectById).mockResolvedValue(assignment as never);
    vi.mocked(academicRepo.countFacultySubjectTimetableEntries).mockResolvedValue(0);
    vi.mocked(academicRepo.deleteFacultySubject).mockResolvedValue(true);

    await deleteFacultySubject(ctx, 'fs-1');

    expect(academicRepo.countFacultySubjectTimetableEntries).toHaveBeenCalledWith(db, 'fs-1');
    expect(academicRepo.deleteFacultySubject).toHaveBeenCalledWith(db, 'fs-1');
    expect(writeAudit).toHaveBeenCalledTimes(1);
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'faculty_subject.deleted',
      resourceType: 'faculty_subject',
      resourceId: 'fs-1',
      requestId: 'req-1',
    });
    expectSequence(
      vi.mocked(academicRepo.getFacultySubjectById),
      vi.mocked(academicRepo.countFacultySubjectTimetableEntries),
      vi.mocked(academicRepo.deleteFacultySubject),
      vi.mocked(writeAudit)
    );
  });

  it('rejects deletion when timetable entries depend on the assignment', async () => {
    vi.mocked(academicRepo.getFacultySubjectById).mockResolvedValue(assignment as never);
    vi.mocked(academicRepo.countFacultySubjectTimetableEntries).mockResolvedValue(2);

    await expect(deleteFacultySubject(ctx, 'fs-1')).rejects.toMatchObject({
      code: 'FACULTY_SUBJECT_HAS_TIMETABLE_ENTRIES',
      status: 422,
      details: { timetableEntries: 2 },
    });
    expect(academicRepo.deleteFacultySubject).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('does not audit a missing assignment', async () => {
    vi.mocked(academicRepo.getFacultySubjectById).mockResolvedValue(null as never);

    await expect(deleteFacultySubject(ctx, 'fs-1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
    expect(academicRepo.deleteFacultySubject).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('revalidates a conditional delete miss without auditing success', async () => {
    vi.mocked(academicRepo.getFacultySubjectById)
      .mockResolvedValueOnce(assignment as never)
      .mockResolvedValueOnce(assignment as never);
    vi.mocked(academicRepo.countFacultySubjectTimetableEntries).mockResolvedValue(0);
    vi.mocked(academicRepo.deleteFacultySubject).mockResolvedValue(false);

    await expect(deleteFacultySubject(ctx, 'fs-1')).rejects.toMatchObject({
      code: 'FACULTY_SUBJECT_DELETE_REJECTED',
      status: 422,
    });
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('listFacultySubjects', () => {
  it('delegates filter through and returns the page envelope', async () => {
    const rows = [{ id: 'fs-1' }];
    vi.mocked(academicRepo.listFacultySubjects).mockResolvedValue({ rows: rows as never, total: 5 });
    const filter = { facultyId: 'f-1' };

    const out = await listFacultySubjects(ctx, query, filter);

    expect(out).toEqual({ data: rows, total: 5, page: 2, pageSize: 10 });
    expect(academicRepo.listFacultySubjects).toHaveBeenCalledWith(db, query, filter);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});
