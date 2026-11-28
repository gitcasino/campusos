// Service-layer tests for services/people.ts: student/faculty profile reads
// and updates plus own-profile handling. Repositories (people + accounts),
// lib/audit and db/batch are mocked; lib/errors and lib/pagination stay real.
// The atomic wire format is covered by services/people.atomic.test.ts.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Faculty, Student } from '@campusos/db';
import type { Database } from '../db/client';
import { runAtomicBatch } from '../db/batch';
import { auditFromContext, auditInsertStatement } from '../lib/audit';
import type { ListQuery } from '../lib/pagination';
import type { ProfileRow } from '../repositories/accounts';
import * as accountsRepo from '../repositories/accounts';
import * as peopleRepo from '../repositories/people';
import {
  archiveStudent,
  getFaculty,
  getOwnProfile,
  getOwnStudent,
  getStudent,
  listFaculty,
  searchStudents,
  updateFaculty,
  updateOwnProfile,
  updateStudent,
  type AuthCtx,
} from './people';

vi.mock('../repositories/people');
vi.mock('../repositories/accounts');
vi.mock('../lib/audit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/audit')>();
  return { ...actual, auditInsertStatement: vi.fn(() => 'audit-stmt' as never) };
});
vi.mock('../db/batch', () => ({ runAtomicBatch: vi.fn() }));

const db = {} as Database;
const ctx: AuthCtx = { db, actorUserId: 'user-1', requestId: 'req-1' };
const query: ListQuery = { page: 2, pageSize: 10 };

const createdAt = new Date('2026-01-01T00:00:00.000Z');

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

function guardText(value: unknown): string {
  const parts: string[] = [];
  const seen = new WeakSet<object>();
  const walk = (chunk: unknown): void => {
    if (typeof chunk === 'string') {
      parts.push(chunk);
      return;
    }
    if (Array.isArray(chunk)) {
      chunk.forEach(walk);
      return;
    }
    if (chunk === null || typeof chunk !== 'object' || seen.has(chunk)) return;
    seen.add(chunk);
    const record = chunk as { queryChunks?: unknown; value?: unknown; name?: unknown };
    if (Array.isArray(record.queryChunks)) {
      record.queryChunks.forEach(walk);
      return;
    }
    if (record.value !== undefined) {
      walk(record.value);
      return;
    }
    if (typeof record.name === 'string') parts.push(record.name);
  };
  walk(value);
  return parts.join('');
}

function guardTables(value: unknown): string[] {
  const tables = new Set<string>();
  const seen = new WeakSet<object>();
  const walk = (chunk: unknown): void => {
    if (chunk === null || typeof chunk !== 'object' || seen.has(chunk)) return;
    seen.add(chunk);
    const used = (chunk as { usedTables?: readonly string[] }).usedTables;
    if (used) used.forEach((table) => tables.add(table));
    const queryChunks = (chunk as { queryChunks?: unknown }).queryChunks;
    if (Array.isArray(queryChunks)) queryChunks.forEach(walk);
  };
  walk(value);
  return [...tables].sort();
}

function expectProfileAudit(
  fields: string[],
  userId = 'user-1',
  expected: { tables: string[]; ids?: string[] } = { tables: ['user'] },
) {
  expect(auditInsertStatement).toHaveBeenCalledWith(
    db,
    expect.objectContaining({
      ...auditFromContext({ actorUserId: 'user-1', requestId: 'req-1' }, {
        action: 'profile.updated',
        resourceType: 'user',
        resourceId: userId,
        metadata: { fields },
      }),
    }),
    expect.anything(),
  );
  const calls = vi.mocked(auditInsertStatement).mock.calls;
  const guard = calls[calls.length - 1]?.[2];
  expect(guardTables(guard)).toEqual([...expected.tables].sort());
  const text = guardText(guard);
  expect(text.match(/pg_current_xact_id\(\)::xid/g) ?? []).toHaveLength(expected.tables.length);
  for (const id of expected.ids ?? [userId]) {
    expect(text).toContain(id);
  }
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(auditInsertStatement).mockReturnValue('audit-stmt' as never);
});

