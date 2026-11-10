// Repository tests for accounts: sessions, credentials, own-profile rows.
// The mock sits at the true external boundary — a recording Neon HTTP
// client — so real Drizzle builds the SQL/params and the repositories'
// result handling runs unchanged (see recordingClient.ts).

import { describe, expect, it } from 'vitest';
import { faculty, student, user } from '@campusos/db';
import {
  deleteSessionById,
  deleteSessionForUser,
  deleteSessionsForUser,
  deleteUserById,
  findSessionForUser,
  getProfileByUserId,
  insertUserWithCredential,
  isUserDisabled,
  listSessionsForUser,
  listSessionsForUserPage,
  setUserDisabled,
  updateFacultyProfileFields,
  updateStudentProfileFields,
  updateUserProfileFields,
  upsertCredentialPassword,
} from './accounts';
import { createRecordingDb, oneRow, tableRow } from './recordingClient';

const isoDate = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const createdAt = new Date('2026-01-01T00:00:00.000Z');
const updatedAt = new Date('2026-02-01T00:00:00.000Z');

describe('isUserDisabled', () => {
  it('returns true when the user has a disabledAt timestamp', async () => {
    const { db, queries } = createRecordingDb([[oneRow(new Date('2026-03-01T00:00:00.000Z'))]]);
    await expect(isUserDisabled(db, 'u1')).resolves.toBe(true);
    expect(queries[0].sql).toContain('select "disabled_at" from "user"');
    expect(queries[0].sql).toContain('where "user"."id" = $1');
    expect(queries[0].params).toEqual(['u1', 1]);
  });

  it('returns false when disabledAt is null', async () => {
    const { db, queries } = createRecordingDb([[oneRow(null)]]);
    await expect(isUserDisabled(db, 'u1')).resolves.toBe(false);
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('select "disabled_at" from "user"');
    expect(queries[0].sql).toContain('where "user"."id" = $1');
    expect(queries[0].params).toEqual(['u1', 1]);
  });

  it('returns false when no user row exists', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(isUserDisabled(db, 'missing')).resolves.toBe(false);
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('where "user"."id" = $1');
    expect(queries[0].params).toEqual(['missing', 1]);
  });
});

describe('setUserDisabled', () => {
  it('sets disabledAt to the current time and returns the projected row', async () => {
    const { db, queries } = createRecordingDb([
      [oneRow('u1', 'Ada', 'ada@example.com', 'admin', new Date('2026-03-01T00:00:00.000Z'))],
    ]);
    const row = await setUserDisabled(db, 'u1', true);
    expect(row).toEqual({
      id: 'u1',
      name: 'Ada',
      email: 'ada@example.com',
      role: 'admin',
      disabledAt: new Date('2026-03-01T00:00:00.000Z'),
    });
    expect(queries[0].sql).toContain('update "user" set "disabled_at" = $1, "updated_at" = $2');
    expect(queries[0].sql).toContain('where "user"."id" = $3');
    expect(queries[0].sql).toContain('returning "id", "name", "email", "role", "disabled_at"');
    expect(String(queries[0].params[0])).toMatch(isoDate);
    expect(String(queries[0].params[1])).toMatch(isoDate);
    expect(queries[0].params[2]).toBe('u1');
  });

  it('clears disabledAt to null when re-enabling', async () => {
    const { db, queries } = createRecordingDb([[oneRow('u1', 'Ada', 'ada@example.com', 'admin', null)]]);
    const row = await setUserDisabled(db, 'u1', false);
    expect(row?.disabledAt).toBeNull();
    expect(queries[0].params[0]).toBeNull();
    expect(String(queries[0].params[1])).toMatch(isoDate);
    expect(queries[0].params[2]).toBe('u1');
  });

  it('returns null when the update matches no user', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(setUserDisabled(db, 'missing', true)).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('update "user" set "disabled_at" = $1, "updated_at" = $2');
    expect(queries[0].sql).toContain('where "user"."id" = $3');
    expect(String(queries[0].params[0])).toMatch(isoDate);
    expect(queries[0].params[2]).toBe('missing');
  });
});

