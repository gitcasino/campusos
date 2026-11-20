// Repository tests for accounts: reads, sessions, own-profile rows.
// The mock sits at the true external boundary — a recording Neon HTTP
// client — so real Drizzle builds the SQL/params and the repositories'
// result handling runs unchanged (see recordingClient.ts).

import { describe, expect, it } from 'vitest';
import {
  deleteSessionById,
  deleteSessionForUser,
  facultyProfileUpdateStatement,
  findSessionForUser,
  getProfileByUserId,
  isUserDisabled,
  listSessionsForUser,
  listSessionsForUserPage,
  studentProfileUpdateStatement,
  userProfileUpdateStatement,
} from './accounts';
import { createRecordingDb, oneRow } from './recordingClient';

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

describe('userProfileUpdateStatement', () => {
  it('updates the provided fields', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await userProfileUpdateStatement(db, 'u1', { name: 'Ada L.', bio: 'bio text', phone: '555-0100' });
    expect(queries[0].sql).toContain('update "user" set "name" = $1, "bio" = $2, "phone" = $3, "updated_at" = $4');
    expect(queries[0].sql).toContain('where "user"."id" = $5');
    expect(queries[0].params[0]).toBe('Ada L.');
    expect(queries[0].params[2]).toBe('555-0100');
    expect(String(queries[0].params[3])).toMatch(isoDate);
    expect(queries[0].params[4]).toBe('u1');
  });

  it('binds only the fields present in the patch', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await userProfileUpdateStatement(db, 'u1', { name: 'Ada L.' });
    expect(queries[0].sql).toContain('update "user" set "name" = $1, "updated_at" = $2');
    expect(queries[0].params).toEqual(['Ada L.', expect.any(String), 'u1']);
  });

  it('rejects an empty patch without issuing a query', async () => {
    const { db, queries } = createRecordingDb([]);
    expect(() => userProfileUpdateStatement(db, 'u1', {})).toThrow('No values to set');
    expect(queries).toHaveLength(0);
  });
});

describe('studentProfileUpdateStatement', () => {
  it('updates name fields', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await studentProfileUpdateStatement(db, 'st1', { firstName: 'Ada', lastName: 'Lovelace' });
    expect(queries[0].sql).toContain(
      'update "student" set "first_name" = $1, "last_name" = $2, "updated_at" = $3 where "student"."id" = $4'
    );
    expect(queries[0].params.slice(0, 2)).toEqual(['Ada', 'Lovelace']);
    expect(queries[0].params[3]).toBe('st1');
  });

  it('binds an explicit null phone', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await studentProfileUpdateStatement(db, 'st1', { phone: null });
    expect(queries[0].sql).toContain('set "phone" = $1, "updated_at" = $2');
    expect(queries[0].params[0]).toBeNull();
  });

  it('binds a cleared date of birth', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await studentProfileUpdateStatement(db, 'st1', { dateOfBirth: null });
    expect(queries[0].sql).toContain('set "date_of_birth" = $1, "updated_at" = $2');
    expect(queries[0].params[0]).toBeNull();
  });
});

describe('facultyProfileUpdateStatement', () => {
  it('updates name fields', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await facultyProfileUpdateStatement(db, 'fa1', { firstName: 'Ada', lastName: 'Lovelace' });
    expect(queries[0].sql).toContain(
      'update "faculty" set "first_name" = $1, "last_name" = $2, "updated_at" = $3 where "faculty"."id" = $4'
    );
    expect(queries[0].params[3]).toBe('fa1');
  });

  it('binds an explicit null phone', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await facultyProfileUpdateStatement(db, 'fa1', { phone: null });
    expect(queries[0].sql).toContain('set "phone" = $1, "updated_at" = $2');
    expect(queries[0].params[0]).toBeNull();
  });
});
