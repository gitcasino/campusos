import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { note, subjectOffering } from '@campusos/db';
import { runAtomicBatch } from '../../src/db/batch';
import { offeringLockStatement } from '../../src/db/offeringLock';
import {
  countOfferingDependencies,
  getCourseById,
  insertCourse,
} from '../../src/repositories/academic';
import { auditFromContext } from '../../src/lib/audit';
import { findResultByBusinessKey, resultInsertStatement } from '../../src/repositories/learning';
import { createNote } from '../../src/services/learning';
import { deleteOffering as deleteOfferingService } from '../../src/services/academic';
import { sql } from 'drizzle-orm';
import { createSession, withSessions } from './db';
import { adminCtx, countAuditEvents, seedBase } from './fixtures';

function errorCode(reason: unknown) {
  return typeof reason === 'object' && reason !== null && 'code' in reason ? String((reason as { code: unknown }).code) : undefined;
}

describe('offering deletion at the PostgreSQL boundary', () => {
  it('deletes an offering with no dependents and audits success', async () => {
    const session = createSession();
    try {
      const fixture = await seedBase(session.db);
      const before = await countOfferingDependencies(session.db, {
        courseId: fixture.courseId,
        subjectId: fixture.subjectId,
        semester: fixture.semester,
      });
      expect(before).toEqual({ notes: 0, assignments: 0, submissions: 0, timetableEntries: 0, examEntries: 0, results: 0 });

      await deleteOfferingService(adminCtx(session.db, fixture), fixture.offeringId);

      const rows = await session.db.select().from(subjectOffering).where(eq(subjectOffering.id, fixture.offeringId));
      expect(rows).toEqual([]);
      expect(await countAuditEvents(session.db, 'offering.deleted', fixture.offeringId)).toBe(1);
    } finally {
      await session.close();
    }
  });

  it('serializes deletion against concurrent dependent note creation using two sessions', async () => {
    await withSessions(2, async ([deleteSession, createSessionHandle]) => {
      const fixture = await seedBase(deleteSession.db);
      const outcomes = await Promise.allSettled([
        deleteOfferingService(adminCtx(deleteSession.db, fixture, 'req-delete'), fixture.offeringId),
        createNote(adminCtx(createSessionHandle.db, fixture, 'req-note'), fixture.adminUserId, {
          title: 'Concurrent note',
          content: 'Created while the offering may be deleted',
          courseId: fixture.courseId,
          subjectId: fixture.subjectId,
          semester: fixture.semester,
        }),
      ]);

      const [deleteOutcome, noteOutcome] = outcomes;
      expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);

      const offering = await deleteSession.db.select().from(subjectOffering).where(eq(subjectOffering.id, fixture.offeringId));
      const notes = await deleteSession.db.select().from(note).where(eq(note.courseId, fixture.courseId));
      const deleteAudit = await countAuditEvents(deleteSession.db, 'offering.deleted', fixture.offeringId);
      const noteAudit = noteOutcome.status === 'fulfilled'
        ? await countAuditEvents(deleteSession.db, 'note.created', noteOutcome.value.id)
        : 0;

      if (deleteOutcome.status === 'fulfilled') {
        expect(noteOutcome.status).toBe('rejected');
        expect(errorCode((noteOutcome as PromiseRejectedResult).reason)).toBe('SUBJECT_NOT_OFFERED');
        expect(offering).toEqual([]);
        expect(notes).toEqual([]);
        expect(deleteAudit).toBe(1);
        expect(noteAudit).toBe(0);
      } else {
        expect(errorCode(deleteOutcome.reason)).toBe('OFFERING_HAS_DEPENDENCIES');
        expect(noteOutcome.status).toBe('fulfilled');
        expect(offering).toHaveLength(1);
        expect(notes).toHaveLength(1);
        expect(deleteAudit).toBe(0);
        expect(noteAudit).toBe(1);
      }
    });
  });

  it('rolls back the whole atomic batch when a later real statement fails', async () => {
    const session = createSession();
    try {
      const fixture = await seedBase(session.db);
      const resultId = randomUUID();
      const key = {
        studentId: fixture.studentId,
        subjectId: fixture.subjectId,
        assessmentType: 'exam' as const,
      };

      await expect(runAtomicBatch(session.db, [
        offeringLockStatement(session.db),
        resultInsertStatement(session.db, {
          id: resultId,
          ...key,
          academicTerm: fixture.academicTerm,
          marksObtained: '80.00',
          maxMarks: '100.00',
          publicationState: 'draft',
        }),
        session.db.execute(sql`select 1 / 0`),
      ] as never)).rejects.toThrow();

      expect(await findResultByBusinessKey(session.db, key)).toBeNull();
      expect(await countAuditEvents(session.db, 'result.created', resultId)).toBe(0);
    } finally {
      await session.close();
    }
  });
});