describe('listSessionsForUser', () => {
  it('returns unexpired sessions ordered by updatedAt desc', async () => {
    const created = new Date('2026-01-01T00:00:00.000Z');
    const updated = new Date('2026-02-01T00:00:00.000Z');
    const expires = new Date('2026-12-31T00:00:00.000Z');
    const { db, queries } = createRecordingDb([
      [
        oneRow('s1', 'tok-1', created, updated, expires, '127.0.0.1', 'vitest'),
        oneRow('s2', 'tok-2', created, updated, expires, null, null),
      ],
    ]);
    const rows = await listSessionsForUser(db, 'u1');
    expect(rows).toEqual([
      {
        id: 's1',
        token: 'tok-1',
        createdAt: created,
        updatedAt: updated,
        expiresAt: expires,
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
      },
      {
        id: 's2',
        token: 'tok-2',
        createdAt: created,
        updatedAt: updated,
        expiresAt: expires,
        ipAddress: null,
        userAgent: null,
      },
    ]);
    expect(queries[0].sql).toContain('from "session"');
    expect(queries[0].sql).toContain('where ("session"."user_id" = $1 and "session"."expires_at" > now())');
    expect(queries[0].sql).toContain('order by "session"."updated_at" desc');
    expect(queries[0].params).toEqual(['u1']);
  });

  it('returns an empty list when the user has no live sessions', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(listSessionsForUser(db, 'u1')).resolves.toEqual([]);
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('where ("session"."user_id" = $1 and "session"."expires_at" > now())');
    expect(queries[0].sql).toContain('order by "session"."updated_at" desc');
    expect(queries[0].params).toEqual(['u1']);
  });
});

describe('listSessionsForUserPage', () => {
  it('returns one bounded page of active sessions plus the total count', async () => {
    const created = new Date('2026-01-01T00:00:00.000Z');
    const updated = new Date('2026-02-01T00:00:00.000Z');
    const expires = new Date('2026-12-31T00:00:00.000Z');
    const { db, queries } = createRecordingDb([
      [oneRow('s3', 'tok-3', 'u1', created, updated, expires, null, null)],
      [oneRow('7')],
    ]);

    const result = await listSessionsForUserPage(db, 'u1', { limit: 10, offset: 20 });

    expect(result).toEqual({
      rows: [
        {
          id: 's3',
          token: 'tok-3',
          userId: 'u1',
          createdAt: created,
          updatedAt: updated,
          expiresAt: expires,
          ipAddress: null,
          userAgent: null,
        },
      ],
      total: 7,
    });
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('from "session"');
    expect(queries[0].sql).toContain('where ("session"."user_id" = $1 and "session"."expires_at" > $2)');
    expect(queries[0].sql).toContain('order by "session"."updated_at" desc');
    expect(queries[0].sql).toContain('limit $3');
    expect(queries[0].sql).toContain('offset $4');
    expect(queries[0].params).toEqual([
      'u1',
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      10,
      20,
    ]);
    expect(queries[1].sql).toContain('count(*)');
    expect(queries[1].sql).toContain('where ("session"."user_id" = $1 and "session"."expires_at" > $2)');
    expect(queries[1].params).toEqual([
      'u1',
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    ]);
  });

  it('returns an empty page when the target user has no active sessions', async () => {
    const { db } = createRecordingDb([[], [oneRow('0')]]);
    await expect(
      listSessionsForUserPage(db, 'u1', { limit: 20, offset: 0 })
    ).resolves.toEqual({ rows: [], total: 0 });
  });
});

describe('findSessionForUser', () => {
  it('returns the session scoped to both session id and user id', async () => {
    const expires = new Date('2026-12-31T00:00:00.000Z');
    const { db, queries } = createRecordingDb([
      [oneRow('s1', 'tok-1', createdAt, updatedAt, expires, null, null)],
    ]);
    const row = await findSessionForUser(db, 's1', 'u1');
    expect(row).toEqual({
      id: 's1',
      token: 'tok-1',
      createdAt,
      updatedAt,
      expiresAt: expires,
      ipAddress: null,
      userAgent: null,
    });
    expect(queries[0].sql).toContain('where ("session"."id" = $1 and "session"."user_id" = $2)');
    expect(queries[0].params).toEqual(['s1', 'u1', 1]);
  });

  it('returns null when the session does not belong to the user', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(findSessionForUser(db, 's1', 'other')).resolves.toBeNull();
    expect(queries[0].params.slice(0, 2)).toEqual(['s1', 'other']);
  });
});

describe('deleteSessionById', () => {
  it('deletes by primary key only', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await deleteSessionById(db, 's1');
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('delete from "session" where "session"."id" = $1');
    expect(queries[0].params).toEqual(['s1']);
  });
});

