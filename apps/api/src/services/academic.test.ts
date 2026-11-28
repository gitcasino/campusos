// Batch 4A — service-layer tests for services/academic.ts.
// Repositories, lib/audit, and the people lookup are mocked; lib/errors,
// lib/pagination, and the service logic under test stay real.
// Quirks asserted as current behavior: semester defaults via `?? 1`,
// and repo getters return null at runtime while their inferred types omit it
// (`row ?? null` on a possibly-empty array is dead code to TS) — null mocks
// therefore use `as never`.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../db/client';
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

const db = {} as Database;
const ctx: AuthCtx = { db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };
const query: ListQuery = { page: 2, pageSize: 10 };
const NEW_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

type MockWithCalls = { mock: { calls: unknown[][] } };

const auditedWrites: unknown[] = [
  academicRepo.insertCourse,
  academicRepo.updateCourse,
  academicRepo.insertSubject,
  academicRepo.updateSubject,
  academicRepo.insertOffering,
  academicRepo.deleteOfferingAtomically,
  academicRepo.insertFacultySubject,
  academicRepo.deleteFacultySubject,
];

function lastAuditArg(write: unknown, index = 0) {
  const call = (write as MockWithCalls).mock.calls[index];
  return call?.[call.length - 1];
}

function expectAudit(write: unknown, expected: Record<string, unknown>, index = 0) {
  expect(lastAuditArg(write, index)).toEqual(expect.objectContaining({
    actorUserId: 'user-1',
    requestId: 'req-1',
    role: 'admin',
    outcome: 'success',
    ...expected,
  }));
}

function expectNoAudit() {
  for (const write of auditedWrites) {
    for (const call of (write as MockWithCalls).mock.calls) {
      expect(call[call.length - 1]).toBeUndefined();
    }
  }
}

/** Assert mocks were invoked in the given order (strictly increasing). */
function expectSequence(...mocks: Array<{ mock: { invocationCallOrder: number[] } }>) {
  const orders = mocks.map((m) => m.mock.invocationCallOrder[0]);
  for (let i = 1; i < orders.length; i++) {
    expect(orders[i]).toBeGreaterThan(orders[i - 1]);
  }
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(NEW_ID);
});

describe('createCourse', () => {
  const input = { code: 'CS', name: 'Computer Science', durationSemesters: 8 };

  it('inserts the program with a generated id and audits course.created in the write call', async () => {
    const created = { id: NEW_ID, code: 'CS', name: 'Computer Science', durationSemesters: 8, isActive: true };
    vi.mocked(academicRepo.insertCourse).mockResolvedValue(created as never);

    const out = await createCourse(ctx, input);

    expect(out).toEqual(created);
    expect(academicRepo.insertCourse).toHaveBeenCalledTimes(1);
    expect(academicRepo.insertCourse).toHaveBeenCalledWith(db, { id: NEW_ID, ...input }, expect.objectContaining({
      action: 'course.created',
      resourceType: 'course',
      resourceId: NEW_ID,
      metadata: { code: 'CS' },
    }));
    expectAudit(academicRepo.insertCourse, {
      action: 'course.created',
      resourceType: 'course',
      resourceId: NEW_ID,
      metadata: { code: 'CS' },
    });
  });

  it('rejects durationSemesters < 1 before touching the database', async () => {
    await expect(createCourse(ctx, { ...input, durationSemesters: 0 })).rejects.toMatchObject({
      code: 'INVALID_DURATION',
      status: 422,
      message: 'Program duration must be at least 1 semester',
    });
    expect(academicRepo.insertCourse).not.toHaveBeenCalled();
    expectNoAudit();
  });

  it('propagates insert failures without writing an audit entry', async () => {
    const err = new Error('db down');
    vi.mocked(academicRepo.insertCourse).mockRejectedValue(err);

    await expect(createCourse(ctx, input)).rejects.toBe(err);
    expectAudit(academicRepo.insertCourse, {
      action: 'course.created',
      resourceType: 'course',
      resourceId: NEW_ID,
      metadata: { code: 'CS' },
    });
  });
});

