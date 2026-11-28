import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { examEntry, feeRecord, result, timetableEntry } from '@campusos/db';
import { createSession, postgresUrl, withSessions, type LocalSession } from './db';
import { seedBase, type BaseFixture } from './fixtures';

type TimetableInsert = typeof timetableEntry.$inferInsert;
type ExamInsert = typeof examEntry.$inferInsert;
type ResultInsert = typeof result.$inferInsert;
type FeeInsert = typeof feeRecord.$inferInsert;

let session: LocalSession | undefined;
let fixture: BaseFixture | undefined;

function errorCode(reason: unknown): string | undefined {
  if (typeof reason !== 'object' || reason === null) return undefined;
  if ('cause' in reason) return errorCode((reason as { cause: unknown }).cause);
  return 'code' in reason ? String((reason as { code: unknown }).code) : undefined;
}

async function expectPostgresError(promise: Promise<unknown>, code: string) {
  let failed = false;
  try {
    await promise;
  } catch (error) {
    failed = true;
    expect(errorCode(error)).toBe(code);
  }
  expect(failed).toBe(true);
}

function rejected(results: readonly PromiseSettledResult<unknown>[]) {
  return results.filter((item): item is PromiseRejectedResult => item.status === 'rejected');
}

function fulfilled(results: readonly PromiseSettledResult<unknown>[]) {
  return results.filter((item): item is PromiseFulfilledResult<unknown> => item.status === 'fulfilled');
}

function timetableValues(overrides: Partial<TimetableInsert> = {}): TimetableInsert {
  return {
    courseId: fixture!.courseId,
    semester: fixture!.semester,
    subjectId: fixture!.subjectId,
    facultyId: fixture!.facultyId,
    weekday: 'monday',
    startTime: '09:00',
    endTime: '10:00',
    room: `Room-${randomUUID()}`,
    academicTerm: fixture!.academicTerm,
    section: `Section-${randomUUID()}`,
    ...overrides,
  };
}

function examValues(overrides: Partial<ExamInsert> = {}): ExamInsert {
  return {
    courseId: fixture!.courseId,
    semester: fixture!.semester,
    subjectId: fixture!.subjectId,
    examDate: '2026-12-01',
    startTime: '09:00',
    endTime: '10:00',
    venue: `Venue-${randomUUID()}`,
    academicTerm: fixture!.academicTerm,
    publicationState: 'draft',
    ...overrides,
  };
}

function resultValues(overrides: Partial<ResultInsert> = {}): ResultInsert {
  return {
    studentId: fixture!.studentId,
    subjectId: fixture!.subjectId,
    academicTerm: fixture!.academicTerm,
    assessmentType: 'quiz',
    marksObtained: '80.00',
    maxMarks: '100.00',
    ...overrides,
  };
}

function feeValues(overrides: Partial<FeeInsert> = {}): FeeInsert {
  return {
    studentId: fixture!.studentId,
    feeType: 'Tuition',
    academicTerm: fixture!.academicTerm,
    amountDue: '1000.00',
    dueDate: '2026-12-01',
    paymentReference: `REF-${randomUUID()}`,
    ...overrides,
  };
}

beforeAll(() => {
  process.env.DATABASE_URL = postgresUrl();
  session = createSession();
});

afterAll(async () => {
  await session?.close();
});

beforeEach(async () => {
  fixture = await seedBase(session!.db);
});