describe('deleteSessionForUser', () => {
  it('deletes by session id and user id and returns the deleted row', async () => {
    const expires = new Date('2026-12-31T00:00:00.000Z');
    const { db, queries } = createRecordingDb([
      [oneRow('s1', 'tok-1', 'u1', createdAt, updatedAt, expires, '127.0.0.1', 'vitest')],
    ]);

    const deleted = await deleteSessionForUser(db, 's1', 'u1');

    expect(deleted).toEqual({
      id: 's1',
      token: 'tok-1',
      userId: 'u1',
      createdAt,
      updatedAt,
      expiresAt: expires,
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
    });
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('delete from "session"');
    expect(queries[0].sql).toContain('where ("session"."id" = $1 and "session"."user_id" = $2)');
    expect(queries[0].sql).toContain('returning "id", "token", "user_id", "created_at", "updated_at", "expires_at", "ip_address", "user_agent"');
    expect(queries[0].params).toEqual(['s1', 'u1']);
  });

  it('returns null when no session matches both the id and user id', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(deleteSessionForUser(db, 's1', 'other')).resolves.toBeNull();
    expect(queries[0].params).toEqual(['s1', 'other']);
  });
});

describe('deleteSessionsForUser', () => {
  it('deletes every session row for the user', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await deleteSessionsForUser(db, 'u1');
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('delete from "session" where "session"."user_id" = $1');
    expect(queries[0].params).toEqual(['u1']);
  });
});

describe('upsertCredentialPassword', () => {
  it('updates the existing credential account and skips the insert', async () => {
    const { db, queries } = createRecordingDb([[oneRow('acc-1')]]);
    await upsertCredentialPassword(db, 'u1', 'hash-b');
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('update "account" set "password" = $1, "updated_at" = $2');
    expect(queries[0].sql).toContain('where ("account"."user_id" = $3 and "account"."provider_id" = $4)');
    expect(queries[0].sql).toContain('returning "id"');
    expect(queries[0].params).toEqual(['hash-b', expect.any(String), 'u1', 'credential']);
    expect(String(queries[0].params[1])).toMatch(isoDate);
  });

  it('inserts a credential account when the update matches nothing', async () => {
    const { db, queries } = createRecordingDb([[], []]);
    await upsertCredentialPassword(db, 'u1', 'hash-a');
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('update "account"');
    expect(queries[1].sql).toContain('insert into "account"');
    expect(queries[1].params).toEqual(['u1', 'credential', 'u1', 'hash-a']);
  });
});

describe('insertUserWithCredential', () => {
  it('inserts the user then the credential account and returns the created user', async () => {
    const { db, queries } = createRecordingDb([
      [
        tableRow(user, {
          id: 'u1',
          name: 'Ada',
          email: 'ada@example.com',
          emailVerified: true,
          role: 'faculty',
          createdAt,
          updatedAt,
        }),
      ],
      [],
    ]);
    const created = await insertUserWithCredential(db, {
      name: 'Ada',
      email: 'ada@example.com',
      role: 'faculty',
      hashedPassword: 'hash-x',
      emailVerified: true,
    });
    expect(created).toMatchObject({ id: 'u1', email: 'ada@example.com', role: 'faculty' });
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('insert into "user"');
    expect(queries[0].sql).toContain('returning "id", "name", "email", "email_verified"');
    // Provided insert values are bound in schema column order.
    expect(queries[0].params).toEqual(['Ada', 'ada@example.com', true, 'faculty']);
    expect(queries[1].sql).toContain('insert into "account"');
    expect(queries[1].params).toEqual(['u1', 'credential', 'u1', 'hash-x']);
  });

  it('defaults emailVerified to true when not supplied', async () => {
    const { db, queries } = createRecordingDb([
      [tableRow(user, { id: 'u2', name: 'Bo', email: 'bo@example.com', emailVerified: true, role: 'student', createdAt, updatedAt })],
      [],
    ]);
    await insertUserWithCredential(db, {
      name: 'Bo',
      email: 'bo@example.com',
      role: 'student',
      hashedPassword: 'hash-y',
    });
    expect(queries).toHaveLength(2);
    expect(queries[0].params).toEqual(['Bo', 'bo@example.com', true, 'student']);
    expect(queries[1].sql).toContain('insert into "account"');
    expect(queries[1].params).toEqual(['u2', 'credential', 'u2', 'hash-y']);
  });
});

