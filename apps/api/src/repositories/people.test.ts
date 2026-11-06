// Repository tests for people: students, faculty, admin user accounts.
// The recording Neon HTTP client keeps real Drizzle in the loop so SQL,
// params, joins (including the student row/count join difference),
// exists-subquery projections, and row mapping are asserted as production
// emits them (see recordingClient.ts).

import { describe, expect, it } from 'vitest';
import { faculty, student, user } from '@campusos/db';
import type { ListQuery } from '../lib/pagination';
import {
  getFacultyById,
  getStudentById,
  getStudentByUserId,
  getUserByEmail,
  getUserById,
  insertFaculty,
  insertStudent,
  listAdminUsers,
  listFaculty,
  listStudents,
  updateFaculty,
  updateStudent,
  updateUserRole,
} from './people';
import { countRow, createRecordingDb, oneRow, tableRow } from './recordingClient';

const page1: ListQuery = { page: 1, pageSize: 20 };
const isoDate = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const createdAt = new Date('2026-01-01T00:00:00.000Z');
const updatedAt = new Date('2026-02-01T00:00:00.000Z');

const studentRow = (overrides: Record<string, unknown> = {}) =>
  tableRow(student, {
    id: 'st1',
    userId: 'u1',
    registrationNumber: 'REG-001',
    firstName: 'Ada',
    lastName: 'Lovelace',
    dateOfBirth: null,
    email: 'ada@example.com',
    phone: null,
    programId: 'c1',
    currentSemester: 3,
    admissionYear: 2024,
    enrollmentStatus: 'active',
    createdAt,
    updatedAt,
    ...overrides,
  });

const facultyRow = (overrides: Record<string, unknown> = {}) =>
  tableRow(faculty, {
    id: 'fa1',
    userId: 'u2',
    staffId: 'STAFF-9',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@example.com',
    phone: null,
    department: 'CSE',
    employmentStatus: 'active',
    createdAt,
    updatedAt,
    ...overrides,
  });

describe('listStudents', () => {
  it('joins the program left side, applies filters, and maps the nested row', async () => {
    const { db, queries } = createRecordingDb([
      [[...studentRow(), 'B.Tech CS'], [...studentRow({ id: 'st2', programId: null }), null]],
      [countRow(21)],
    ]);
    const page = await listStudents(
      db,
      { ...page1, page: 2, q: 'ad' },
      { programId: 'c1', semester: 3, enrollmentStatus: 'active', admissionYear: 2024 }
    );
    expect(page.rows).toEqual([
      { student: expect.objectContaining({ id: 'st1', registrationNumber: 'REG-001' }), programName: 'B.Tech CS' },
      { student: expect.objectContaining({ id: 'st2', programId: null }), programName: null },
    ]);
    expect(page.total).toBe(21);
    expect(queries[0].sql).toContain('left join "course" on "course"."id" = "student"."program_id"');
    expect(queries[0].sql).toContain('order by "student"."last_name" asc, "student"."first_name" asc');
    expect(queries[0].sql).toContain(
      'where ("student"."program_id" = $1 and "student"."current_semester" = $2 and "student"."enrollment_status" = $3 and "student"."admission_year" = $4 and ("student"."first_name" ilike $5 or "student"."last_name" ilike $6 or "student"."registration_number" ilike $7 or "student"."email" ilike $8))'
    );
    expect(queries[0].sql).toContain('limit $9 offset $10');
    expect(queries[0].params).toEqual(['c1', 3, 'active', 2024, '%ad%', '%ad%', '%ad%', '%ad%', 20, 20]);
  });

  it('counts without the left join while the rows query joins it', async () => {
    const { db, queries } = createRecordingDb([[[...studentRow(), 'B.Tech CS']], [countRow(1)]]);
    await listStudents(db, page1, { enrollmentStatus: 'graduated' });
    expect(queries[0].sql).toContain('join');
    expect(queries[1].sql).toContain('select count(*) from "student"');
    expect(queries[1].sql).not.toContain('join');
    expect(queries[1].params).toEqual(['graduated']);
  });

  it('returns an empty page when nothing matches', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    const page = await listStudents(db, page1, { admissionYear: 1999 });
    expect(page).toEqual({ rows: [], total: 0 });
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('left join "course" on "course"."id" = "student"."program_id"');
    expect(queries[0].params).toEqual([1999, 20]);
    expect(queries[1].sql).toContain('select count(*) from "student"');
    expect(queries[1].sql).not.toContain('join');
    expect(queries[1].params).toEqual([1999]);
  });
});