describe('database integrity constraints at the PostgreSQL boundary', () => {
  it('rejects duplicate result business keys even when the service guard is bypassed', async () => {
    await session!.db.insert(result).values(resultValues());

    await expectPostgresError(
      session!.db.insert(result).values(resultValues({ academicTerm: `${fixture!.academicTerm}-other` })),
      '23505',
    );

    const rows = await session!.db
      .select({ count: sql<number>`count(*)::int` })
      .from(result)
      .where(and(
        eq(result.studentId, fixture!.studentId),
        eq(result.subjectId, fixture!.subjectId),
        eq(result.academicTerm, fixture!.academicTerm),
      ));
    expect(rows[0]?.count).toBe(1);
  });

  it('rejects duplicate fee business keys with different payment references', async () => {
    await session!.db.insert(feeRecord).values(feeValues());

    await expectPostgresError(
      session!.db.insert(feeRecord).values(feeValues({ paymentReference: `REF-${randomUUID()}` })),
      '23505',
    );

    const rows = await session!.db
      .select({ count: sql<number>`count(*)::int` })
      .from(feeRecord)
      .where(and(
        eq(feeRecord.studentId, fixture!.studentId),
        eq(feeRecord.feeType, 'Tuition'),
        eq(feeRecord.academicTerm, fixture!.academicTerm),
      ));
    expect(rows[0]?.count).toBe(1);
  });

  it('rejects overlapping faculty timetable entries', async () => {
    await session!.db.insert(timetableEntry).values(timetableValues({
      room: 'Room Faculty',
      section: 'Faculty A',
    }));

    await expectPostgresError(session!.db.insert(timetableEntry).values(timetableValues({
      subjectId: fixture!.secondSubjectId,
      startTime: '09:30',
      endTime: '10:30',
      room: 'Room Faculty Other',
      section: 'Faculty B',
    })), '23P01');
  });

  it('rejects overlapping room timetable entries', async () => {
    await session!.db.insert(timetableEntry).values(timetableValues({
      room: 'Shared Room',
      section: 'Room A',
    }));

    await expectPostgresError(session!.db.insert(timetableEntry).values(timetableValues({
      facultyId: fixture!.secondFacultyId,
      startTime: '09:30',
      endTime: '10:30',
      room: 'Shared Room',
      section: 'Room B',
    })), '23P01');
  });

  it('rejects overlapping cohort timetable entries for both null and named sections', async () => {
    await session!.db.insert(timetableEntry).values(timetableValues({
      facultyId: fixture!.facultyId,
      room: 'Room Null',
      section: null,
    }));

    await expectPostgresError(session!.db.insert(timetableEntry).values(timetableValues({
      facultyId: fixture!.secondFacultyId,
      startTime: '09:30',
      endTime: '10:30',
      room: 'Room Null Other',
      section: null,
    })), '23P01');

    await session!.db.insert(timetableEntry).values(timetableValues({
      weekday: 'tuesday',
      facultyId: fixture!.facultyId,
      room: 'Room Named',
      section: 'Named A',
    }));

    await expectPostgresError(session!.db.insert(timetableEntry).values(timetableValues({
      weekday: 'tuesday',
      facultyId: fixture!.secondFacultyId,
      startTime: '09:30',
      endTime: '10:30',
      room: 'Room Named Other',
      section: 'Named A',
    })), '23P01');

    await expect(session!.db.insert(timetableEntry).values(timetableValues({
      weekday: 'wednesday',
      facultyId: fixture!.secondFacultyId,
      startTime: '09:30',
      endTime: '10:30',
      room: 'Room Null Named',
      section: 'Named B',
    }))).resolves.toBeDefined();
  });

  it('allows adjacent timetable entries at the shared boundary', async () => {
    await session!.db.insert(timetableEntry).values(timetableValues({
      room: 'Boundary Room',
      section: 'Boundary A',
      endTime: '10:00',
    }));

    await expect(session!.db.insert(timetableEntry).values(timetableValues({
      room: 'Boundary Room Other',
      section: 'Boundary B',
      startTime: '10:00',
      endTime: '11:00',
    }))).resolves.toBeDefined();
  });

  it('rejects overlapping published exams but permits drafts and adjacent published exams', async () => {
    const published = await session!.db.insert(examEntry).values(examValues({
      publicationState: 'published',
    })).returning();

    await expectPostgresError(session!.db.insert(examEntry).values(examValues({
      subjectId: fixture!.secondSubjectId,
      startTime: '09:30',
      endTime: '10:30',
      publicationState: 'published',
    })), '23P01');

    await expect(session!.db.insert(examEntry).values(examValues({
      subjectId: fixture!.secondSubjectId,
      startTime: '09:30',
      endTime: '10:30',
      publicationState: 'draft',
    }))).resolves.toBeDefined();

    await expect(session!.db.insert(examEntry).values(examValues({
      subjectId: fixture!.secondSubjectId,
      startTime: '10:00',
      endTime: '11:00',
      publicationState: 'published',
    }))).resolves.toBeDefined();

    const draft = await session!.db.insert(examEntry).values(examValues({
      subjectId: fixture!.secondSubjectId,
      startTime: '09:30',
      endTime: '10:30',
    })).returning();

    await expectPostgresError(session!.db
      .update(examEntry)
      .set({ publicationState: 'published' })
      .where(eq(examEntry.id, draft[0]!.id)), '23P01');

    const after = await session!.db
      .select()
      .from(examEntry)
      .where(eq(examEntry.id, published[0]!.id))
      .limit(1);
    expect(after[0]?.publicationState).toBe('published');
  });
});

describe('database integrity constraints under concurrent writes', () => {
  it('allows only one of two concurrent duplicate result inserts', async () => {
    await withSessions(2, async ([left, right]) => {
      const values = resultValues();
      const outcomes = await Promise.allSettled([
        left.db.insert(result).values(values),
        right.db.insert(result).values(values),
      ]);

      expect(fulfilled(outcomes)).toHaveLength(1);
      expect(rejected(outcomes)).toHaveLength(1);
      expect(errorCode(rejected(outcomes)[0]!.reason)).toBe('23505');
    });
  });

  it('allows only one of two concurrent overlapping faculty timetable inserts', async () => {
    await withSessions(2, async ([left, right]) => {
      const outcomes = await Promise.allSettled([
        left.db.insert(timetableEntry).values(timetableValues({
          room: 'Concurrent Room A',
          section: 'Concurrent Section A',
          startTime: '13:00',
          endTime: '14:00',
        })),
        right.db.insert(timetableEntry).values(timetableValues({
          subjectId: fixture!.secondSubjectId,
          room: 'Concurrent Room B',
          section: 'Concurrent Section B',
          startTime: '13:30',
          endTime: '14:30',
        })),
      ]);

      expect(fulfilled(outcomes)).toHaveLength(1);
      expect(rejected(outcomes)).toHaveLength(1);
      expect(['23P01', '40P01']).toContain(errorCode(rejected(outcomes)[0]!.reason));
    });
  });
});