// Students --------------------------------------------------------------------

describe('updateStudent', () => {
  const existing = { student: studentRow, programName: 'B.Tech CSE' };

  it('rejects NOT_FOUND before updating when the student does not exist', async () => {
    vi.mocked(peopleRepo.getStudentById).mockResolvedValue(null as never);

    await expect(updateStudent(ctx, 'stu-1', { firstName: 'X' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Student not found',
    });
    expect(peopleRepo.updateStudent).not.toHaveBeenCalled();
    expect(auditInsertStatement).not.toHaveBeenCalled();
  });

  it('rejects NOT_FOUND without auditing when the update matches no row', async () => {
    vi.mocked(peopleRepo.getStudentById).mockResolvedValue(existing);
    vi.mocked(peopleRepo.updateStudent).mockResolvedValue(null);

    await expect(updateStudent(ctx, 'stu-1', { firstName: 'X' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Student not found',
    });
    expect(auditInsertStatement).not.toHaveBeenCalled();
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
    }, {
      actorUserId: 'user-1',
      requestId: 'req-1',
      role: null,
      outcome: 'success',
      action: 'student.updated',
      resourceType: 'student',
      resourceId: 'stu-1',
      metadata: { fields: ['firstName', 'phone', 'dateOfBirth', 'enrollmentStatus'] },
    });
    expectSequence(
      vi.mocked(peopleRepo.getStudentById),
      vi.mocked(peopleRepo.updateStudent),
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

    expect(peopleRepo.updateStudent).toHaveBeenCalledWith(
      db,
      'stu-1',
      expect.anything(),
      expect.objectContaining({ action: 'student.archived' }),
    );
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

    expect(peopleRepo.updateStudent).toHaveBeenCalledWith(
      db,
      'stu-1',
      expect.anything(),
      expect.objectContaining({ action: 'student.updated' }),
    );
  });

  it('does not audit when the update fails', async () => {
    vi.mocked(peopleRepo.getStudentById).mockResolvedValue(existing);
    vi.mocked(peopleRepo.updateStudent).mockRejectedValue(new Error('update failed'));

    await expect(updateStudent(ctx, 'stu-1', { firstName: 'X' })).rejects.toThrow('update failed');
    expect(auditInsertStatement).not.toHaveBeenCalled();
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
    }, {
      actorUserId: 'user-1',
      requestId: 'req-1',
      role: null,
      outcome: 'success',
      action: 'student.archived',
      resourceType: 'student',
      resourceId: 'stu-1',
    });
    expect(auditInsertStatement).not.toHaveBeenCalled();
  });

  it('rejects NOT_FOUND without auditing when no row matches', async () => {
    vi.mocked(peopleRepo.updateStudent).mockResolvedValue(null);

    await expect(archiveStudent(ctx, 'stu-1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Student not found',
    });
    expect(auditInsertStatement).not.toHaveBeenCalled();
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
    }, {
      actorUserId: 'user-1',
      requestId: 'req-1',
      role: null,
      outcome: 'success',
      action: 'faculty.updated',
      resourceType: 'faculty',
      resourceId: 'fac-1',
    });
    expect(auditInsertStatement).not.toHaveBeenCalled();
    expect(updated).toBe(facultyRow);
  });

  it('rejects NOT_FOUND without auditing when the update matches no row', async () => {
    vi.mocked(peopleRepo.updateFaculty).mockResolvedValue(null);

    await expect(updateFaculty(ctx, 'fac-1', { department: 'CS' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Faculty not found',
    });
    expect(auditInsertStatement).not.toHaveBeenCalled();
  });

  it('does not audit when the update fails', async () => {
    vi.mocked(peopleRepo.updateFaculty).mockRejectedValue(new Error('update failed'));

    await expect(updateFaculty(ctx, 'fac-1', { department: 'CS' })).rejects.toThrow(
      'update failed',
    );
    expect(auditInsertStatement).not.toHaveBeenCalled();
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
    expect(accountsRepo.userProfileUpdateStatement).not.toHaveBeenCalled();
    expect(runAtomicBatch).not.toHaveBeenCalled();
    expect(auditInsertStatement).not.toHaveBeenCalled();
  });

  it('merges the account-row and student-row changes into one batch', async () => {
    const p = profileRow({ phone: 'acc-123456' });
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(p);
    vi.mocked(accountsRepo.userProfileUpdateStatement).mockReturnValue('user-stmt' as never);
    vi.mocked(accountsRepo.studentProfileUpdateStatement).mockReturnValue('student-stmt' as never);

    const result = await updateOwnProfile(ctx, 'user-1', {
      firstName: 'Ada',
      bio: '  hello  ',
      phone: '999',
      dateOfBirth: '2000-01-02',
    });

    // The account row carries the display name and the bio; the phone and
    // the date of birth belong to the student row.
    expect(accountsRepo.userProfileUpdateStatement).toHaveBeenCalledTimes(1);
    expect(accountsRepo.userProfileUpdateStatement).toHaveBeenCalledWith(db, 'user-1', {
      name: 'Ada Lovelace',
      bio: 'hello',
    });
    expect(accountsRepo.studentProfileUpdateStatement).toHaveBeenCalledWith(db, 'stu-1', {
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: '999',
      dateOfBirth: new Date('2000-01-02'),
    });
    expect(accountsRepo.facultyProfileUpdateStatement).not.toHaveBeenCalled();
    expect(runAtomicBatch).toHaveBeenCalledTimes(1);
    expect(runAtomicBatch).toHaveBeenCalledWith(db, ['user-stmt', 'student-stmt', 'audit-stmt']);
    expectProfileAudit(['name', 'bio', 'phone', 'dateOfBirth'], 'user-1', {
      tables: ['user', 'student'],
      ids: ['user-1', 'stu-1'],
    });
    expectOrdered(
      invocationOrder(accountsRepo.getProfileByUserId)[0],
      invocationOrder(accountsRepo.userProfileUpdateStatement)[0],
      invocationOrder(accountsRepo.studentProfileUpdateStatement)[0],
      invocationOrder(auditInsertStatement)[0],
      invocationOrder(runAtomicBatch)[0],
      invocationOrder(accountsRepo.getProfileByUserId)[1],
    );
    expect(accountsRepo.getProfileByUserId).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ ...p, phone: 'acc-123456' });
  });

  it('syncs a lastName-only patch onto the faculty row using the link first name', async () => {
    const p = facultyProfileRow();
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(p);
    vi.mocked(accountsRepo.userProfileUpdateStatement).mockReturnValue('user-stmt' as never);
    vi.mocked(accountsRepo.facultyProfileUpdateStatement).mockReturnValue('faculty-stmt' as never);

    await updateOwnProfile(ctx, 'user-2', { lastName: 'Hopper' });

    expect(accountsRepo.userProfileUpdateStatement).toHaveBeenCalledWith(db, 'user-2', {
      name: 'Grace Hopper',
    });
    expect(accountsRepo.facultyProfileUpdateStatement).toHaveBeenCalledWith(db, 'fac-1', {
      firstName: 'Grace',
      lastName: 'Hopper',
    });
    expect(accountsRepo.studentProfileUpdateStatement).not.toHaveBeenCalled();
    expect(runAtomicBatch).toHaveBeenCalledWith(db, ['user-stmt', 'faculty-stmt', 'audit-stmt']);
    expectProfileAudit(['name'], 'user-2', {
      tables: ['user', 'faculty'],
      ids: ['user-2', 'fac-1'],
    });
  });

  it('keeps the auth display name in sync for profiles with no student/faculty link (admin)', async () => {
    const p = adminProfileRow();
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(p);
    vi.mocked(accountsRepo.userProfileUpdateStatement).mockReturnValue('user-stmt' as never);

    await updateOwnProfile(ctx, 'user-9', { lastName: 'Shelley' });

    expect(accountsRepo.userProfileUpdateStatement).toHaveBeenCalledWith(db, 'user-9', {
      name: 'Ada Shelley',
    });
    expect(accountsRepo.studentProfileUpdateStatement).not.toHaveBeenCalled();
    expect(accountsRepo.facultyProfileUpdateStatement).not.toHaveBeenCalled();
    expect(runAtomicBatch).toHaveBeenCalledWith(db, ['user-stmt', 'audit-stmt']);
    expectProfileAudit(['name'], 'user-9');
  });

  it('derives the last name from the remaining display-name words when only firstName is patched without a link', async () => {
    const p = adminProfileRow();
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(p);
    vi.mocked(accountsRepo.userProfileUpdateStatement).mockReturnValue('user-stmt' as never);

    await updateOwnProfile(ctx, 'user-9', { firstName: 'Augusta' });

    expect(accountsRepo.userProfileUpdateStatement).toHaveBeenCalledWith(db, 'user-9', {
      name: 'Augusta Byron',
    });
    expectProfileAudit(['name'], 'user-9');
  });

  it('writes only trimmed bio when no name fields are patched', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(profileRow());
    vi.mocked(accountsRepo.userProfileUpdateStatement).mockReturnValue('user-stmt' as never);

    await updateOwnProfile(ctx, 'user-1', { bio: '  hi  ' });

    expect(accountsRepo.userProfileUpdateStatement).toHaveBeenCalledTimes(1);
    expect(accountsRepo.userProfileUpdateStatement).toHaveBeenCalledWith(db, 'user-1', { bio: 'hi' });
    expect(accountsRepo.studentProfileUpdateStatement).not.toHaveBeenCalled();
    expect(accountsRepo.facultyProfileUpdateStatement).not.toHaveBeenCalled();
    expect(runAtomicBatch).toHaveBeenCalledWith(db, ['user-stmt', 'audit-stmt']);
    expectProfileAudit(['bio']);
  });

  it('clears the student phone with an empty string (|| null semantics)', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(profileRow());
    vi.mocked(accountsRepo.studentProfileUpdateStatement).mockReturnValue('student-stmt' as never);

    await updateOwnProfile(ctx, 'user-1', { phone: '' });

    expect(accountsRepo.studentProfileUpdateStatement).toHaveBeenCalledWith(db, 'stu-1', {
      phone: null,
    });
    expect(accountsRepo.userProfileUpdateStatement).not.toHaveBeenCalled();
    expect(runAtomicBatch).toHaveBeenCalledWith(db, ['student-stmt', 'audit-stmt']);
    expectProfileAudit(['phone'], 'user-1', { tables: ['student'], ids: ['stu-1'] });
  });

  it('routes phone to the faculty row', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(facultyProfileRow());
    vi.mocked(accountsRepo.facultyProfileUpdateStatement).mockReturnValue('faculty-stmt' as never);

    await updateOwnProfile(ctx, 'user-2', { phone: '555' });

    expect(accountsRepo.facultyProfileUpdateStatement).toHaveBeenCalledWith(db, 'fac-1', {
      phone: '555',
    });
    expect(accountsRepo.studentProfileUpdateStatement).not.toHaveBeenCalled();
    expect(runAtomicBatch).toHaveBeenCalledWith(db, ['faculty-stmt', 'audit-stmt']);
    expectProfileAudit(['phone'], 'user-2', { tables: ['faculty'], ids: ['fac-1'] });
  });

  it('clears an empty faculty phone to null on the faculty row', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(facultyProfileRow());
    vi.mocked(accountsRepo.facultyProfileUpdateStatement).mockReturnValue('faculty-stmt' as never);

    await updateOwnProfile(ctx, 'user-2', { phone: '' });

    expect(accountsRepo.facultyProfileUpdateStatement).toHaveBeenCalledWith(db, 'fac-1', {
      phone: null,
    });
    expectProfileAudit(['phone'], 'user-2', { tables: ['faculty'], ids: ['fac-1'] });
  });

  it('falls back to the account-level phone row when no profile link exists', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(adminProfileRow());
    vi.mocked(accountsRepo.userProfileUpdateStatement).mockReturnValue('user-stmt' as never);

    await updateOwnProfile(ctx, 'user-9', { phone: '555' });

    expect(accountsRepo.userProfileUpdateStatement).toHaveBeenCalledWith(db, 'user-9', {
      phone: '555',
    });
    expect(accountsRepo.studentProfileUpdateStatement).not.toHaveBeenCalled();
    expect(accountsRepo.facultyProfileUpdateStatement).not.toHaveBeenCalled();
    expect(runAtomicBatch).toHaveBeenCalledWith(db, ['user-stmt', 'audit-stmt']);
    expectProfileAudit(['phone'], 'user-9');
  });

  it('clears an empty account-level phone to null when no profile link exists', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(adminProfileRow());
    vi.mocked(accountsRepo.userProfileUpdateStatement).mockReturnValue('user-stmt' as never);

    await updateOwnProfile(ctx, 'user-9', { phone: '' });

    expect(accountsRepo.userProfileUpdateStatement).toHaveBeenCalledWith(db, 'user-9', {
      phone: null,
    });
    expectProfileAudit(['phone'], 'user-9');
  });

  it('clears dateOfBirth with an empty string', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(profileRow());
    vi.mocked(accountsRepo.studentProfileUpdateStatement).mockReturnValue('student-stmt' as never);

    await updateOwnProfile(ctx, 'user-1', { dateOfBirth: '' });

    expect(accountsRepo.studentProfileUpdateStatement).toHaveBeenCalledWith(db, 'stu-1', {
      dateOfBirth: null,
    });
    expectProfileAudit(['dateOfBirth'], 'user-1', { tables: ['student'], ids: ['stu-1'] });
  });

  it('fails NOT_APPLICABLE for dateOfBirth on a faculty profile before any write', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(facultyProfileRow());

    await expect(
      updateOwnProfile(ctx, 'user-2', { firstName: 'Grace', dateOfBirth: '2000-01-01' }),
    ).rejects.toMatchObject({
      code: 'NOT_APPLICABLE',
      status: 422,
      message: 'Date of birth is only stored on student profiles',
    });
    // The applicability check precedes the batch: nothing was written.
    expect(accountsRepo.userProfileUpdateStatement).not.toHaveBeenCalled();
    expect(accountsRepo.facultyProfileUpdateStatement).not.toHaveBeenCalled();
    expect(runAtomicBatch).not.toHaveBeenCalled();
    expect(auditInsertStatement).not.toHaveBeenCalled();
    expect(accountsRepo.getProfileByUserId).toHaveBeenCalledTimes(1);
  });

  it('writes no audit when the patch touches nothing', async () => {
    const p = profileRow();
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(p);

    const result = await updateOwnProfile(ctx, 'user-1', {});

    expect(accountsRepo.userProfileUpdateStatement).not.toHaveBeenCalled();
    expect(accountsRepo.studentProfileUpdateStatement).not.toHaveBeenCalled();
    expect(runAtomicBatch).not.toHaveBeenCalled();
    expect(auditInsertStatement).not.toHaveBeenCalled();
    expect(accountsRepo.getProfileByUserId).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ ...p, phone: null });
  });

  it('propagates a failed batch without a separate audit write', async () => {
    vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(profileRow());
    vi.mocked(accountsRepo.userProfileUpdateStatement).mockReturnValue('user-stmt' as never);
    vi.mocked(runAtomicBatch).mockRejectedValue(new Error('batch failed'));

    await expect(updateOwnProfile(ctx, 'user-1', { bio: 'hi' })).rejects.toThrow('batch failed');
    expect(auditInsertStatement).toHaveBeenCalledTimes(1);
    expect(runAtomicBatch).toHaveBeenCalledWith(db, ['user-stmt', 'audit-stmt']);
  });
});