describe('getStudentById', () => {
  it('returns the student with its program name', async () => {
    const { db, queries } = createRecordingDb([[[...studentRow(), 'B.Tech CS']]]);
    const row = await getStudentById(db, 'st1');
    expect(row).toEqual({
      student: expect.objectContaining({ id: 'st1', firstName: 'Ada' }),
      programName: 'B.Tech CS',
    });
    expect(queries[0].sql).toContain('where "student"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['st1', 1]);
  });

  it('returns null when the student does not exist', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(getStudentById(db, 'missing')).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('where "student"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['missing', 1]);
  });
});

describe('getStudentByUserId', () => {
  it('scopes the lookup to the user id', async () => {
    const { db, queries } = createRecordingDb([[[...studentRow(), null]]]);
    const row = await getStudentByUserId(db, 'u1');
    expect(row).toMatchObject({ student: expect.objectContaining({ userId: 'u1' }), programName: null });
    expect(queries[0].sql).toContain('where "student"."user_id" = $1 limit $2');
    expect(queries[0].params).toEqual(['u1', 1]);
  });

  it('returns null when the user has no student profile', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(getStudentByUserId(db, 'u9')).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('where "student"."user_id" = $1 limit $2');
    expect(queries[0].params).toEqual(['u9', 1]);
  });
});

describe('insertStudent', () => {
  it('inserts and returns the full student row', async () => {
    const { db, queries } = createRecordingDb([[studentRow()]]);
    const row = await insertStudent(db, {
      userId: 'u1',
      registrationNumber: 'REG-001',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      programId: 'c1',
      currentSemester: 3,
      admissionYear: 2024,
    });
    expect(row).toMatchObject({ id: 'st1', registrationNumber: 'REG-001' });
    expect(queries[0].sql).toContain('insert into "student"');
    expect(queries[0].params).toEqual(['u1', 'REG-001', 'Ada', 'Lovelace', 'ada@example.com', 'c1', 3, 2024]);
  });
});

describe('updateStudent', () => {
  it('updates the given fields and returns the row', async () => {
    const { db, queries } = createRecordingDb([[studentRow({ currentSemester: 4, enrollmentStatus: 'graduated' })]]);
    const row = await updateStudent(db, 'st1', { currentSemester: 4, enrollmentStatus: 'graduated' });
    expect(row).toMatchObject({ currentSemester: 4, enrollmentStatus: 'graduated' });
    expect(queries[0].sql).toContain(
      'update "student" set "current_semester" = $1, "enrollment_status" = $2, "updated_at" = $3 where "student"."id" = $4'
    );
    expect(queries[0].params.slice(0, 2)).toEqual([4, 'graduated']);
    expect(queries[0].params[3]).toBe('st1');
  });

  it('returns null when the update matches no student', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(updateStudent(db, 'missing', { firstName: 'X' })).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('update "student" set "first_name" = $1, "updated_at" = $2 where "student"."id" = $3');
    expect(queries[0].params[0]).toBe('X');
    expect(String(queries[0].params[1])).toMatch(isoDate);
    expect(queries[0].params[2]).toBe('missing');
  });
});

