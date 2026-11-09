// Batch 4E — service-layer tests for services/people.ts.
// Repositories (people + accounts), lib/audit, and better-auth/crypto.hashPassword
// are mocked; lib/errors and lib/pagination stay real; service logic stays real.
// createFaculty's single direct ctx.db chain (select → from → where → limit) is
// exercised through a minimal deterministic fake — not the whole DB stack.
// Contracts asserted as current behavior:
// - createAccount performs no runtime role validation (typed-only);
// - profile-creation failures roll back the provisioned user: coded errors are
//   rethrown as-is, plain errors map to CONFLICT, a failing rollback propagates
//   the rollback error, and no user.created audit is ever emitted on failure;
// - updateOwnProfile is sequential and nontransactional: a later failure (e.g.
//   faculty dateOfBirth) leaves earlier writes in place, with no audit/refetch;
// - setUserRole audits {from,to} even when the update matches no row;
// - deleteAccount swallows the underlying delete error into a CONFLICT guard;
// - display-name sync updates the auth row and the profile row together;
// - phone display fallback: student row → faculty row → account row → null.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { faculty, type Faculty, type Student, type User } from '@campusos/db';
import { hashPassword } from 'better-auth/crypto';
import type { Database } from '../db/client';
import { writeAudit } from '../lib/audit';
import type { ListQuery } from '../lib/pagination';
import type { ProfileRow } from '../repositories/accounts';
import * as accountsRepo from '../repositories/accounts';
import type { AdminUserRow } from '../repositories/people';
import * as peopleRepo from '../repositories/people';
import {
  archiveStudent,
  createAccount,
  createFaculty,
  createStudent,
  deleteAccount,
  getFaculty,
  getOwnProfile,
  getOwnStudent,
  getStudent,
  listAdminUsers,
  listFaculty,
  searchStudents,
  setAccountDisabled,
  setUserRole,
  updateFaculty,
  updateOwnProfile,
  updateStudent,
  type AccountCreateInput,
  type AuthCtx,
  type FacultyInput,
  type StudentInput,
} from './people';

vi.mock('../repositories/people');
vi.mock('../repositories/accounts');
vi.mock('../lib/audit');
vi.mock('better-auth/crypto', () => ({ hashPassword: vi.fn() }));

const db = {} as Database;
const ctx: AuthCtx = { db, actorUserId: 'user-1', requestId: 'req-1' };
const query: ListQuery = { page: 2, pageSize: 10 };

const createdAt = new Date('2026-01-01T00:00:00.000Z');

const userRow: User = {
  id: 'user-1',
  name: 'Ada Lovelace',
  email: 'ada@x.com',
  emailVerified: true,
  image: null,
  role: 'student',
  bio: null,
  phone: null,
  disabledAt: null,
  createdAt,
  updatedAt: createdAt,
};

const studentRow: Student = {
  id: 'stu-1',
  userId: 'user-1',
  registrationNumber: 'STU-1',
  firstName: 'Ada',
  lastName: 'Lovelace',
  dateOfBirth: new Date('2000-01-01T00:00:00.000Z'),
  email: 'ada@x.com',
  phone: null,
  programId: null,
  currentSemester: 3,
  admissionYear: 2024,
  enrollmentStatus: 'active',
  createdAt,
  updatedAt: createdAt,
};

const facultyRow: Faculty = {
  id: 'fac-1',
  userId: 'user-2',
  staffId: 'STF-1',
  firstName: 'Grace',
  lastName: 'Hopper',
  email: 'grace@x.com',
  phone: null,
  department: null,
  employmentStatus: 'active',
  createdAt,
  updatedAt: createdAt,
};

const studentByIdRow = { student: studentRow, programName: 'B.Tech CSE' };
const facultyByIdRow = facultyRow;
const adminUsers: AdminUserRow[] = [
  {
    id: 'user-9',
    name: 'Victim User',
    email: 'victim@x.com',
    role: 'student',
    emailVerified: false,
    disabledAt: null,
    createdAt,
    hasStudentProfile: true,
    hasFacultyProfile: false,
  },
];

const victimUser: User = {
  ...userRow,
  id: 'user-9',
  name: 'Victim User',
  email: 'victim@x.com',
  role: 'student',
  emailVerified: false,
};

function profileRow(overrides: Partial<ProfileRow> = {}): ProfileRow {
  return {
    id: 'user-1',
    name: 'Ada Lovelace',
    email: 'ada@x.com',
    role: 'student',
    bio: null,
    phone: null,
    image: null,
    createdAt,
    student: {
      id: 'stu-1',
      registrationNumber: 'STU-1',
      firstName: 'Ada',
      lastName: 'Lovelace',
      dateOfBirth: null,
      email: 'ada@x.com',
      phone: null,
      programId: null,
      programName: null,
      currentSemester: 1,
      admissionYear: 2024,
      enrollmentStatus: 'active',
    },
    faculty: null,
    ...overrides,
  };
}

function facultyProfileRow(): ProfileRow {
  return profileRow({
    id: 'user-2',
    name: 'Grace Hopper',
    email: 'grace@x.com',
    role: 'faculty',
    student: null,
    faculty: {
      id: 'fac-1',
      staffId: 'STF-1',
      firstName: 'Grace',
      lastName: 'Hopper',
      email: 'grace@x.com',
      phone: null,
      department: 'CS',
      employmentStatus: 'active',
    },
  });
}

function adminProfileRow(): ProfileRow {
  return profileRow({ id: 'user-9', name: 'Ada Byron', role: 'admin', student: null, faculty: null });
}

/** Minimal fake for createFaculty's direct `ctx.db.select(...)...limit(1)` chain. */
function linkDb(rows: Array<{ id: string }>) {
  const limit = vi.fn().mockResolvedValue(rows);
  const where = vi.fn().mockReturnValue({ limit });
  const from = vi.fn().mockReturnValue({ where });
  const select = vi.fn().mockReturnValue({ from });
  const fake = { select, from, where, limit } as unknown as Database;
  return { db: fake, select, from, where, limit };
}

/** Assert mocks were invoked in the given order (strictly increasing first calls). */
function expectSequence(...mocks: Array<{ mock: { invocationCallOrder: number[] } }>) {
  const orders = mocks.map((m) => m.mock.invocationCallOrder[0]);
  for (let i = 1; i < orders.length; i++) {
    expect(orders[i]).toBeGreaterThan(orders[i - 1]);
  }
}

/** Assert explicit call-order values are strictly increasing (handles nth calls). */
function expectOrdered(...orders: number[]) {
  for (let i = 1; i < orders.length; i++) {
    expect(orders[i]).toBeGreaterThan(orders[i - 1]);
  }
}

function invocationOrder(fn: unknown): number[] {
  return (fn as { mock: { invocationCallOrder: number[] } }).mock.invocationCallOrder;
}

