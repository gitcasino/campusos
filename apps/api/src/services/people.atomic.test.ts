import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { student } from '@campusos/db';
import * as accountsRepo from '../repositories/accounts';
import type { ProfileRow } from '../repositories/accounts';
import {
  createNeonFetchDb,
  neonBatchResponse,
  neonErrorResponse,
  neonResponse,
  neonResult,
  restoreNeonFetch,
  tableFields,
  type NeonFetchStub,
} from '../test/neonFetch';
import { tableRow } from '../repositories/recordingClient';
import * as peopleRepo from '../repositories/people';
import {
  updateFaculty,
  updateOwnProfile,
  updateStudent,
  type AuthCtx,
} from './people';

vi.mock('../repositories/accounts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../repositories/accounts')>();
  return { ...actual, getProfileByUserId: vi.fn() };
});

vi.mock('../repositories/people', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../repositories/people')>();
  return { ...actual, getStudentById: vi.fn() };
});

const USER_ID = '11111111-1111-4111-8111-111111111111';
const STUDENT_ID = '22222222-2222-4222-8222-222222222222';
const FACULTY_ID = '33333333-3333-4333-8333-333333333333';
const CREATED_AT = '2026-01-01T00:00:00.000Z';

function studentProfile(): ProfileRow {
  return {
    id: USER_ID,
    name: 'Ada Lovelace',
    email: 'ada@x.com',
    role: 'student',
    bio: null,
    phone: null,
    image: null,
    createdAt: new Date(CREATED_AT),
    student: {
      id: STUDENT_ID,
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
  };
}

function facultyProfile(): ProfileRow {
  return {
    id: USER_ID,
    name: 'Grace Hopper',
    email: 'grace@x.com',
    role: 'faculty',
    bio: null,
    phone: null,
    image: null,
    createdAt: new Date(CREATED_AT),
    student: null,
    faculty: {
      id: FACULTY_ID,
      staffId: 'STF-1',
      firstName: 'Grace',
      lastName: 'Hopper',
      email: 'grace@x.com',
      phone: null,
      department: 'CS',
      employmentStatus: 'active',
    },
  };
}

describe('atomic profile writes', () => {
  let stub: NeonFetchStub | undefined;

  beforeEach(() => {
    vi.mocked(accountsRepo.getProfileByUserId).mockReset();
    vi.mocked(peopleRepo.getStudentById).mockReset();
  });

  afterEach(() => {
    if (stub) restoreNeonFetch(stub);
    stub = undefined;
  });

  describe('updateOwnProfile', () => {
    it('writes the account row, the student row and the audit event in one batch request', async () => {
      vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(studentProfile());
      stub = createNeonFetchDb([
        () => neonBatchResponse([neonResult([], []), neonResult([], []), neonResult([], [])]),
        () => neonResponse(neonResult([], [])),
      ]);
      const ctx: AuthCtx = { db: stub.db, actorUserId: USER_ID, requestId: 'req-1' };

      await updateOwnProfile(ctx, USER_ID, {
        firstName: 'Ada',
        bio: '  hello  ',
        phone: '999',
        dateOfBirth: '2000-01-02',
      });

      expect(stub.batches).toHaveLength(1);
      const queries = stub.batches[0].body.queries ?? [];
      expect(queries).toHaveLength(3);
      expect(queries[0].query).toContain('update "user"');
      expect(queries[0].query).toContain('where "user"."id" = $4');
      // The phone belongs to the student row, the display name and the bio
      // to the account row.
      expect(queries[0].params.slice(0, 2)).toEqual(['Ada Lovelace', 'hello']);
      expect(queries[0].params[3]).toBe(USER_ID);
      expect(queries[1].query).toContain('update "student"');
      // Drizzle emits the set columns in the table's column order:
      // first_name, last_name, date_of_birth, phone.
      expect(queries[1].params.slice(0, 4)).toEqual([
        'Ada',
        'Lovelace',
        '2000-01-02T00:00:00.000Z',
        '999',
      ]);
      expect(queries[1].params[5]).toBe(STUDENT_ID);
      expect(queries[2].query).toContain('insert into "audit_event"');
      expect(queries[2].query).toContain(
        'exists (select 1 from "user" where "user"."id" ='
      );
      expect(queries[2].query).toContain(
        'exists (select 1 from "student" where "student"."id" ='
      );
      expect(stub.statements).toHaveLength(0);
    });

    it('writes the faculty row in the same batch for a faculty profile', async () => {
      vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(facultyProfile());
      stub = createNeonFetchDb([
        () => neonBatchResponse([neonResult([], []), neonResult([], []), neonResult([], [])]),
        () => neonResponse(neonResult([], [])),
      ]);
      const ctx: AuthCtx = { db: stub.db, actorUserId: USER_ID, requestId: 'req-1' };

      await updateOwnProfile(ctx, USER_ID, { lastName: 'Hopper' });

      const queries = stub.batches[0].body.queries ?? [];
      expect(queries).toHaveLength(3);
      expect(queries[0].query).toContain('update "user"');
      expect(queries[1].query).toContain('update "faculty"');
      expect(queries[1].params.slice(0, 2)).toEqual(['Grace', 'Hopper']);
      expect(queries[1].params[3]).toBe(FACULTY_ID);
      expect(queries[2].query).toContain('insert into "audit_event"');
    });

    it('rejects an inapplicable date of birth before the first write', async () => {
      vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(facultyProfile());
      stub = createNeonFetchDb([]);
      const ctx: AuthCtx = { db: stub.db, actorUserId: USER_ID, requestId: 'req-1' };

      await expect(
        updateOwnProfile(ctx, USER_ID, { firstName: 'Grace', dateOfBirth: '2000-01-01' })
      ).rejects.toMatchObject({
        code: 'NOT_APPLICABLE',
        status: 422,
        message: 'Date of birth is only stored on student profiles',
      });

      expect(stub.requests).toHaveLength(0);
    });

    it('leaves nothing behind when the batch is rejected', async () => {
      vi.mocked(accountsRepo.getProfileByUserId).mockResolvedValue(studentProfile());
      stub = createNeonFetchDb([
        () => neonErrorResponse('duplicate key value violates unique constraint', '23505'),
      ]);
      const ctx: AuthCtx = { db: stub.db, actorUserId: USER_ID, requestId: 'req-1' };

      await expect(
        updateOwnProfile(ctx, USER_ID, { firstName: 'Ada', phone: '999' })
      ).rejects.toThrow();

      // Only the batch request was sent: no audit event, no compensating
      // delete, no follow-up write.
      expect(stub.requests).toHaveLength(1);
      expect(stub.batches).toHaveLength(1);
      expect(stub.statements).toHaveLength(0);
      expect(JSON.stringify(stub.requests)).not.toContain('delete');
    });
  });

  describe('audited student and faculty updates', () => {
    it('writes the student row and its audit in one batch', async () => {
      vi.mocked(peopleRepo.getStudentById).mockResolvedValue({
        student: { id: STUDENT_ID, enrollmentStatus: 'active' },
        programName: null,
      } as never);
      stub = createNeonFetchDb([
        () => neonBatchResponse([
          neonResult(tableFields(student), [
            tableRow(student, { id: STUDENT_ID, firstName: 'Ada', enrollmentStatus: 'active' }),
          ]),
          neonResult([], []),
        ]),
      ]);
      const ctx: AuthCtx = { db: stub.db, actorUserId: USER_ID, requestId: 'req-1' };

      const updated = await updateStudent(ctx, STUDENT_ID, { firstName: 'Ada' });

      expect(stub.batches).toHaveLength(1);
      const queries = stub.batches[0].body.queries ?? [];
      expect(queries).toHaveLength(2);
      expect(queries[0].query).toContain('update "student"');
      expect(queries[1].query).toContain('insert into "audit_event"');
      expect(queries[1].query).toContain('exists (select 1 from "student" where "student"."id" =');
      expect(updated).toMatchObject({ id: STUDENT_ID, firstName: 'Ada' });
      expect(stub.statements).toHaveLength(0);
    });

    it('rolls the student update back when its audit statement fails', async () => {
      vi.mocked(peopleRepo.getStudentById).mockResolvedValue({
        student: { id: STUDENT_ID, enrollmentStatus: 'active' },
        programName: null,
      } as never);
      stub = createNeonFetchDb([
        () => neonErrorResponse('audit insert failed', '23505'),
      ]);
      const ctx: AuthCtx = { db: stub.db, actorUserId: USER_ID, requestId: 'req-1' };

      await expect(updateStudent(ctx, STUDENT_ID, { firstName: 'Ada' })).rejects.toThrow();

      expect(stub.requests).toHaveLength(1);
      expect(stub.batches).toHaveLength(1);
      const queries = stub.batches[0].body.queries ?? [];
      expect(queries).toHaveLength(2);
      expect(queries[0].query).toContain('update "student"');
      expect(queries[1].query).toContain('insert into "audit_event"');
      expect(stub.statements).toHaveLength(0);
    });

    it('leaves no audit when the faculty update is rejected', async () => {
      stub = createNeonFetchDb([
        () => neonErrorResponse('faculty update failed', '23505'),
      ]);
      const ctx: AuthCtx = { db: stub.db, actorUserId: USER_ID, requestId: 'req-1' };

      await expect(updateFaculty(ctx, FACULTY_ID, { department: 'CS' })).rejects.toThrow();

      expect(stub.requests).toHaveLength(1);
      expect(stub.batches).toHaveLength(1);
      const queries = stub.batches[0].body.queries ?? [];
      expect(queries).toHaveLength(2);
      expect(queries[0].query).toContain('update "faculty"');
      expect(queries[1].query).toContain('insert into "audit_event"');
      expect(stub.statements).toHaveLength(0);
    });
  });
});