describe('academic audit atomicity at the PostgreSQL boundary', () => {
  it('rolls back a course insert when the guarded audit statement fails', async () => {
    const session = createSession();
    try {
      await seedBase(session.db);
      const courseId = randomUUID();

      await expect(insertCourse(session.db, {
        id: courseId,
        code: `AUDIT-${courseId.slice(0, 8)}`,
        name: 'Rollback program',
        durationSemesters: 4,
      }, {
        actorUserId: 'not-a-uuid',
        action: 'course.created',
        resourceType: 'course',
        resourceId: courseId,
        requestId: 'req-audit-failure',
        outcome: 'success',
      })).rejects.toThrow();

      expect(await getCourseById(session.db, courseId)).toBeNull();
      expect(await countAuditEvents(session.db, 'course.created', courseId)).toBe(0);
    } finally {
      await session.close();
    }
  });

  it('leaves no audit when the business insert fails on a unique code', async () => {
    const session = createSession();
    try {
      const fixture = await seedBase(session.db);
      const existing = await getCourseById(session.db, fixture.courseId);
      const duplicateId = randomUUID();

      await expect(insertCourse(session.db, {
        id: duplicateId,
        code: existing!.code,
        name: 'Duplicate program',
        durationSemesters: 4,
      }, auditFromContext(adminCtx(session.db, fixture, 'req-duplicate'), {
        action: 'course.created',
        resourceType: 'course',
        resourceId: duplicateId,
        outcome: 'success',
      }))).rejects.toMatchObject({ code: '23505' });

      expect(await getCourseById(session.db, duplicateId)).toBeNull();
      expect(await countAuditEvents(session.db, 'course.created', duplicateId)).toBe(0);
    } finally {
      await session.close();
    }
  });

  it('persists the course and its audit together on success', async () => {
    const session = createSession();
    try {
      const fixture = await seedBase(session.db);
      const courseId = randomUUID();
      const audit = auditFromContext(adminCtx(session.db, fixture, 'req-course-created'), {
        action: 'course.created',
        resourceType: 'course',
        resourceId: courseId,
        outcome: 'success',
      });

      await insertCourse(session.db, {
        id: courseId,
        code: `AUDIT-OK-${courseId.slice(0, 8)}`,
        name: 'Audited program',
        durationSemesters: 4,
      }, audit);

      expect(await getCourseById(session.db, courseId)).toMatchObject({ id: courseId });
      expect(await countAuditEvents(session.db, 'course.created', courseId)).toBe(1);
    } finally {
      await session.close();
    }
  });

  it('leaves no offering audit when a dependent record rejects the delete', async () => {
    const session = createSession();
    try {
      const fixture = await seedBase(session.db);
      await createNote(adminCtx(session.db, fixture, 'req-dependent-note'), fixture.adminUserId, {
        title: 'Blocking note',
        content: 'Blocks offering deletion',
        courseId: fixture.courseId,
        subjectId: fixture.subjectId,
        semester: fixture.semester,
      });

      await expect(deleteOfferingService(adminCtx(session.db, fixture, 'req-blocked-delete'), fixture.offeringId)).rejects.toMatchObject({
        code: 'OFFERING_HAS_DEPENDENCIES',
      });

      expect(await session.db.select().from(subjectOffering).where(eq(subjectOffering.id, fixture.offeringId))).toHaveLength(1);
      expect(await countAuditEvents(session.db, 'offering.deleted', fixture.offeringId)).toBe(0);
    } finally {
      await session.close();
    }
  });
});