beforeEach(() => {
  vi.resetAllMocks();
});

// Students --------------------------------------------------------------------

describe('createStudent', () => {
  const input: StudentInput = {
    userId: 'user-1',
    registrationNumber: 'STU-1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@x.com',
    currentSemester: 3,
  };

  it('conflicts when the user already has a student profile', async () => {
    vi.mocked(peopleRepo.getStudentByUserId).mockResolvedValue(studentByIdRow);

    await expect(createStudent(ctx, input)).rejects.toMatchObject({
      code: 'CONFLICT',
      status: 409,
      message: 'User already has a student profile',
    });
    expect(peopleRepo.getUserById).not.toHaveBeenCalled();
    expect(peopleRepo.insertStudent).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects NOT_FOUND when the account row is missing', async () => {
    vi.mocked(peopleRepo.getStudentByUserId).mockResolvedValue(null as never);
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(null as never);

    await expect(createStudent(ctx, input)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'User not found',
    });
    expect(peopleRepo.insertStudent).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects INVALID_SEMESTER when currentSemester is below 1', async () => {
    vi.mocked(peopleRepo.getStudentByUserId).mockResolvedValue(null as never);
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(userRow);

    await expect(createStudent(ctx, { ...input, currentSemester: 0 })).rejects.toMatchObject({
      code: 'INVALID_SEMESTER',
      status: 422,
      message: 'Current semester must be at least 1',
    });
    expect(peopleRepo.insertStudent).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('inserts with converted dateOfBirth, audits registrationNumber, and returns the row', async () => {
    vi.mocked(peopleRepo.getStudentByUserId).mockResolvedValue(null as never);
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(userRow);
    vi.mocked(peopleRepo.insertStudent).mockResolvedValue(studentRow);

    const created = await createStudent(ctx, {
      ...input,
      dateOfBirth: '2000-01-01',
      phone: '+15551234567',
      programId: 'prog-1',
      admissionYear: 2024,
      enrollmentStatus: 'active',
    });

    expect(peopleRepo.insertStudent).toHaveBeenCalledWith(db, {
      userId: 'user-1',
      registrationNumber: 'STU-1',
      firstName: 'Ada',
      lastName: 'Lovelace',
      dateOfBirth: new Date('2000-01-01'),
      email: 'ada@x.com',
      phone: '+15551234567',
      programId: 'prog-1',
      currentSemester: 3,
      admissionYear: 2024,
      enrollmentStatus: 'active',
    });
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'student.created',
      resourceType: 'student',
      resourceId: 'stu-1',
      requestId: 'req-1',
      metadata: { registrationNumber: 'STU-1' },
    });
    expectSequence(
      vi.mocked(peopleRepo.getStudentByUserId),
      vi.mocked(peopleRepo.getUserById),
      vi.mocked(peopleRepo.insertStudent),
      vi.mocked(writeAudit),
    );
    expect(created).toBe(studentRow);
  });

  it('skips the semester validation when currentSemester is undefined', async () => {
    vi.mocked(peopleRepo.getStudentByUserId).mockResolvedValue(null as never);
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(userRow);
    vi.mocked(peopleRepo.insertStudent).mockResolvedValue(studentRow);

    const created = await createStudent(ctx, {
      userId: 'user-1',
      registrationNumber: 'STU-1',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@x.com',
    });

    expect(peopleRepo.insertStudent).toHaveBeenCalledWith(db, {
      userId: 'user-1',
      registrationNumber: 'STU-1',
      firstName: 'Ada',
      lastName: 'Lovelace',
      dateOfBirth: undefined,
      email: 'ada@x.com',
      phone: undefined,
      programId: undefined,
      currentSemester: undefined,
      admissionYear: undefined,
      enrollmentStatus: undefined,
    });
    expect(created).toBe(studentRow);
  });

  it('does not audit when the insert fails', async () => {
    vi.mocked(peopleRepo.getStudentByUserId).mockResolvedValue(null as never);
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(userRow);
    vi.mocked(peopleRepo.insertStudent).mockRejectedValue(new Error('insert failed'));

    await expect(createStudent(ctx, input)).rejects.toThrow('insert failed');
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('updateStudent', () => {
  const existing = { student: studentRow, programName: 'B.Tech CSE' };

  it('rejects NOT_FOUND before updating when the student does not exist', async () => {
    vi.mocked(peopleRepo.getStudentById).mockResolvedValue(null as never);

    await expect(updateStudent(ctx, 'stu-1', { firstName: 'X' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Student not found',
    });
    expect(peopleRepo.updateStudent).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects NOT_FOUND without auditing when the update matches no row', async () => {
    vi.mocked(peopleRepo.getStudentById).mockResolvedValue(existing);
    vi.mocked(peopleRepo.updateStudent).mockResolvedValue(null);

    await expect(updateStudent(ctx, 'stu-1', { firstName: 'X' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Student not found',
    });
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('maps the patch exactly, converts dateOfBirth, and audits the touched fields', async () => {
    vi.mocked(peopleRepo.getStudentById).mockResolvedValue(existing);
    vi.mocked(peopleRepo.updateStudent).mockResolvedValue(studentRow);

    const updated = await updateStudent(ctx, 'stu-1', {
      firstName: 'Augusta',
      phone: '+15550001111',
      dateOfBirth: '1999-05-05',
      enrollmentStatus: 'active',
    });

    expect(peopleRepo.updateStudent).toHaveBeenCalledWith(db, 'stu-1', {
      firstName: 'Augusta',
      lastName: undefined,
      email: undefined,
      phone: '+15550001111',
      dateOfBirth: new Date('1999-05-05'),
      programId: undefined,
      currentSemester: undefined,
      admissionYear: undefined,
      enrollmentStatus: 'active',
    });
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'student.updated',
      resourceType: 'student',
      resourceId: 'stu-1',
      requestId: 'req-1',
      metadata: { fields: ['firstName', 'phone', 'dateOfBirth', 'enrollmentStatus'] },
    });
    expectSequence(
      vi.mocked(peopleRepo.getStudentById),
      vi.mocked(peopleRepo.updateStudent),
      vi.mocked(writeAudit),
    );
    expect(updated).toBe(studentRow);
  });

  it('audits student.archived when an active student transitions to archived', async () => {
    vi.mocked(peopleRepo.getStudentById).mockResolvedValue(existing);
    vi.mocked(peopleRepo.updateStudent).mockResolvedValue({
      ...studentRow,
      enrollmentStatus: 'archived',
    });

    await updateStudent(ctx, 'stu-1', { enrollmentStatus: 'archived' });

    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'student.archived',
      resourceType: 'student',
      resourceId: 'stu-1',
      requestId: 'req-1',
      metadata: { fields: ['enrollmentStatus'] },
    });
  });

  it('audits student.updated when patching an already-archived student', async () => {
    vi.mocked(peopleRepo.getStudentById).mockResolvedValue({
      student: { ...studentRow, enrollmentStatus: 'archived' },
      programName: null,
    });
    vi.mocked(peopleRepo.updateStudent).mockResolvedValue({
      ...studentRow,
      enrollmentStatus: 'archived',
    });

    await updateStudent(ctx, 'stu-1', { enrollmentStatus: 'archived' });

    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ action: 'student.updated' }),
    );
  });

  it('does not audit when the update fails', async () => {
    vi.mocked(peopleRepo.getStudentById).mockResolvedValue(existing);
    vi.mocked(peopleRepo.updateStudent).mockRejectedValue(new Error('update failed'));

    await expect(updateStudent(ctx, 'stu-1', { firstName: 'X' })).rejects.toThrow('update failed');
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('archiveStudent', () => {
  it('archives via updateStudent and audits without metadata', async () => {
    vi.mocked(peopleRepo.updateStudent).mockResolvedValue({
      ...studentRow,
      enrollmentStatus: 'archived',
    });

    await archiveStudent(ctx, 'stu-1');

    expect(peopleRepo.updateStudent).toHaveBeenCalledWith(db, 'stu-1', {
      enrollmentStatus: 'archived',
    });
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'student.archived',
      resourceType: 'student',
      resourceId: 'stu-1',
      requestId: 'req-1',
    });
    expectSequence(vi.mocked(peopleRepo.updateStudent), vi.mocked(writeAudit));
  });

  it('rejects NOT_FOUND without auditing when no row matches', async () => {
    vi.mocked(peopleRepo.updateStudent).mockResolvedValue(null);

    await expect(archiveStudent(ctx, 'stu-1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Student not found',
    });
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('searchStudents', () => {
  it('flattens rows, keeps programName, and passes query/filter through', async () => {
    vi.mocked(peopleRepo.listStudents).mockResolvedValue({
      rows: [
        { student: { ...studentRow, id: 's1', firstName: 'Ada' }, programName: 'B.Tech' },
        { student: { ...studentRow, id: 's2', firstName: 'Grace' }, programName: null },
      ],
      total: 2,
    });

    const result = await searchStudents(ctx, query, { programId: 'prog-1', semester: 2 });

    expect(peopleRepo.listStudents).toHaveBeenCalledWith(db, query, {
      programId: 'prog-1',
      semester: 2,
    });
    expect(result).toEqual({
      data: [
        { ...studentRow, id: 's1', firstName: 'Ada', programName: 'B.Tech' },
        { ...studentRow, id: 's2', firstName: 'Grace', programName: null },
      ],
      total: 2,
      page: 2,
      pageSize: 10,
    });
  });
});

describe('getStudent', () => {
  it('returns the flattened student with programName', async () => {
    vi.mocked(peopleRepo.getStudentById).mockResolvedValue(studentByIdRow);

    const result = await getStudent(ctx, 'stu-1');

    expect(peopleRepo.getStudentById).toHaveBeenCalledWith(db, 'stu-1');
    expect(result).toEqual({ ...studentRow, programName: 'B.Tech CSE' });
  });

  it('rejects NOT_FOUND when the student does not exist', async () => {
    vi.mocked(peopleRepo.getStudentById).mockResolvedValue(null as never);

    await expect(getStudent(ctx, 'stu-1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Student not found',
    });
  });
});

describe('getOwnStudent', () => {
  it('resolves by userId and returns the flattened profile', async () => {
    vi.mocked(peopleRepo.getStudentByUserId).mockResolvedValue(studentByIdRow);

    const result = await getOwnStudent(ctx, 'user-1');

    expect(peopleRepo.getStudentByUserId).toHaveBeenCalledWith(db, 'user-1');
    expect(result).toEqual({ ...studentRow, programName: 'B.Tech CSE' });
  });

  it('rejects NOT_FOUND with the account-specific message when no profile exists', async () => {
    vi.mocked(peopleRepo.getStudentByUserId).mockResolvedValue(null as never);

    await expect(getOwnStudent(ctx, 'user-1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Student profile for this account not found',
    });
  });
});

// Faculty ---------------------------------------------------------------------

describe('createFaculty', () => {
  const input: FacultyInput = {
    userId: 'user-2',
    staffId: 'STF-1',
    firstName: 'Grace',
    lastName: 'Hopper',
    email: 'grace@x.com',
  };

  it('conflicts when the direct ctx.db link query finds an existing profile', async () => {
    const link = linkDb([{ id: 'fac-1' }]);

    await expect(createFaculty({ ...ctx, db: link.db }, input)).rejects.toMatchObject({
      code: 'CONFLICT',
      status: 409,
      message: 'User already has a faculty profile',
    });
    expect(link.select).toHaveBeenCalledWith({ id: faculty.id });
    expect(link.from).toHaveBeenCalledWith(faculty);
    expect(link.where).toHaveBeenCalledTimes(1);
    expect(link.limit).toHaveBeenCalledWith(1);
    expect(peopleRepo.getUserById).not.toHaveBeenCalled();
    expect(peopleRepo.insertFaculty).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects NOT_FOUND when the account row is missing', async () => {
    const link = linkDb([]);
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(null as never);

    await expect(createFaculty({ ...ctx, db: link.db }, input)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'User not found',
    });
    expect(peopleRepo.insertFaculty).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('inserts the raw input, audits staffId, and sequences chain → get → insert → audit', async () => {
    const link = linkDb([]);
    vi.mocked(peopleRepo.getUserById).mockResolvedValue({ ...userRow, id: 'user-2' });
    vi.mocked(peopleRepo.insertFaculty).mockResolvedValue(facultyRow);

    const created = await createFaculty({ ...ctx, db: link.db }, input);

    expect(peopleRepo.insertFaculty).toHaveBeenCalledWith(link.db, input);
    expect(writeAudit).toHaveBeenCalledWith(link.db, {
      actorUserId: 'user-1',
      action: 'faculty.created',
      resourceType: 'faculty',
      resourceId: 'fac-1',
      requestId: 'req-1',
      metadata: { staffId: 'STF-1' },
    });
    expectSequence(
      link.select,
      vi.mocked(peopleRepo.getUserById),
      vi.mocked(peopleRepo.insertFaculty),
      vi.mocked(writeAudit),
    );
    expect(created).toBe(facultyRow);
  });

  it('does not audit when the insert fails', async () => {
    const link = linkDb([]);
    vi.mocked(peopleRepo.getUserById).mockResolvedValue({ ...userRow, id: 'user-2' });
    vi.mocked(peopleRepo.insertFaculty).mockRejectedValue(new Error('insert failed'));

    await expect(createFaculty({ ...ctx, db: link.db }, input)).rejects.toThrow('insert failed');
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('updateFaculty', () => {
  it('passes the raw patch through and audits faculty.updated without metadata', async () => {
    vi.mocked(peopleRepo.updateFaculty).mockResolvedValue(facultyRow);

    const updated = await updateFaculty(ctx, 'fac-1', {
      department: 'CS',
      employmentStatus: 'on_leave',
    });

    expect(peopleRepo.updateFaculty).toHaveBeenCalledWith(db, 'fac-1', {
      department: 'CS',
      employmentStatus: 'on_leave',
    });
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'faculty.updated',
      resourceType: 'faculty',
      resourceId: 'fac-1',
      requestId: 'req-1',
    });
    expectSequence(vi.mocked(peopleRepo.updateFaculty), vi.mocked(writeAudit));
    expect(updated).toBe(facultyRow);
  });

  it('rejects NOT_FOUND without auditing when the update matches no row', async () => {
    vi.mocked(peopleRepo.updateFaculty).mockResolvedValue(null);

    await expect(updateFaculty(ctx, 'fac-1', { department: 'CS' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Faculty not found',
    });
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('does not audit when the update fails', async () => {
    vi.mocked(peopleRepo.updateFaculty).mockRejectedValue(new Error('update failed'));

    await expect(updateFaculty(ctx, 'fac-1', { department: 'CS' })).rejects.toThrow(
      'update failed',
    );
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('listFaculty', () => {
  it('passes query/filter through and returns the list envelope', async () => {
    vi.mocked(peopleRepo.listFaculty).mockResolvedValue({
      rows: [facultyRow],
      total: 1,
    });

    const result = await listFaculty(ctx, query, {
      department: 'CS',
      employmentStatus: 'active',
    });

    expect(peopleRepo.listFaculty).toHaveBeenCalledWith(db, query, {
      department: 'CS',
      employmentStatus: 'active',
    });
    expect(result).toEqual({ data: [facultyRow], total: 1, page: 2, pageSize: 10 });
  });
});

describe('getFaculty', () => {
  it('returns the row as-is', async () => {
    vi.mocked(peopleRepo.getFacultyById).mockResolvedValue(facultyByIdRow);

    const result = await getFaculty(ctx, 'fac-1');

    expect(peopleRepo.getFacultyById).toHaveBeenCalledWith(db, 'fac-1');
    expect(result).toBe(facultyByIdRow);
  });

  it('rejects NOT_FOUND when the faculty does not exist', async () => {
    vi.mocked(peopleRepo.getFacultyById).mockResolvedValue(null);

    await expect(getFaculty(ctx, 'fac-1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Faculty not found',
    });
  });
});

describe('listAdminUsers', () => {
  it('passes query/filter through and returns the list envelope', async () => {
    vi.mocked(peopleRepo.listAdminUsers).mockResolvedValue({
      rows: adminUsers,
      total: 1,
    });

    const result = await listAdminUsers(ctx, query, { role: 'admin' });

    expect(peopleRepo.listAdminUsers).toHaveBeenCalledWith(db, query, { role: 'admin' });
    expect(result).toEqual({ data: adminUsers, total: 1, page: 2, pageSize: 10 });
  });
});

describe('setUserRole', () => {
  it('rejects NOT_FOUND before updating when the user does not exist', async () => {
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(null as never);

    await expect(setUserRole(ctx, 'user-9', 'admin')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'User not found',
    });
    expect(peopleRepo.updateUserRole).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('updates the role and audits the from/to transition in order', async () => {
    const updated: AdminUserRow = { ...adminUsers[0], role: 'admin' };
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(victimUser);
    vi.mocked(peopleRepo.updateUserRole).mockResolvedValue(updated);

    const result = await setUserRole(ctx, 'user-9', 'admin');

    expect(peopleRepo.updateUserRole).toHaveBeenCalledWith(db, 'user-9', 'admin');
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'user.role_updated',
      resourceType: 'user',
      resourceId: 'user-9',
      requestId: 'req-1',
      metadata: { from: 'student', to: 'admin' },
    });
    expectSequence(
      vi.mocked(peopleRepo.getUserById),
      vi.mocked(peopleRepo.updateUserRole),
      vi.mocked(writeAudit),
    );
    expect(result).toBe(updated);
  });

  it('still audits the transition when the update matches no row (quirk)', async () => {
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(victimUser);
    vi.mocked(peopleRepo.updateUserRole).mockResolvedValue(null);

    const result = await setUserRole(ctx, 'user-9', 'faculty');

    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        action: 'user.role_updated',
        metadata: { from: 'student', to: 'faculty' },
      }),
    );
    expect(result).toBeNull();
  });
});

// Own profile -----------------------------------------------------------------

describe('getOwnProfile', () => {
  it('rejects NOT_FOUND when no profile row exists', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(null);

    await expect(getOwnProfile(ctx, 'user-1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Profile not found',
    });
  });

  it('resolves display phone through student → faculty → account → null', async () => {
    vi.mocked(accountsRepo.getProfileByUserId)
      .mockResolvedValueOnce(
        profileRow({ phone: 'acc-1', student: { ...profileRow().student!, phone: '999' } }),
      )
      .mockResolvedValueOnce(
        profileRow({
          phone: 'acc-2',
          student: null,
          faculty: { ...facultyProfileRow().faculty!, phone: '888' },
        }),
      )
      .mockResolvedValueOnce(
        profileRow({ phone: 'acc-3', student: null, faculty: { ...facultyProfileRow().faculty!, phone: null } }),
      )
      .mockResolvedValueOnce(profileRow({ phone: null, student: null, faculty: null }));

    const withStudent = await getOwnProfile(ctx, 'user-1');
    const withFaculty = await getOwnProfile(ctx, 'user-1');
    const withAccount = await getOwnProfile(ctx, 'user-1');
    const withNothing = await getOwnProfile(ctx, 'user-1');

    expect(withStudent.phone).toBe('999');
    expect(withFaculty.phone).toBe('888');
    expect(withAccount.phone).toBe('acc-3');
    expect(withNothing.phone).toBeNull();
    expect(accountsRepo.getProfileByUserId).toHaveBeenCalledTimes(4);
  });
});

describe('updateOwnProfile', () => {
  it('rejects NOT_FOUND before any write when no profile row exists', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(null);

    await expect(updateOwnProfile(ctx, 'user-1', { bio: 'x' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Profile not found',
    });
    expect(accountsRepo.updateUserProfileFields).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('syncs names, trims bio, writes phone and DOB, audits ordered fields, returns refetched profile', async () => {
    const p = profileRow({ phone: 'acc-123456' });
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(p);

    const result = await updateOwnProfile(ctx, 'user-1', {
      firstName: 'Ada',
      bio: '  hello  ',
      phone: '999',
      dateOfBirth: '2000-01-02',
    });

    expect(accountsRepo.updateUserProfileFields).toHaveBeenNthCalledWith(1, db, 'user-1', {
      name: 'Ada Lovelace',
    });
    expect(accountsRepo.updateStudentProfileFields).toHaveBeenNthCalledWith(1, db, 'stu-1', {
      firstName: 'Ada',
      lastName: 'Lovelace',
    });
    expect(accountsRepo.updateUserProfileFields).toHaveBeenNthCalledWith(2, db, 'user-1', {
      bio: 'hello',
    });
    expect(accountsRepo.updateStudentProfileFields).toHaveBeenNthCalledWith(2, db, 'stu-1', {
      phone: '999',
    });
    expect(accountsRepo.updateStudentProfileFields).toHaveBeenNthCalledWith(3, db, 'stu-1', {
      dateOfBirth: new Date('2000-01-02'),
    });
    expect(accountsRepo.updateFacultyProfileFields).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'profile.updated',
      resourceType: 'user',
      resourceId: 'user-1',
      requestId: 'req-1',
      metadata: { fields: ['name', 'bio', 'phone', 'dateOfBirth'] },
    });
    expectOrdered(
      invocationOrder(accountsRepo.getProfileByUserId)[0],
      invocationOrder(accountsRepo.updateUserProfileFields)[0],
      invocationOrder(accountsRepo.updateStudentProfileFields)[0],
      invocationOrder(accountsRepo.updateUserProfileFields)[1],
      invocationOrder(accountsRepo.updateStudentProfileFields)[1],
      invocationOrder(accountsRepo.updateStudentProfileFields)[2],
      invocationOrder(writeAudit)[0],
      invocationOrder(accountsRepo.getProfileByUserId)[1],
    );
    expect(accountsRepo.getProfileByUserId).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ ...p, phone: 'acc-123456' });
  });

  it('syncs a lastName-only patch onto the faculty row using the link first name', async () => {
    const p = facultyProfileRow();
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(p);

    await updateOwnProfile(ctx, 'user-2', { lastName: 'Hopper' });

    expect(accountsRepo.updateUserProfileFields).toHaveBeenCalledWith(db, 'user-2', {
      name: 'Grace Hopper',
    });
    expect(accountsRepo.updateFacultyProfileFields).toHaveBeenCalledWith(db, 'fac-1', {
      firstName: 'Grace',
      lastName: 'Hopper',
    });
    expect(accountsRepo.updateStudentProfileFields).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { fields: ['name'] } }),
    );
    expectOrdered(
      invocationOrder(accountsRepo.getProfileByUserId)[0],
      invocationOrder(accountsRepo.updateUserProfileFields)[0],
      invocationOrder(accountsRepo.updateFacultyProfileFields)[0],
      invocationOrder(writeAudit)[0],
      invocationOrder(accountsRepo.getProfileByUserId)[1],
    );
  });

  it('keeps the auth display name in sync for profiles with no student/faculty link (admin)', async () => {
    const p = adminProfileRow();
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(p);

    await updateOwnProfile(ctx, 'user-9', { lastName: 'Shelley' });

    expect(accountsRepo.updateUserProfileFields).toHaveBeenCalledWith(db, 'user-9', {
      name: 'Ada Shelley',
    });
    expect(accountsRepo.updateStudentProfileFields).not.toHaveBeenCalled();
    expect(accountsRepo.updateFacultyProfileFields).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { fields: ['name'] } }),
    );
  });

  it('derives the last name from the remaining display-name words when only firstName is patched without a link', async () => {
    const p = adminProfileRow();
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(p);

    await updateOwnProfile(ctx, 'user-9', { firstName: 'Augusta' });

    expect(accountsRepo.updateUserProfileFields).toHaveBeenCalledWith(db, 'user-9', {
      name: 'Augusta Byron',
    });
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { fields: ['name'] } }),
    );
  });

  it('writes only trimmed bio when no name fields are patched', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(profileRow());

    await updateOwnProfile(ctx, 'user-1', { bio: '  hi  ' });

    expect(accountsRepo.updateUserProfileFields).toHaveBeenCalledTimes(1);
    expect(accountsRepo.updateUserProfileFields).toHaveBeenCalledWith(db, 'user-1', { bio: 'hi' });
    expect(accountsRepo.updateStudentProfileFields).not.toHaveBeenCalled();
    expect(accountsRepo.updateFacultyProfileFields).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { fields: ['bio'] } }),
    );
  });

  it('clears the student phone with an empty string (|| null semantics)', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(profileRow());

    await updateOwnProfile(ctx, 'user-1', { phone: '' });

    expect(accountsRepo.updateStudentProfileFields).toHaveBeenCalledWith(db, 'stu-1', {
      phone: null,
    });
    expect(accountsRepo.updateUserProfileFields).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { fields: ['phone'] } }),
    );
  });

  it('routes phone to the faculty row', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(facultyProfileRow());

    await updateOwnProfile(ctx, 'user-2', { phone: '555' });

    expect(accountsRepo.updateFacultyProfileFields).toHaveBeenCalledWith(db, 'fac-1', {
      phone: '555',
    });
    expect(accountsRepo.updateStudentProfileFields).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { fields: ['phone'] } }),
    );
  });

  it('clears an empty faculty phone to null on the faculty row', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(facultyProfileRow());

    await updateOwnProfile(ctx, 'user-2', { phone: '' });

    expect(accountsRepo.updateFacultyProfileFields).toHaveBeenCalledWith(db, 'fac-1', {
      phone: null,
    });
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { fields: ['phone'] } }),
    );
  });

  it('falls back to the account-level phone row when no profile link exists', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(adminProfileRow());

    await updateOwnProfile(ctx, 'user-9', { phone: '555' });

    expect(accountsRepo.updateUserProfileFields).toHaveBeenCalledWith(db, 'user-9', {
      phone: '555',
    });
    expect(accountsRepo.updateStudentProfileFields).not.toHaveBeenCalled();
    expect(accountsRepo.updateFacultyProfileFields).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { fields: ['phone'] } }),
    );
  });

  it('clears an empty account-level phone to null when no profile link exists', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(adminProfileRow());

    await updateOwnProfile(ctx, 'user-9', { phone: '' });

    expect(accountsRepo.updateUserProfileFields).toHaveBeenCalledWith(db, 'user-9', {
      phone: null,
    });
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { fields: ['phone'] } }),
    );
  });

  it('clears dateOfBirth with an empty string', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(profileRow());

    await updateOwnProfile(ctx, 'user-1', { dateOfBirth: '' });

    expect(accountsRepo.updateStudentProfileFields).toHaveBeenCalledWith(db, 'stu-1', {
      dateOfBirth: null,
    });
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { fields: ['dateOfBirth'] } }),
    );
  });

  it('fails NOT_APPLICABLE for dateOfBirth on a faculty profile after earlier steps ran (partial failure)', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(facultyProfileRow());

    await expect(
      updateOwnProfile(ctx, 'user-2', { firstName: 'Grace', dateOfBirth: '2000-01-01' }),
    ).rejects.toMatchObject({
      code: 'NOT_APPLICABLE',
      status: 422,
      message: 'Date of birth is only stored on student profiles',
    });
    expect(accountsRepo.updateUserProfileFields).toHaveBeenCalledWith(db, 'user-2', {
      name: 'Grace Hopper',
    });
    expect(accountsRepo.updateFacultyProfileFields).toHaveBeenCalledWith(db, 'fac-1', {
      firstName: 'Grace',
      lastName: 'Hopper',
    });
    expectOrdered(
      invocationOrder(accountsRepo.getProfileByUserId)[0],
      invocationOrder(accountsRepo.updateUserProfileFields)[0],
      invocationOrder(accountsRepo.updateFacultyProfileFields)[0],
    );
    expect(writeAudit).not.toHaveBeenCalled();
    expect(accountsRepo.getProfileByUserId).toHaveBeenCalledTimes(1);
  });

  it('audits an empty fields list when the patch touches nothing', async () => {
    const p = profileRow();
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(p);

    const result = await updateOwnProfile(ctx, 'user-1', {});

    expect(accountsRepo.updateUserProfileFields).not.toHaveBeenCalled();
    expect(accountsRepo.updateStudentProfileFields).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'profile.updated',
      resourceType: 'user',
      resourceId: 'user-1',
      requestId: 'req-1',
      metadata: { fields: [] },
    });
    expectOrdered(
      invocationOrder(accountsRepo.getProfileByUserId)[0],
      invocationOrder(writeAudit)[0],
      invocationOrder(accountsRepo.getProfileByUserId)[1],
    );
    expect(result).toEqual({ ...p, phone: null });
  });
});

