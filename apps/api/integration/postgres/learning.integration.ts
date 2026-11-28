import { and, eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { assignment, auditEvent, result, submission } from '@campusos/db';
import { getAssignmentById, getNoteById } from '../../src/repositories/learning';
import { createAssignment, createNote, createResult, deleteAssignment, deleteNote, upsertOwnSubmission } from '../../src/services/learning';
import { createSession, withSessions } from './db';
import { adminCtx, countAuditEvents, seedBase, studentCtx } from './fixtures';

function errorCode(reason: unknown) {
  return typeof reason === 'object' && reason !== null && 'code' in reason ? String((reason as { code: unknown }).code) : undefined;
}

describe('learning integrity at the PostgreSQL boundary', () => {
  it('prevents duplicate result creation with two concurrent sessions', async () => {
    const seeder = createSession();
    try {
      const fixture = await seedBase(seeder.db);
      const input = {
        studentId: fixture.studentId,
        subjectId: fixture.subjectId,
        academicTerm: fixture.academicTerm,
        assessmentType: 'exam' as const,
        marksObtained: 84,
        maxMarks: 100,
      };

      let winnerId = '';
      await withSessions(2, async ([first, second]) => {
        const outcomes = await Promise.allSettled([
          createResult(adminCtx(first.db, fixture, 'req-result-a'), input),
          createResult(adminCtx(second.db, fixture, 'req-result-b'), input),
        ]);

        expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
        expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
        const winner = outcomes.find((outcome) => outcome.status === 'fulfilled') as PromiseFulfilledResult<{ id: string }>;
        const rejected = outcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult;
        winnerId = winner.value.id;
        expect(errorCode(rejected.reason)).toBe('DUPLICATE_RESULT');
        expect(rejected.reason).toMatchObject({ details: { existingResultId: winnerId } });
      });

      const rows = await seeder.db.select().from(result).where(and(
        eq(result.studentId, fixture.studentId),
        eq(result.subjectId, fixture.subjectId),
        eq(result.assessmentType, 'exam'),
      ));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: winnerId,
        marksObtained: '84.00',
        maxMarks: '100.00',
        publicationState: 'draft',
      });
      expect(await countAuditEvents(seeder.db, 'result.created', winnerId)).toBe(1);
    } finally {
      await seeder.close();
    }
  });

  it('deletes a draft assignment and does not audit failures', async () => {
    const session = createSession();
    try {
      const fixture = await seedBase(session.db);
      const created = await createAssignment(adminCtx(session.db, fixture), fixture.adminUserId, {
        title: 'Draft assignment',
        description: 'Safe to delete',
        subjectId: fixture.subjectId,
        courseId: fixture.courseId,
        semester: fixture.semester,
        issueDate: '2026-11-01',
        dueDate: '2099-12-31',
        maxMarks: 100,
        publicationState: 'draft',
      });

      await deleteAssignment(adminCtx(session.db, fixture), fixture.adminUserId, created.id);

      expect(await getAssignmentById(session.db, created.id)).toBeNull();
      expect(await countAuditEvents(session.db, 'assignment.deleted', created.id)).toBe(1);
    } finally {
      await session.close();
    }
  });

  it('deletes draft notes and archives published notes without deleting history', async () => {
    const session = createSession();
    try {
      const fixture = await seedBase(session.db);
      const base = {
        title: 'Note',
        content: 'Content',
        subjectId: fixture.subjectId,
        courseId: fixture.courseId,
        semester: fixture.semester,
      };

      const draft = await createNote(adminCtx(session.db, fixture), fixture.adminUserId, {
        ...base,
        title: 'Draft note',
        publicationState: 'draft',
      });
      await deleteNote(adminCtx(session.db, fixture), fixture.adminUserId, draft.id);
      expect(await getNoteById(session.db, draft.id)).toBeNull();
      expect(await countAuditEvents(session.db, 'note.deleted', draft.id)).toBe(1);

      const published = await createNote(adminCtx(session.db, fixture), fixture.adminUserId, {
        ...base,
        title: 'Published note',
        publicationState: 'published',
      });
      await deleteNote(adminCtx(session.db, fixture), fixture.adminUserId, published.id);
      expect(await getNoteById(session.db, published.id)).toMatchObject({ publicationState: 'archived' });
      expect(await countAuditEvents(session.db, 'note.archived', published.id)).toBe(1);
      expect(await countAuditEvents(session.db, 'note.deleted', published.id)).toBe(0);
    } finally {
      await session.close();
    }
  });

  it('keeps published assignment deletion and concurrent submission writes consistent', async () => {
    const seeder = createSession();
    try {
      const fixture = await seedBase(seeder.db);
      const created = await createAssignment(adminCtx(seeder.db, fixture), fixture.adminUserId, {
        title: 'Published assignment',
        description: 'Race target',
        subjectId: fixture.subjectId,
        courseId: fixture.courseId,
        semester: fixture.semester,
        issueDate: '2026-11-01',
        dueDate: '2099-12-31',
        maxMarks: 100,
        publicationState: 'published',
      });

      await withSessions(2, async ([deleteSession, submitSession]) => {
        const outcomes = await Promise.allSettled([
          deleteAssignment(adminCtx(deleteSession.db, fixture, 'req-delete'), fixture.adminUserId, created.id),
          upsertOwnSubmission(studentCtx(submitSession.db, fixture, 'req-submit'), fixture.studentUserId, created.id, { content: 'My answer' }),
        ]);

        expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
        expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
        const rejected = outcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult;

        const assignmentRow = await getAssignmentById(seeder.db, created.id);
        const submissions = await seeder.db.select().from(submission).where(eq(submission.assignmentId, created.id));

        if (outcomes[0].status === 'fulfilled') {
          expect(errorCode(rejected.reason)).toBe('FORBIDDEN');
          expect(assignmentRow).toMatchObject({ publicationState: 'archived' });
          expect(submissions).toEqual([]);
          expect(await countAuditEvents(seeder.db, 'assignment.archived', created.id)).toBe(1);
          expect(await countAuditEvents(seeder.db, 'assignment.deleted', created.id)).toBe(0);
        } else {
          expect(errorCode(rejected.reason)).toBe('ASSIGNMENT_HAS_SUBMISSIONS');
          expect(assignmentRow).toMatchObject({ publicationState: 'published' });
          expect(submissions).toHaveLength(1);
          expect(submissions[0]).toMatchObject({ studentId: fixture.studentId, content: 'My answer' });
          expect(await countAuditEvents(seeder.db, 'assignment.archived', created.id)).toBe(0);
          expect(await countAuditEvents(seeder.db, 'assignment.deleted', created.id)).toBe(0);
        }
      });
    } finally {
      await seeder.close();
    }
  });

  it('rejects deleting an assignment that already has a submission', async () => {
    const session = createSession();
    try {
      const fixture = await seedBase(session.db);
      const created = await createAssignment(adminCtx(session.db, fixture), fixture.adminUserId, {
        title: 'Submitted assignment',
        description: 'Cannot delete',
        subjectId: fixture.subjectId,
        courseId: fixture.courseId,
        semester: fixture.semester,
        issueDate: '2026-11-01',
        dueDate: '2099-12-31',
        maxMarks: 100,
        publicationState: 'published',
      });
      await upsertOwnSubmission(studentCtx(session.db, fixture), fixture.studentUserId, created.id, { content: 'Answer' });

      await expect(deleteAssignment(adminCtx(session.db, fixture), fixture.adminUserId, created.id)).rejects.toMatchObject({
        code: 'ASSIGNMENT_HAS_SUBMISSIONS',
        details: { submissions: 1 },
      });

      expect(await getAssignmentById(session.db, created.id)).not.toBeNull();
      const rows = await session.db.select().from(assignment).where(eq(assignment.id, created.id));
      expect(rows).toHaveLength(1);
      expect(await countAuditEvents(session.db, 'assignment.archived', created.id)).toBe(0);
      expect(await countAuditEvents(session.db, 'assignment.deleted', created.id)).toBe(0);
    } finally {
      await session.close();
    }
  });

  it('rolls back a result write when its audit statement fails and audits only successful writes', async () => {
    const session = createSession();
    try {
      const fixture = await seedBase(session.db);
      const input = {
        studentId: fixture.studentId,
        subjectId: fixture.subjectId,
        academicTerm: fixture.academicTerm,
        assessmentType: 'exam' as const,
        marksObtained: 84,
        maxMarks: 100,
      };

      await session.db.execute(sql`
        create or replace function fail_learning_audit() returns trigger language plpgsql as $$
        begin
          if new.action = 'result.created' then
            raise exception 'forced audit failure';
          end if;
          return new;
        end;
        $$
      `);
      await session.db.execute(sql`
        create trigger fail_learning_audit before insert on audit_event
        for each row execute function fail_learning_audit()
      `);

      await expect(
        createResult(adminCtx(session.db, fixture, 'req-audit-failure'), input)
      ).rejects.toThrow(/forced audit failure/);

      const rolledBack = await session.db.select().from(result).where(and(
        eq(result.studentId, fixture.studentId),
        eq(result.subjectId, fixture.subjectId),
        eq(result.assessmentType, 'exam'),
      ));
      expect(rolledBack).toEqual([]);
      const failedAuditRows = await session.db
        .select()
        .from(auditEvent)
        .where(eq(auditEvent.requestId, 'req-audit-failure'));
      expect(failedAuditRows).toEqual([]);

      await session.db.execute(sql`drop trigger if exists fail_learning_audit on audit_event`);
      await session.db.execute(sql`drop function if exists fail_learning_audit()`);

      const successful = await createResult(adminCtx(session.db, fixture, 'req-audit-success'), input);
      expect(await countAuditEvents(session.db, 'result.created', successful.id)).toBe(1);

      await expect(
        createResult(adminCtx(session.db, fixture, 'req-audit-duplicate'), input)
      ).rejects.toMatchObject({ code: 'DUPLICATE_RESULT' });

      expect(await countAuditEvents(session.db, 'result.created', successful.id)).toBe(1);
      const duplicateAuditRows = await session.db
        .select()
        .from(auditEvent)
        .where(eq(auditEvent.requestId, 'req-audit-duplicate'));
      expect(duplicateAuditRows).toEqual([]);
    } finally {
      await session.db.execute(sql`drop trigger if exists fail_learning_audit on audit_event`);
      await session.db.execute(sql`drop function if exists fail_learning_audit()`);
      await session.close();
    }
  });
});
