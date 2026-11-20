// Unit tests for role/resource scope helpers (spec.md sections 3/12).
// The mock sits at the true external boundary — a recording Neon HTTP
// client — so the real Drizzle query builder constructs the SQL and
// parameters and the helpers' result handling runs unchanged. The
// NeonQueryFunction cast is a narrow boundary adapter: the real client's
// branded promise type cannot be produced without a live connection.

import { describe, expect, it } from 'vitest';
import type { NeonQueryFunction } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import * as schema from '@campusos/db';
import type { Database } from '../db/client';
import {
  assertFacultyAssigned,
  facultyIdForUser,
  requireFacultyIdForUser,
  requireStudentIdForUser,
  studentCohortForUser,
  studentIdForUser,
  subjectIdsForFaculty,
} from './scope';

interface RecordedQuery {
  sql: string;
  params: unknown[];
}

/** Real drizzle db whose queries are recorded and answered with `rows`. */
function recordingDb(rows: unknown[][]): { db: Database; queries: RecordedQuery[] } {
  const queries: RecordedQuery[] = [];
  const client = (async (sql: string, params: unknown[]) => {
    queries.push({ sql, params });
    return { rows };
  }) as unknown as NeonQueryFunction<false, false>;
  const db = drizzle(client, { schema });
  return { db, queries };
}

describe('studentIdForUser', () => {
  it('returns the linked student profile id', async () => {
    const { db, queries } = recordingDb([['stu-1']]);
    await expect(studentIdForUser(db, 'user-42')).resolves.toBe('stu-1');
    expect(queries).toHaveLength(1);
  });

  it('queries the student table with the expected user id', async () => {
    const { db, queries } = recordingDb([['stu-1']]);
    await studentIdForUser(db, 'user-42');
    expect(queries[0].sql).toContain('from "student"');
    expect(queries[0].sql).toContain('"user_id" = $1');
    expect(queries[0].params[0]).toBe('user-42');
  });

  it('returns null when the user has no student profile', async () => {
    const { db } = recordingDb([]);
    await expect(studentIdForUser(db, 'user-42')).resolves.toBeNull();
  });
});

describe('requireStudentIdForUser', () => {
  it('returns the student profile id when present', async () => {
    const { db } = recordingDb([['stu-9']]);
    await expect(requireStudentIdForUser(db, 'user-42')).resolves.toBe('stu-9');
  });

  it('throws a 404 NOT_FOUND AppError when the profile is missing', async () => {
    const { db } = recordingDb([]);
    await expect(requireStudentIdForUser(db, 'user-42')).rejects.toMatchObject({
      name: 'AppError',
      code: 'NOT_FOUND',
      status: 404,
      message: 'Student profile for this account not found',
    });
  });
});

describe('facultyIdForUser', () => {
  it('returns the linked faculty profile id', async () => {
    const { db, queries } = recordingDb([['fac-1']]);
    await expect(facultyIdForUser(db, 'user-77')).resolves.toBe('fac-1');
    expect(queries).toHaveLength(1);
  });

  it('queries the faculty table with the expected user id', async () => {
    const { db, queries } = recordingDb([['fac-1']]);
    await facultyIdForUser(db, 'user-77');
    expect(queries[0].sql).toContain('from "faculty"');
    expect(queries[0].sql).toContain('"user_id" = $1');
    expect(queries[0].params[0]).toBe('user-77');
  });

  it('returns null when the user has no faculty profile', async () => {
    const { db } = recordingDb([]);
    await expect(facultyIdForUser(db, 'user-77')).resolves.toBeNull();
  });
});

describe('requireFacultyIdForUser', () => {
  it('returns the faculty profile id when present', async () => {
    const { db } = recordingDb([['fac-9']]);
    await expect(requireFacultyIdForUser(db, 'user-77')).resolves.toBe('fac-9');
  });

  it('throws a 404 NOT_FOUND AppError when the profile is missing', async () => {
    const { db } = recordingDb([]);
    await expect(requireFacultyIdForUser(db, 'user-77')).rejects.toMatchObject({
      name: 'AppError',
      code: 'NOT_FOUND',
      status: 404,
      message: 'Faculty profile for this account not found',
    });
  });
});