// Account provisioning / lifecycle --------------------------------------------

describe('createAccount', () => {
  const input: AccountCreateInput = {
    name: 'Ada Lovelace',
    email: 'ada.lovelace+cs@x.com',
    password: 'pw-123',
    role: 'student',
  };

  const provisionedStudent: User = {
    ...userRow,
    id: 'acc-9',
    name: 'Ada Lovelace',
    email: 'ada.lovelace+cs@x.com',
    role: 'student',
  };

  beforeEach(() => {
    vi.mocked(hashPassword).mockResolvedValue('HASHED');
  });

  it('conflicts on an existing email without hashing or inserting', async () => {
    vi.mocked(peopleRepo.getUserByEmail).mockResolvedValue(victimUser);

    await expect(createAccount(ctx, input)).rejects.toMatchObject({
      code: 'CONFLICT',
      status: 409,
      message: 'An account with this email already exists',
    });
    expect(hashPassword).not.toHaveBeenCalled();
    expect(accountsRepo.insertUserWithCredential).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('hashes the password, provisions the user, creates the student with a generated STU code, and audits', async () => {
    vi.mocked(peopleRepo.getUserByEmail).mockResolvedValue(null as never);
    vi.mocked(accountsRepo.insertUserWithCredential).mockResolvedValue(provisionedStudent);
    vi.mocked(peopleRepo.getStudentByUserId).mockResolvedValue(null as never);
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(provisionedStudent);
    vi.mocked(peopleRepo.insertStudent).mockResolvedValue({
      ...studentRow,
      userId: 'acc-9',
    });

    const result = await createAccount(ctx, input);

    expect(hashPassword).toHaveBeenCalledWith('pw-123');
    expect(accountsRepo.insertUserWithCredential).toHaveBeenCalledWith(db, {
      name: 'Ada Lovelace',
      email: 'ada.lovelace+cs@x.com',
      role: 'student',
      hashedPassword: 'HASHED',
      emailVerified: true,
    });
    // 'ada.lovelace+cs' → 'ADALOVELACECS' (13) → slice(0,12) strips the tail.
    expect(peopleRepo.insertStudent).toHaveBeenCalledWith(db, {
      userId: 'acc-9',
      registrationNumber: 'STU-ADALOVELACEC',
      firstName: 'Ada',
      lastName: 'Lovelace',
      dateOfBirth: undefined,
      email: 'ada.lovelace+cs@x.com',
      phone: undefined,
      programId: undefined,
      currentSemester: 1,
      admissionYear: undefined,
      enrollmentStatus: undefined,
    });
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'user.created',
      resourceType: 'user',
      resourceId: 'acc-9',
      requestId: 'req-1',
      metadata: { email: 'ada.lovelace+cs@x.com', role: 'student' },
    });
    expectSequence(
      vi.mocked(peopleRepo.getUserByEmail),
      vi.mocked(hashPassword),
      vi.mocked(accountsRepo.insertUserWithCredential),
      vi.mocked(peopleRepo.getStudentByUserId),
      vi.mocked(peopleRepo.getUserById),
      vi.mocked(peopleRepo.insertStudent),
      vi.mocked(writeAudit),
    );
    expect(accountsRepo.deleteUserById).not.toHaveBeenCalled();
    expect(result).toEqual({
      id: 'acc-9',
      name: 'Ada Lovelace',
      email: 'ada.lovelace+cs@x.com',
      role: 'student',
      emailVerified: true,
      createdAt,
      hasStudentProfile: true,
      hasFacultyProfile: false,
    });
  });

  it('creates a faculty profile with an explicit trimmed staffId and department', async () => {
    const link = linkDb([]);
    vi.mocked(peopleRepo.getUserByEmail).mockResolvedValue(null as never);
    vi.mocked(accountsRepo.insertUserWithCredential).mockResolvedValue({
      ...provisionedStudent,
      id: 'acc-9',
      role: 'faculty',
      email: 'grace@x.com',
      name: 'Grace Hopper',
    });
    vi.mocked(peopleRepo.getUserById).mockResolvedValue({ ...userRow, id: 'acc-9' });
    vi.mocked(peopleRepo.insertFaculty).mockResolvedValue(facultyRow);

    const result = await createAccount({ ...ctx, db: link.db }, {
      name: 'Grace Hopper',
      email: 'grace@x.com',
      password: 'pw-123',
      role: 'faculty',
      staffId: '  STF-9  ',
      department: 'CS',
    });

    expect(peopleRepo.insertFaculty).toHaveBeenCalledWith(link.db, {
      userId: 'acc-9',
      staffId: 'STF-9',
      firstName: 'Grace',
      lastName: 'Hopper',
      email: 'grace@x.com',
      department: 'CS',
    });
    expect(peopleRepo.getStudentByUserId).not.toHaveBeenCalled();
    expect(peopleRepo.insertStudent).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(
      link.db,
      expect.objectContaining({
        action: 'user.created',
        resourceId: 'acc-9',
        metadata: { email: 'grace@x.com', role: 'faculty' },
      }),
    );
    expectSequence(
      vi.mocked(peopleRepo.getUserByEmail),
      vi.mocked(hashPassword),
      vi.mocked(accountsRepo.insertUserWithCredential),
      link.select,
      vi.mocked(peopleRepo.getUserById),
      vi.mocked(peopleRepo.insertFaculty),
      vi.mocked(writeAudit),
    );
    expect(result).toMatchObject({ id: 'acc-9', hasStudentProfile: false, hasFacultyProfile: true });
  });

  it('derives the default STF- code from the email local part for a single-word name', async () => {
    const link = linkDb([]);
    vi.mocked(peopleRepo.getUserByEmail).mockResolvedValue(null as never);
    vi.mocked(accountsRepo.insertUserWithCredential).mockResolvedValue({
      ...provisionedStudent,
      id: 'acc-9',
      role: 'faculty',
      email: 'grace.hopper@x.com',
      name: 'Plato',
    });
    vi.mocked(peopleRepo.getUserById).mockResolvedValue({ ...userRow, id: 'acc-9' });
    vi.mocked(peopleRepo.insertFaculty).mockResolvedValue(facultyRow);

    await createAccount({ ...ctx, db: link.db }, {
      name: 'Plato',
      email: 'grace.hopper@x.com',
      password: 'pw-123',
      role: 'faculty',
    });

    expect(accountsRepo.insertUserWithCredential).toHaveBeenCalledWith(
      link.db,
      expect.objectContaining({ name: 'Plato' }),
    );
    expect(peopleRepo.insertFaculty).toHaveBeenCalledWith(link.db, {
      userId: 'acc-9',
      staffId: 'STF-GRACEHOPPER',
      firstName: 'Plato',
      lastName: '',
      email: 'grace.hopper@x.com',
      department: undefined,
    });
  });

  it('creates an admin without any profile row', async () => {
    vi.mocked(peopleRepo.getUserByEmail).mockResolvedValue(null as never);
    vi.mocked(accountsRepo.insertUserWithCredential).mockResolvedValue({
      ...provisionedStudent,
      id: 'acc-9',
      role: 'admin',
      email: 'root@x.com',
      name: 'Root Admin',
    });

    const result = await createAccount(ctx, {
      name: 'Root Admin',
      email: 'root@x.com',
      password: 'pw-123',
      role: 'admin',
    });

    expect(peopleRepo.getStudentByUserId).not.toHaveBeenCalled();
    expect(peopleRepo.insertStudent).not.toHaveBeenCalled();
    expect(peopleRepo.insertFaculty).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        action: 'user.created',
        metadata: { email: 'root@x.com', role: 'admin' },
      }),
    );
    expect(result).toMatchObject({ hasStudentProfile: false, hasFacultyProfile: false });
  });

  it('accepts an unrecognised role string without runtime validation (typed-only)', async () => {
    vi.mocked(peopleRepo.getUserByEmail).mockResolvedValue(null as never);
    vi.mocked(accountsRepo.insertUserWithCredential).mockResolvedValue({
      ...provisionedStudent,
      id: 'acc-9',
      role: 'superadmin',
      email: 'nobody@x.com',
    } as unknown as User);

    const result = await createAccount(ctx, {
      name: 'Nobody',
      email: 'nobody@x.com',
      password: 'pw-123',
      role: 'superadmin',
    } as unknown as AccountCreateInput);

    expect(accountsRepo.insertUserWithCredential).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ role: 'superadmin' }),
    );
    expect(peopleRepo.getStudentByUserId).not.toHaveBeenCalled();
    expect(peopleRepo.insertFaculty).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { email: 'nobody@x.com', role: 'superadmin' } }),
    );
    expect(result).toMatchObject({ hasStudentProfile: false, hasFacultyProfile: false });
  });

  it('tolerates a whitespace-only name without validation', async () => {
    vi.mocked(peopleRepo.getUserByEmail).mockResolvedValue(null as never);
    vi.mocked(accountsRepo.insertUserWithCredential).mockResolvedValue({
      ...provisionedStudent,
      id: 'acc-9',
      email: 'blank@x.com',
      name: '',
    });
    vi.mocked(peopleRepo.getStudentByUserId).mockResolvedValue(null as never);
    vi.mocked(peopleRepo.getUserById).mockResolvedValue({ ...userRow, id: 'acc-9' });
    vi.mocked(peopleRepo.insertStudent).mockResolvedValue(studentRow);

    await createAccount(ctx, {
      name: '   ',
      email: 'blank@x.com',
      password: 'pw-123',
      role: 'student',
    });

    expect(accountsRepo.insertUserWithCredential).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ name: '' }),
    );
    expect(peopleRepo.insertStudent).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ firstName: '', lastName: '' }),
    );
  });

  it('rolls back the provisioned user and rethrows the original coded error without auditing', async () => {
    vi.mocked(peopleRepo.getUserByEmail).mockResolvedValue(null as never);
    vi.mocked(accountsRepo.insertUserWithCredential).mockResolvedValue(provisionedStudent);
    vi.mocked(peopleRepo.getStudentByUserId).mockResolvedValue(studentByIdRow);

    await expect(createAccount(ctx, input)).rejects.toMatchObject({
      code: 'CONFLICT',
      status: 409,
      message: 'User already has a student profile',
    });
    expect(accountsRepo.deleteUserById).toHaveBeenCalledWith(db, 'acc-9');
    expectSequence(
      vi.mocked(accountsRepo.insertUserWithCredential),
      vi.mocked(peopleRepo.getStudentByUserId),
      vi.mocked(accountsRepo.deleteUserById),
    );
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rolls back and maps a non-coded profile failure to CONFLICT without auditing', async () => {
    vi.mocked(peopleRepo.getUserByEmail).mockResolvedValue(null as never);
    vi.mocked(accountsRepo.insertUserWithCredential).mockResolvedValue(provisionedStudent);
    vi.mocked(peopleRepo.getStudentByUserId).mockResolvedValue(null as never);
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(provisionedStudent);
    vi.mocked(peopleRepo.insertStudent).mockRejectedValue(new Error('db down'));

    await expect(createAccount(ctx, input)).rejects.toMatchObject({
      code: 'CONFLICT',
      status: 409,
      message: 'Could not create the profile for this account',
    });
    expect(accountsRepo.deleteUserById).toHaveBeenCalledWith(db, 'acc-9');
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('maps a nullish profile failure to CONFLICT after rollback', async () => {
    vi.mocked(peopleRepo.getUserByEmail).mockResolvedValue(null as never);
    vi.mocked(accountsRepo.insertUserWithCredential).mockResolvedValue(provisionedStudent);
    vi.mocked(peopleRepo.getStudentByUserId).mockResolvedValue(null as never);
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(provisionedStudent);
    vi.mocked(peopleRepo.insertStudent).mockRejectedValue(null);

    await expect(createAccount(ctx, input)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Could not create the profile for this account',
    });
    expect(accountsRepo.deleteUserById).toHaveBeenCalledWith(db, 'acc-9');
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('propagates a rollback failure instead of the original profile error', async () => {
    vi.mocked(peopleRepo.getUserByEmail).mockResolvedValue(null as never);
    vi.mocked(accountsRepo.insertUserWithCredential).mockResolvedValue(provisionedStudent);
    vi.mocked(peopleRepo.getStudentByUserId).mockResolvedValue(null as never);
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(provisionedStudent);
    vi.mocked(peopleRepo.insertStudent).mockRejectedValue(new Error('profile boom'));
    vi.mocked(accountsRepo.deleteUserById).mockRejectedValue(new Error('FK violation'));

    await expect(createAccount(ctx, input)).rejects.toThrow('FK violation');
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('does not insert the user when password hashing fails', async () => {
    vi.mocked(peopleRepo.getUserByEmail).mockResolvedValue(null as never);
    vi.mocked(hashPassword).mockRejectedValue(new Error('hash failed'));

    await expect(createAccount(ctx, input)).rejects.toThrow('hash failed');
    expect(accountsRepo.insertUserWithCredential).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('setAccountDisabled', () => {
  it('blocks self-disable before touching the database', async () => {
    await expect(
      setAccountDisabled({ ...ctx, actorUserId: 'user-9' }, 'user-9', true),
    ).rejects.toMatchObject({
      code: 'SELF_DISABLE_BLOCKED',
      status: 422,
      message: 'You cannot disable your own account',
    });
    expect(peopleRepo.getUserById).not.toHaveBeenCalled();
    expect(accountsRepo.setUserDisabled).not.toHaveBeenCalled();
  });

  it('rejects NOT_FOUND for a missing user', async () => {
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(null as never);

    await expect(setAccountDisabled(ctx, 'user-9', true)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'User not found',
    });
    expect(accountsRepo.setUserDisabled).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('disables, clears sessions, audits user.disabled with the email, in order', async () => {
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(victimUser);
    vi.mocked(accountsRepo.setUserDisabled).mockResolvedValue({
      id: 'user-9',
      name: 'Victim User',
      email: 'victim@x.com',
      role: 'student',
      disabledAt: new Date('2026-06-01T00:00:00.000Z'),
    });

    const updated = await setAccountDisabled(ctx, 'user-9', true);

    expect(accountsRepo.setUserDisabled).toHaveBeenCalledWith(db, 'user-9', true);
    expect(accountsRepo.deleteSessionsForUser).toHaveBeenCalledWith(db, 'user-9');
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'user.disabled',
      resourceType: 'user',
      resourceId: 'user-9',
      requestId: 'req-1',
      metadata: { email: 'victim@x.com' },
    });
    expectSequence(
      vi.mocked(peopleRepo.getUserById),
      vi.mocked(accountsRepo.setUserDisabled),
      vi.mocked(accountsRepo.deleteSessionsForUser),
      vi.mocked(writeAudit),
    );
    expect(updated).toMatchObject({ id: 'user-9' });
  });

  it('enables without clearing sessions, auditing user.enabled', async () => {
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(victimUser);
    vi.mocked(accountsRepo.setUserDisabled).mockResolvedValue({
      id: 'user-9',
      name: 'Victim User',
      email: 'victim@x.com',
      role: 'student',
      disabledAt: null,
    });

    await setAccountDisabled(ctx, 'user-9', false);

    expect(accountsRepo.setUserDisabled).toHaveBeenCalledWith(db, 'user-9', false);
    expect(accountsRepo.deleteSessionsForUser).not.toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'user.enabled',
      resourceType: 'user',
      resourceId: 'user-9',
      requestId: 'req-1',
      metadata: { email: 'victim@x.com' },
    });
  });

  it('does not clear sessions or audit when the status write fails', async () => {
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(victimUser);
    vi.mocked(accountsRepo.setUserDisabled).mockRejectedValue(new Error('write failed'));

    await expect(setAccountDisabled(ctx, 'user-9', true)).rejects.toThrow('write failed');
    expect(accountsRepo.deleteSessionsForUser).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('does not audit when session cleanup fails after the status write', async () => {
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(victimUser);
    vi.mocked(accountsRepo.setUserDisabled).mockResolvedValue(null as never);
    vi.mocked(accountsRepo.deleteSessionsForUser).mockRejectedValue(new Error('cleanup failed'));

    await expect(setAccountDisabled(ctx, 'user-9', true)).rejects.toThrow('cleanup failed');
    expect(accountsRepo.setUserDisabled).toHaveBeenCalledWith(db, 'user-9', true);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('deleteAccount', () => {
  it('blocks self-delete before touching the database', async () => {
    await expect(deleteAccount({ ...ctx, actorUserId: 'user-9' }, 'user-9')).rejects.toMatchObject({
      code: 'SELF_DELETE_BLOCKED',
      status: 422,
      message: 'You cannot delete your own account',
    });
    expect(peopleRepo.getUserById).not.toHaveBeenCalled();
    expect(accountsRepo.deleteUserById).not.toHaveBeenCalled();
  });

  it('rejects NOT_FOUND for a missing user', async () => {
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(null as never);

    await expect(deleteAccount(ctx, 'user-9')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'User not found',
    });
    expect(accountsRepo.deleteUserById).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('hard-deletes and audits user.deleted with email and role in order', async () => {
    vi.mocked(peopleRepo.getUserById).mockResolvedValue({ ...victimUser, role: 'faculty' as const });

    await deleteAccount(ctx, 'user-9');

    expect(accountsRepo.deleteUserById).toHaveBeenCalledWith(db, 'user-9');
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'user.deleted',
      resourceType: 'user',
      resourceId: 'user-9',
      requestId: 'req-1',
      metadata: { email: 'victim@x.com', role: 'faculty' },
    });
    expectSequence(
      vi.mocked(peopleRepo.getUserById),
      vi.mocked(accountsRepo.deleteUserById),
      vi.mocked(writeAudit),
    );
  });

  it('maps an underlying delete failure to the CONFLICT guard (original error swallowed)', async () => {
    vi.mocked(peopleRepo.getUserById).mockResolvedValue(victimUser);
    vi.mocked(accountsRepo.deleteUserById).mockRejectedValue(
      new Error('violates foreign key constraint'),
    );

    await expect(deleteAccount(ctx, 'user-9')).rejects.toMatchObject({
      code: 'CONFLICT',
      status: 409,
      message: 'This account has records that prevent deletion; disable it instead',
    });
    expect(writeAudit).not.toHaveBeenCalled();
  });
});