describe('deleteUserById', () => {
  it('emits only the user delete statement', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await deleteUserById(db, 'u1');
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('delete from "user" where "user"."id" = $1');
    expect(queries[0].params).toEqual(['u1']);
  });
});

describe('getProfileByUserId', () => {
  const userCells = (role: string) => ['u1', 'Ada', 'ada@example.com', role, null, null, null, createdAt];
  const studentCells = [
    'st1',
    'REG-001',
    'Ada',
    'Lovelace',
    new Date('2000-05-06T00:00:00.000Z'),
    'ada@example.com',
    null,
    'c1',
    3,
    2024,
    'active',
  ];
  const facultyCells = ['fa1', 'STAFF-9', 'Ada', 'Lovelace', 'ada@example.com', null, 'CSE', 'active'];
  const noStudent = [null, null, null, null, null, null, null, null, null, null, null];
  const noFaculty = [null, null, null, null, null, null, null, null];

  it('assembles the student profile and resolves the program name', async () => {
    const { db, queries } = createRecordingDb([
      [[...userCells('student'), ...studentCells, ...noFaculty]],
      [['B.Tech']],
    ]);
    const row = await getProfileByUserId(db, 'u1');
    expect(row).toEqual({
      id: 'u1',
      name: 'Ada',
      email: 'ada@example.com',
      role: 'student',
      bio: null,
      phone: null,
      image: null,
      createdAt,
      student: {
        id: 'st1',
        registrationNumber: 'REG-001',
        firstName: 'Ada',
        lastName: 'Lovelace',
        dateOfBirth: new Date('2000-05-06T00:00:00.000Z'),
        email: 'ada@example.com',
        phone: null,
        programId: 'c1',
        currentSemester: 3,
        admissionYear: 2024,
        enrollmentStatus: 'active',
        programName: 'B.Tech',
      },
      faculty: null,
    });
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('left join "student" on "student"."user_id" = "user"."id"');
    expect(queries[0].sql).toContain('left join "faculty" on "faculty"."user_id" = "user"."id"');
    expect(queries[0].params).toEqual(['u1', 1]);
    expect(queries[1].sql).toContain('select "name" from "course" where "course"."id" = $1');
    expect(queries[1].params).toEqual(['c1', 1]);
  });

  it('skips the program lookup when the student has no programId', async () => {
    const noProgram = [...studentCells];
    noProgram[7] = null;
    const { db, queries } = createRecordingDb([[[...userCells('student'), ...noProgram, ...noFaculty]]]);
    const row = await getProfileByUserId(db, 'u1');
    expect(queries).toHaveLength(1);
    expect(row?.student).toMatchObject({ id: 'st1', programId: null, programName: null });
  });

  it('returns a faculty-only profile without the program lookup', async () => {
    const { db, queries } = createRecordingDb([[[...userCells('faculty'), ...noStudent, ...facultyCells]]]);
    const row = await getProfileByUserId(db, 'u1');
    expect(queries).toHaveLength(1);
    expect(row?.student).toBeNull();
    expect(row?.faculty).toEqual({
      id: 'fa1',
      staffId: 'STAFF-9',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      phone: null,
      department: 'CSE',
      employmentStatus: 'active',
    });
  });

  it('returns null when the user does not exist', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(getProfileByUserId(db, 'missing')).resolves.toBeNull();
    expect(queries).toHaveLength(1);
  });
});

describe('updateUserProfileFields', () => {
  it('updates the provided fields and returns the projection', async () => {
    const { db, queries } = createRecordingDb([[oneRow('u1', 'Ada L.', 'bio text', '555-0100')]]);
    const row = await updateUserProfileFields(db, 'u1', { name: 'Ada L.', bio: 'bio text', phone: '555-0100' });
    expect(row).toEqual({ id: 'u1', name: 'Ada L.', bio: 'bio text', phone: '555-0100' });
    expect(queries[0].sql).toContain('update "user" set "name" = $1, "bio" = $2, "phone" = $3, "updated_at" = $4');
    expect(queries[0].sql).toContain('where "user"."id" = $5');
    expect(queries[0].params[0]).toBe('Ada L.');
    expect(queries[0].params[2]).toBe('555-0100');
    expect(String(queries[0].params[3])).toMatch(isoDate);
    expect(queries[0].params[4]).toBe('u1');
  });

  it('binds only the fields present in the patch', async () => {
    const { db, queries } = createRecordingDb([[oneRow('u1', 'Ada L.', null, null)]]);
    await updateUserProfileFields(db, 'u1', { name: 'Ada L.' });
    expect(queries[0].sql).toContain('update "user" set "name" = $1, "updated_at" = $2');
    expect(queries[0].params).toEqual(['Ada L.', expect.any(String), 'u1']);
  });

  it('rejects an empty patch without issuing a query', async () => {
    const { db, queries } = createRecordingDb([]);
    await expect(updateUserProfileFields(db, 'u1', {})).rejects.toThrow('No values to set');
    expect(queries).toHaveLength(0);
  });

  it('returns null when the update matches no user', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(updateUserProfileFields(db, 'missing', { name: 'X' })).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('update "user" set "name" = $1, "updated_at" = $2 where "user"."id" = $3');
    expect(queries[0].params[0]).toBe('X');
    expect(queries[0].params[2]).toBe('missing');
  });
});