describe('studentCohortForUser', () => {
  it('returns the program and semester of the linked student profile', async () => {
    const { db, queries } = recordingDb([['prog-1', 3]]);
    await expect(studentCohortForUser(db, 'user-42')).resolves.toEqual({
      programId: 'prog-1',
      currentSemester: 3,
    });
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('from "student"');
    expect(queries[0].sql).toContain('"user_id" = $1');
    expect(queries[0].params[0]).toBe('user-42');
  });

  it('returns null when the user has no student profile', async () => {
    const { db } = recordingDb([]);
    await expect(studentCohortForUser(db, 'user-42')).resolves.toBeNull();
  });

  it('returns null when the profile has no program', async () => {
    const { db } = recordingDb([[null, 3]]);
    await expect(studentCohortForUser(db, 'user-42')).resolves.toBeNull();
  });

  it('returns null when the profile has no semester', async () => {
    const { db } = recordingDb([['prog-1', null]]);
    await expect(studentCohortForUser(db, 'user-42')).resolves.toBeNull();
  });

  it('returns null for a semester below the first one', async () => {
    const { db } = recordingDb([['prog-1', 0]]);
    await expect(studentCohortForUser(db, 'user-42')).resolves.toBeNull();
  });

  it('returns null for a fractional semester', async () => {
    const { db } = recordingDb([['prog-1', 1.5]]);
    await expect(studentCohortForUser(db, 'user-42')).resolves.toBeNull();
  });
});

describe('subjectIdsForFaculty', () => {
  it('returns the subject ids the faculty member is assigned to', async () => {
    const { db, queries } = recordingDb([['subj-1'], ['subj-2']]);
    await expect(subjectIdsForFaculty(db, 'fac-1')).resolves.toEqual(['subj-1', 'subj-2']);
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('from "faculty_subject"');
    expect(queries[0].params[0]).toBe('fac-1');
  });

  it('returns an empty list when the faculty member has no assignments', async () => {
    const { db } = recordingDb([]);
    await expect(subjectIdsForFaculty(db, 'fac-1')).resolves.toEqual([]);
  });
});

describe('assertFacultyAssigned', () => {
  it('resolves when the faculty/subject assignment exists', async () => {
    const { db, queries } = recordingDb([['fs-1']]);
    await expect(assertFacultyAssigned(db, 'fac-1', 'subj-1')).resolves.toBeUndefined();
    expect(queries).toHaveLength(1);
  });

  it('queries with both the faculty id and the subject id', async () => {
    const { db, queries } = recordingDb([['fs-1']]);
    await assertFacultyAssigned(db, 'fac-1', 'subj-1');
    expect(queries[0].sql).toContain('from "faculty_subject"');
    expect(queries[0].sql).toContain('"faculty_id" = $1');
    expect(queries[0].sql).toContain('"subject_id" = $2');
    expect(queries[0].params[0]).toBe('fac-1');
    expect(queries[0].params[1]).toBe('subj-1');
  });

  it('throws a 403 FORBIDDEN AppError when no assignment row exists', async () => {
    const { db } = recordingDb([]);
    await expect(assertFacultyAssigned(db, 'fac-1', 'subj-1')).rejects.toMatchObject({
      name: 'AppError',
      code: 'FORBIDDEN',
      status: 403,
      message: 'Not assigned to this subject',
    });
  });

  it('rejects an empty query result even when other rows could exist', async () => {
    // Same empty-result path with a different pair — the check is on the
    // exact faculty/subject combination, not on table emptiness.
    const { db, queries } = recordingDb([]);
    await expect(assertFacultyAssigned(db, 'fac-2', 'subj-2')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
    });
    expect(queries[0].params.slice(0, 2)).toEqual(['fac-2', 'subj-2']);
  });
});