describe('updateCourse', () => {
  it('updates the program and audits course.updated', async () => {
    const patched = { id: 'c-1', code: 'CS', name: 'CS refreshed', durationSemesters: 8, isActive: true };
    vi.mocked(academicRepo.updateCourse).mockResolvedValue(patched as never);
    const patch = { name: 'CS refreshed' };

    const out = await updateCourse(ctx, 'c-1', patch);

    expect(out).toBe(patched);
    expect(academicRepo.updateCourse).toHaveBeenCalledWith(db, 'c-1', patch, expect.objectContaining({
      action: 'course.updated',
      resourceType: 'course',
      resourceId: 'c-1',
    }));
    expectAudit(academicRepo.updateCourse, {
      action: 'course.updated',
      resourceType: 'course',
      resourceId: 'c-1',
    });
  });

  it('throws NOT_FOUND when the program does not exist with a guarded audit descriptor', async () => {
    vi.mocked(academicRepo.updateCourse).mockResolvedValue(null as never);

    await expect(updateCourse(ctx, 'missing', { name: 'x' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Program not found',
    });
    expectAudit(academicRepo.updateCourse, {
      action: 'course.updated',
      resourceType: 'course',
      resourceId: 'missing',
    });
  });

  it('propagates repository failures without auditing', async () => {
    const err = new Error('db down');
    vi.mocked(academicRepo.updateCourse).mockRejectedValue(err);

    await expect(updateCourse(ctx, 'c-1', { name: 'x' })).rejects.toBe(err);
    expectAudit(academicRepo.updateCourse, {
      action: 'course.updated',
      resourceType: 'course',
      resourceId: 'c-1',
    });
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
    expectNoAudit();
  });
});

describe('createSubject', () => {
  it('inserts the subject with a generated id and audits subject.created in the write call', async () => {
    const created = { id: NEW_ID, code: 'CS101', name: 'Intro', isActive: true };
    vi.mocked(academicRepo.insertSubject).mockResolvedValue(created as never);
    const input = { code: 'CS101', name: 'Intro' };

    const out = await createSubject(ctx, input);

    expect(out).toEqual(created);
    expect(academicRepo.insertSubject).toHaveBeenCalledWith(db, { id: NEW_ID, ...input }, expect.objectContaining({
      action: 'subject.created',
      resourceType: 'subject',
      resourceId: NEW_ID,
      metadata: { code: 'CS101' },
    }));
    expectAudit(academicRepo.insertSubject, {
      action: 'subject.created',
      resourceType: 'subject',
      resourceId: NEW_ID,
      metadata: { code: 'CS101' },
    });
  });
});

describe('updateSubject', () => {
  it('updates the subject and audits subject.updated', async () => {
    const patched = { id: 's-1', code: 'CS101', name: 'Renamed', isActive: true };
    vi.mocked(academicRepo.updateSubject).mockResolvedValue(patched as never);
    const patch = { name: 'Renamed' };

    const out = await updateSubject(ctx, 's-1', patch);

    expect(out).toBe(patched);
    expect(academicRepo.updateSubject).toHaveBeenCalledWith(db, 's-1', patch, expect.objectContaining({
      action: 'subject.updated',
      resourceType: 'subject',
      resourceId: 's-1',
    }));
    expectAudit(academicRepo.updateSubject, {
      action: 'subject.updated',
      resourceType: 'subject',
      resourceId: 's-1',
    });
  });

  it('throws NOT_FOUND when the subject does not exist with a guarded audit descriptor', async () => {
    vi.mocked(academicRepo.updateSubject).mockResolvedValue(null as never);

    await expect(updateSubject(ctx, 'missing', { name: 'x' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Subject not found',
    });
    expectAudit(academicRepo.updateSubject, {
      action: 'subject.updated',
      resourceType: 'subject',
      resourceId: 'missing',
    });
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
    expectNoAudit();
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

  it('validates both rows, inserts the offering with a generated id, and audits with codes/semester', async () => {
    mockLookups();
    const created = { id: NEW_ID, courseId: 'c-1', subjectId: 's-1', semester: 3, isRequired: true, credits: 4 };
    vi.mocked(academicRepo.insertOffering).mockResolvedValue(created as never);

    const out = await createOffering(ctx, input);

    expect(out).toEqual(created);
    expect(academicRepo.insertOffering).toHaveBeenCalledWith(db, {
      id: NEW_ID,
      courseId: 'c-1',
      subjectId: 's-1',
      semester: 3,
      isRequired: true,
      credits: 4,
    }, expect.objectContaining({
      action: 'offering.created',
      resourceType: 'subject_offering',
      resourceId: NEW_ID,
      metadata: { course: 'CS', subject: 'CS101', semester: 3 },
    }));
    expectAudit(academicRepo.insertOffering, {
      action: 'offering.created',
      resourceType: 'subject_offering',
      resourceId: NEW_ID,
      metadata: { course: 'CS', subject: 'CS101', semester: 3 },
    });
    expect(academicRepo.getCourseById).toHaveBeenCalledWith(db, 'c-1');
    expect(academicRepo.getSubjectById).toHaveBeenCalledWith(db, 's-1');
    expectSequence(
      vi.mocked(academicRepo.getCourseById),
      vi.mocked(academicRepo.getSubjectById),
      vi.mocked(academicRepo.insertOffering),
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
    expectNoAudit();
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
    expectNoAudit();
  });

  it('rejects semester below 1 with SEMESTER_OUT_OF_RANGE', async () => {
    mockLookups();

    await expect(createOffering(ctx, { ...input, semester: 0 })).rejects.toMatchObject({
      code: 'SEMESTER_OUT_OF_RANGE',
      status: 422,
      message: 'Semester must be between 1 and 8 for CS',
    });
    expect(academicRepo.insertOffering).not.toHaveBeenCalled();
    expectNoAudit();
  });

  it('rejects semester above the program duration with SEMESTER_OUT_OF_RANGE', async () => {
    mockLookups();

    await expect(createOffering(ctx, { ...input, semester: 9 })).rejects.toMatchObject({
      code: 'SEMESTER_OUT_OF_RANGE',
      status: 422,
    });
    expect(academicRepo.insertOffering).not.toHaveBeenCalled();
    expectNoAudit();
  });

  it('defaults a missing semester to 1 before inserting', async () => {
    mockLookups();
    vi.mocked(academicRepo.insertOffering).mockResolvedValue({ id: 'o-1' } as never);

    await createOffering(ctx, { ...input, semester: undefined as unknown as number });

    expect(academicRepo.insertOffering).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ semester: 1 }),
      expect.objectContaining({ action: 'offering.created', resourceId: NEW_ID }),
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
    expectAudit(academicRepo.insertOffering, {
      action: 'offering.created',
      resourceType: 'subject_offering',
      resourceId: NEW_ID,
      metadata: { course: 'CS', subject: 'CS101', semester: 3 },
    });
  });

  it('rethrows non-unique database errors unchanged', async () => {
    mockLookups();
    const pgErr = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    vi.mocked(academicRepo.insertOffering).mockRejectedValue(pgErr);

    await expect(createOffering(ctx, input)).rejects.toBe(pgErr);
    expectAudit(academicRepo.insertOffering, {
      action: 'offering.created',
      resourceType: 'subject_offering',
      resourceId: NEW_ID,
      metadata: { course: 'CS', subject: 'CS101', semester: 3 },
    });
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

  it('checks dependencies, deletes atomically, and passes offering.deleted into the write', async () => {
    vi.mocked(academicRepo.getOfferingById).mockResolvedValue(offering as never);
    vi.mocked(academicRepo.countOfferingDependencies).mockResolvedValue(zeroDependencies);
    vi.mocked(academicRepo.deleteOfferingAtomically).mockResolvedValue(true);

    await deleteOffering(ctx, 'o-1');

    expect(academicRepo.getOfferingById).toHaveBeenCalledWith(db, 'o-1');
    expect(academicRepo.countOfferingDependencies).toHaveBeenCalledWith(db, offering);
    expect(academicRepo.deleteOfferingAtomically).toHaveBeenCalledWith(db, 'o-1', expect.objectContaining({
      action: 'offering.deleted',
      resourceType: 'subject_offering',
      resourceId: 'o-1',
    }));
    expectAudit(academicRepo.deleteOfferingAtomically, {
      action: 'offering.deleted',
      resourceType: 'subject_offering',
      resourceId: 'o-1',
    });
    expectSequence(
      vi.mocked(academicRepo.getOfferingById),
      vi.mocked(academicRepo.countOfferingDependencies),
      vi.mocked(academicRepo.deleteOfferingAtomically),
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
    expectNoAudit();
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
    expectNoAudit();
  });

  it('rechecks a conditional delete miss that leaves the guarded audit unwritten', async () => {
    vi.mocked(academicRepo.getOfferingById)
      .mockResolvedValueOnce(offering as never)
      .mockResolvedValueOnce(offering as never);
    vi.mocked(academicRepo.countOfferingDependencies).mockResolvedValue(zeroDependencies);
    vi.mocked(academicRepo.deleteOfferingAtomically).mockResolvedValue(false);

    await expect(deleteOffering(ctx, 'o-1')).rejects.toMatchObject({
      code: 'OFFERING_WRITE_REJECTED',
    });

    expect(academicRepo.countOfferingDependencies).toHaveBeenCalledTimes(2);
    expectAudit(academicRepo.deleteOfferingAtomically, {
      action: 'offering.deleted',
      resourceType: 'subject_offering',
      resourceId: 'o-1',
    });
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
    expectNoAudit();
  });
});

describe('createFacultySubject', () => {
  const input = { facultyId: 'f-1', subjectId: 's-1' };

  function mockLookups() {
    vi.mocked(peopleRepo.getFacultyById).mockResolvedValue({ id: 'f-1', staffId: 'STAFF-9' } as never);
    vi.mocked(academicRepo.getSubjectById).mockResolvedValue({ id: 's-1', code: 'CS101' } as never);
  }

  it('validates both rows, inserts the assignment with a generated id, and audits with staffId/code', async () => {
    mockLookups();
    const created = { id: NEW_ID, facultyId: 'f-1', subjectId: 's-1' };
    vi.mocked(academicRepo.insertFacultySubject).mockResolvedValue(created as never);

    const out = await createFacultySubject(ctx, input);

    expect(out).toEqual(created);
    expect(academicRepo.insertFacultySubject).toHaveBeenCalledWith(db, { id: NEW_ID, ...input }, expect.objectContaining({
      action: 'faculty_subject.created',
      resourceType: 'faculty_subject',
      resourceId: NEW_ID,
      metadata: { faculty: 'STAFF-9', subject: 'CS101' },
    }));
    expectAudit(academicRepo.insertFacultySubject, {
      action: 'faculty_subject.created',
      resourceType: 'faculty_subject',
      resourceId: NEW_ID,
      metadata: { faculty: 'STAFF-9', subject: 'CS101' },
    });
    expect(peopleRepo.getFacultyById).toHaveBeenCalledWith(db, 'f-1');
    expect(academicRepo.getSubjectById).toHaveBeenCalledWith(db, 's-1');
    expectSequence(
      vi.mocked(peopleRepo.getFacultyById),
      vi.mocked(academicRepo.getSubjectById),
      vi.mocked(academicRepo.insertFacultySubject),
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
    expectNoAudit();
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
    expectNoAudit();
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
    expectAudit(academicRepo.insertFacultySubject, {
      action: 'faculty_subject.created',
      resourceType: 'faculty_subject',
      resourceId: NEW_ID,
      metadata: { faculty: 'STAFF-9', subject: 'CS101' },
    });
  });

  it('rethrows non-unique database errors unchanged', async () => {
    mockLookups();
    const pgErr = Object.assign(new Error('foreign key violation'), { code: '23503' });
    vi.mocked(academicRepo.insertFacultySubject).mockRejectedValue(pgErr);

    await expect(createFacultySubject(ctx, input)).rejects.toBe(pgErr);
    expectAudit(academicRepo.insertFacultySubject, {
      action: 'faculty_subject.created',
      resourceType: 'faculty_subject',
      resourceId: NEW_ID,
      metadata: { faculty: 'STAFF-9', subject: 'CS101' },
    });
  });
});

describe('deleteFacultySubject', () => {
  const assignment = { id: 'fs-1', facultyId: 'f-1', subjectId: 's-1' };

  it('checks dependencies, deletes atomically, and passes faculty_subject.deleted into the write', async () => {
    vi.mocked(academicRepo.getFacultySubjectById).mockResolvedValue(assignment as never);
    vi.mocked(academicRepo.countFacultySubjectTimetableEntries).mockResolvedValue(0);
    vi.mocked(academicRepo.deleteFacultySubject).mockResolvedValue(true);

    await deleteFacultySubject(ctx, 'fs-1');

    expect(academicRepo.countFacultySubjectTimetableEntries).toHaveBeenCalledWith(db, 'fs-1');
    expect(academicRepo.deleteFacultySubject).toHaveBeenCalledWith(db, 'fs-1', expect.objectContaining({
      action: 'faculty_subject.deleted',
      resourceType: 'faculty_subject',
      resourceId: 'fs-1',
    }));
    expectAudit(academicRepo.deleteFacultySubject, {
      action: 'faculty_subject.deleted',
      resourceType: 'faculty_subject',
      resourceId: 'fs-1',
    });
    expectSequence(
      vi.mocked(academicRepo.getFacultySubjectById),
      vi.mocked(academicRepo.countFacultySubjectTimetableEntries),
      vi.mocked(academicRepo.deleteFacultySubject),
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
    expectNoAudit();
  });

  it('does not audit a missing assignment', async () => {
    vi.mocked(academicRepo.getFacultySubjectById).mockResolvedValue(null as never);

    await expect(deleteFacultySubject(ctx, 'fs-1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
    expect(academicRepo.deleteFacultySubject).not.toHaveBeenCalled();
    expectNoAudit();
  });

  it('revalidates a conditional delete miss that leaves the guarded audit unwritten', async () => {
    vi.mocked(academicRepo.getFacultySubjectById)
      .mockResolvedValueOnce(assignment as never)
      .mockResolvedValueOnce(assignment as never);
    vi.mocked(academicRepo.countFacultySubjectTimetableEntries).mockResolvedValue(0);
    vi.mocked(academicRepo.deleteFacultySubject).mockResolvedValue(false);

    await expect(deleteFacultySubject(ctx, 'fs-1')).rejects.toMatchObject({
      code: 'FACULTY_SUBJECT_DELETE_REJECTED',
      status: 422,
    });
    expectAudit(academicRepo.deleteFacultySubject, {
      action: 'faculty_subject.deleted',
      resourceType: 'faculty_subject',
      resourceId: 'fs-1',
    });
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
    expectNoAudit();
  });
});