describe('listFaculty', () => {
  it('applies department, status, and search filters', async () => {
    const { db, queries } = createRecordingDb([[facultyRow()], [countRow(9)]]);
    const page = await listFaculty(
      db,
      { ...page1, q: 'ad' },
      { department: 'CSE', employmentStatus: 'active' }
    );
    expect(page.rows).toEqual([expect.objectContaining({ id: 'fa1', staffId: 'STAFF-9' })]);
    expect(page.total).toBe(9);
    expect(queries[0].sql).toContain('from "faculty"');
    expect(queries[0].sql).toContain('order by "faculty"."last_name" asc, "faculty"."first_name" asc');
    expect(queries[0].sql).toContain(
      'where ("faculty"."department" = $1 and "faculty"."employment_status" = $2 and ("faculty"."first_name" ilike $3 or "faculty"."last_name" ilike $4 or "faculty"."staff_id" ilike $5 or "faculty"."email" ilike $6))'
    );
    expect(queries[0].params).toEqual(['CSE', 'active', '%ad%', '%ad%', '%ad%', '%ad%', 20]);
    expect(queries[1].sql).toContain('select count(*) from "faculty"');
    expect(queries[1].params).toEqual(['CSE', 'active', '%ad%', '%ad%', '%ad%', '%ad%']);
  });

  it('lists unfiltered faculty on page one', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    const page = await listFaculty(db, page1);
    expect(page).toEqual({ rows: [], total: 0 });
    expect(queries[0].sql).not.toContain('where');
    expect(queries[0].params).toEqual([20]);
  });
});

describe('getFacultyById', () => {
  it('returns the faculty row', async () => {
    const { db, queries } = createRecordingDb([[facultyRow()]]);
    await expect(getFacultyById(db, 'fa1')).resolves.toMatchObject({ id: 'fa1', department: 'CSE' });
    expect(queries[0].params).toEqual(['fa1', 1]);
  });

  it('returns null when the faculty member does not exist', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(getFacultyById(db, 'missing')).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('where "faculty"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['missing', 1]);
  });
});

describe('insertFaculty', () => {
  it('inserts and returns the full faculty row', async () => {
    const { db, queries } = createRecordingDb([[facultyRow()]]);
    const row = await insertFaculty(db, {
      userId: 'u2',
      staffId: 'STAFF-9',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      department: 'CSE',
    });
    expect(row).toMatchObject({ id: 'fa1', staffId: 'STAFF-9' });
    expect(queries[0].sql).toContain('insert into "faculty"');
    expect(queries[0].params).toEqual(['u2', 'STAFF-9', 'Ada', 'Lovelace', 'ada@example.com', 'CSE']);
  });
});

describe('updateFaculty', () => {
  it('updates the given fields and returns the row', async () => {
    const { db, queries } = createRecordingDb([[facultyRow({ department: 'ECE', employmentStatus: 'on_leave' })]]);
    const row = await updateFaculty(db, 'fa1', { department: 'ECE', employmentStatus: 'on_leave' });
    expect(row).toMatchObject({ department: 'ECE', employmentStatus: 'on_leave' });
    expect(queries[0].sql).toContain(
      'update "faculty" set "department" = $1, "employment_status" = $2, "updated_at" = $3 where "faculty"."id" = $4'
    );
    expect(queries[0].params[3]).toBe('fa1');
  });

  it('returns null when the update matches no faculty member', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(updateFaculty(db, 'missing', { department: 'X' })).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('update "faculty" set "department" = $1, "updated_at" = $2 where "faculty"."id" = $3');
    expect(queries[0].params[0]).toBe('X');
    expect(String(queries[0].params[1])).toMatch(isoDate);
    expect(queries[0].params[2]).toBe('missing');
  });
});