describe('updateStudentProfileFields', () => {
  it('updates name fields and returns the full student row', async () => {
    const dob = new Date('2000-05-06T00:00:00.000Z');
    const { db, queries } = createRecordingDb([
      [
        tableRow(student, {
          id: 'st1',
          userId: 'u1',
          registrationNumber: 'REG-001',
          firstName: 'Ada',
          lastName: 'Lovelace',
          dateOfBirth: dob,
          email: 'ada@example.com',
          phone: '555-0100',
          programId: 'c1',
          currentSemester: 3,
          admissionYear: 2024,
          enrollmentStatus: 'active',
          createdAt,
          updatedAt,
        }),
      ],
    ]);
    const row = await updateStudentProfileFields(db, 'st1', { firstName: 'Ada', lastName: 'Lovelace' });
    expect(row).toMatchObject({ id: 'st1', firstName: 'Ada', lastName: 'Lovelace', enrollmentStatus: 'active' });
    expect(queries[0].sql).toContain(
      'update "student" set "first_name" = $1, "last_name" = $2, "updated_at" = $3 where "student"."id" = $4'
    );
    expect(queries[0].params.slice(0, 2)).toEqual(['Ada', 'Lovelace']);
    expect(queries[0].params[3]).toBe('st1');
  });

  it('binds an explicit null phone', async () => {
    const { db, queries } = createRecordingDb([
      [tableRow(student, { id: 'st1', userId: 'u1', registrationNumber: 'REG-001', firstName: 'A', lastName: 'L', email: 'a@x.y', createdAt, updatedAt })],
    ]);
    const row = await updateStudentProfileFields(db, 'st1', { phone: null });
    expect(queries[0].sql).toContain('set "phone" = $1, "updated_at" = $2');
    expect(queries[0].params[0]).toBeNull();
    expect(row?.phone).toBeNull();
  });

  it('returns null when the update matches no student', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(updateStudentProfileFields(db, 'missing', { firstName: 'X' })).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('update "student" set "first_name" = $1, "updated_at" = $2 where "student"."id" = $3');
    expect(queries[0].params[0]).toBe('X');
    expect(queries[0].params[2]).toBe('missing');
  });
});

describe('updateFacultyProfileFields', () => {
  it('updates name fields and returns the full faculty row', async () => {
    const { db, queries } = createRecordingDb([
      [
        tableRow(faculty, {
          id: 'fa1',
          userId: 'u1',
          staffId: 'STAFF-9',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
          phone: null,
          department: 'CSE',
          employmentStatus: 'active',
          createdAt,
          updatedAt,
        }),
      ],
    ]);
    const row = await updateFacultyProfileFields(db, 'fa1', { firstName: 'Ada', lastName: 'Lovelace' });
    expect(row).toMatchObject({ id: 'fa1', staffId: 'STAFF-9', employmentStatus: 'active' });
    expect(queries[0].sql).toContain(
      'update "faculty" set "first_name" = $1, "last_name" = $2, "updated_at" = $3 where "faculty"."id" = $4'
    );
    expect(queries[0].params[3]).toBe('fa1');
  });

  it('returns null when the update matches no faculty member', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(updateFacultyProfileFields(db, 'missing', { firstName: 'X' })).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('update "faculty" set "first_name" = $1, "updated_at" = $2 where "faculty"."id" = $3');
    expect(queries[0].params[0]).toBe('X');
    expect(queries[0].params[2]).toBe('missing');
  });
});