describe('listAdminUsers', () => {
  const adminRow = (hasStudent: boolean, hasFaculty: boolean) => [
    'u1',
    'Ada',
    'ada@example.com',
    'admin',
    true,
    null,
    createdAt,
    hasStudent,
    hasFaculty,
  ];

  it('projects the exists profile flags and orders by createdAt desc', async () => {
    const { db, queries } = createRecordingDb([[adminRow(true, false), adminRow(false, false)], [countRow(15)]]);
    const page = await listAdminUsers(db, { ...page1, q: 'ad' }, { role: 'admin' });
    expect(page.rows).toEqual([
      {
        id: 'u1',
        name: 'Ada',
        email: 'ada@example.com',
        role: 'admin',
        emailVerified: true,
        disabledAt: null,
        createdAt,
        hasStudentProfile: true,
        hasFacultyProfile: false,
      },
      expect.objectContaining({ id: 'u1', hasStudentProfile: false, hasFacultyProfile: false }),
    ]);
    expect(page.total).toBe(15);
    expect(queries[0].sql).toContain(
      'exists (select 1 from "student" s where s.user_id = "id")'
    );
    expect(queries[0].sql).toContain(
      'exists (select 1 from "faculty" f where f.user_id = "id")'
    );
    expect(queries[0].sql).toContain('order by "user"."created_at" desc, "user"."email" asc');
    expect(queries[0].sql).toContain(
      'where ("user"."role" = $1 and ("user"."name" ilike $2 or "user"."email" ilike $3))'
    );
    expect(queries[0].params).toEqual(['admin', '%ad%', '%ad%', 20]);
    expect(queries[1].sql).toContain('select count(*) from "user"');
    expect(queries[1].sql).not.toContain('exists');
  });

  it('lists unfiltered users on page one', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    const page = await listAdminUsers(db, page1);
    expect(page).toEqual({ rows: [], total: 0 });
    expect(queries[0].sql).toContain('from "user" order by');
    expect(queries[0].params).toEqual([20]);
  });
});

describe('getUserById', () => {
  it('returns the user row', async () => {
    const { db, queries } = createRecordingDb([
      [tableRow(user, { id: 'u1', name: 'Ada', email: 'ada@example.com', emailVerified: true, image: null, role: 'admin', bio: null, phone: null, disabledAt: null, createdAt, updatedAt })],
    ]);
    await expect(getUserById(db, 'u1')).resolves.toMatchObject({ id: 'u1', role: 'admin' });
    expect(queries[0].sql).toContain('where "user"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['u1', 1]);
  });

  it('returns null when the user does not exist', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(getUserById(db, 'missing')).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('where "user"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['missing', 1]);
  });
});

describe('getUserByEmail', () => {
  it('looks up the user by unique email', async () => {
    const { db, queries } = createRecordingDb([
      [tableRow(user, { id: 'u1', name: 'Ada', email: 'ada@example.com', emailVerified: true, image: null, role: 'student', bio: null, phone: null, disabledAt: null, createdAt, updatedAt })],
    ]);
    await expect(getUserByEmail(db, 'ada@example.com')).resolves.toMatchObject({ id: 'u1' });
    expect(queries[0].sql).toContain('where "user"."email" = $1 limit $2');
    expect(queries[0].params).toEqual(['ada@example.com', 1]);
  });

  it('returns null when no user has that email', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(getUserByEmail(db, 'nobody@example.com')).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('where "user"."email" = $1 limit $2');
    expect(queries[0].params).toEqual(['nobody@example.com', 1]);
  });
});

describe('updateUserRole', () => {
  it('updates the role and fabricates both profile flags as false', async () => {
    const { db, queries } = createRecordingDb([
      [oneRow('u1', 'Ada', 'ada@example.com', 'admin', true, null, createdAt)],
    ]);
    const row = await updateUserRole(db, 'u1', 'admin');
    // Current behaviour: the returned flags are always false — no profile
    // lookup happens here (see repository test report, product finding 3).
    expect(row).toEqual({
      id: 'u1',
      name: 'Ada',
      email: 'ada@example.com',
      role: 'admin',
      emailVerified: true,
      disabledAt: null,
      createdAt,
      hasStudentProfile: false,
      hasFacultyProfile: false,
    });
    expect(queries[0].sql).toContain('update "user" set "role" = $1, "updated_at" = $2 where "user"."id" = $3');
    expect(queries[0].sql).toContain(
      'returning "id", "name", "email", "role", "email_verified", "disabled_at", "created_at"'
    );
    expect(queries[0].params[0]).toBe('admin');
    expect(String(queries[0].params[1])).toMatch(isoDate);
    expect(queries[0].params[2]).toBe('u1');
    expect(queries).toHaveLength(1);
  });

  it('returns null when the update matches no user', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(updateUserRole(db, 'missing', 'faculty')).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('update "user" set "role" = $1, "updated_at" = $2 where "user"."id" = $3');
    expect(queries[0].params[0]).toBe('faculty');
    expect(String(queries[0].params[1])).toMatch(isoDate);
    expect(queries[0].params[2]).toBe('missing');
  });
});
