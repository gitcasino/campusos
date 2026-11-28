import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { auditEvent, examEntry, timetableEntry } from '@campusos/db';
import {
  createTimetableEntryAtomically,
  getExamEntryById,
  insertExamEntry,
} from '../../src/repositories/schedule';
import { createExamEntry, createTimetableEntry, deleteExamEntry, publishExamEntry } from '../../src/services/schedule';
import { createSession, withSessions } from './db';
import { adminCtx, countAuditEvents, seedBase } from './fixtures';

function errorCode(reason: unknown) {
  return typeof reason === 'object' && reason !== null && 'code' in reason ? String((reason as { code: unknown }).code) : undefined;
}

describe('exam lifecycle at the PostgreSQL boundary', () => {
  it('serializes concurrent publication and rejects guarded publication/deletion', async () => {
    const seeder = createSession();
    try {
      const fixture = await seedBase(seeder.db);
      const examDate = '2026-12-01';
      const firstId = randomUUID();
      const secondId = randomUUID();
      const base = {
        courseId: fixture.courseId,
        semester: fixture.semester,
        examDate,
        startTime: '09:00',
        endTime: '10:30',
        academicTerm: fixture.academicTerm,
      };

      await insertExamEntry(seeder.db, { id: firstId, ...base, subjectId: fixture.subjectId, venue: 'Hall A' });
      await insertExamEntry(seeder.db, { id: secondId, ...base, subjectId: fixture.secondSubjectId, venue: 'Hall B' });

      await withSessions(2, async ([first, second]) => {
        const outcomes = await Promise.allSettled([
          publishExamEntry(adminCtx(first.db, fixture, 'req-publish-a'), firstId, 'published'),
          publishExamEntry(adminCtx(second.db, fixture, 'req-publish-b'), secondId, 'published'),
        ]);

        expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
        expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
        const rejected = outcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult;
        expect(errorCode(rejected.reason)).toBe('EXAM_CONFLICT');
      });

      const published = await seeder.db.select().from(examEntry).where(eq(examEntry.id, firstId));
      const other = await seeder.db.select().from(examEntry).where(eq(examEntry.id, secondId));
      const states = [published[0]?.publicationState, other[0]?.publicationState].sort();
      expect(states).toEqual(['draft', 'published']);

      const publishedId = published[0]?.publicationState === 'published' ? firstId : secondId;
      const draftId = publishedId === firstId ? secondId : firstId;
      expect(await countAuditEvents(seeder.db, 'exam_entry.published', publishedId)).toBe(1);

      await expect(publishExamEntry(adminCtx(seeder.db, fixture, 'req-late'), draftId, 'published')).rejects.toMatchObject({ code: 'EXAM_CONFLICT' });
      expect((await getExamEntryById(seeder.db, draftId))?.publicationState).toBe('draft');
      expect(await countAuditEvents(seeder.db, 'exam_entry.published', publishedId)).toBe(1);

      await expect(deleteExamEntry(adminCtx(seeder.db, fixture, 'req-delete'), publishedId)).rejects.toMatchObject({ code: 'EXAM_PUBLISHED' });
      expect(await getExamEntryById(seeder.db, publishedId)).not.toBeNull();
      expect(await countAuditEvents(seeder.db, 'exam_entry.deleted', publishedId)).toBe(0);
    } finally {
      await seeder.close();
    }
  });

  it('creates a draft exam under real SQL guards and rejects a published overlap', async () => {
    const session = createSession();
    try {
      const fixture = await seedBase(session.db);
      const candidate = {
        courseId: fixture.courseId,
        semester: fixture.semester,
        subjectId: fixture.subjectId,
        examDate: '2026-12-02',
        startTime: '13:00',
        endTime: '14:00',
        academicTerm: fixture.academicTerm,
      };

      const created = await createExamEntry(adminCtx(session.db, fixture), {
        ...candidate,
        venue: 'Room 1',
      });
      expect(created.publicationState).toBe('draft');

      await publishExamEntry(adminCtx(session.db, fixture), created.id, 'published');

      await expect(createExamEntry(adminCtx(session.db, fixture), {
        ...candidate,
        subjectId: fixture.secondSubjectId,
        venue: 'Room 2',
      })).rejects.toMatchObject({ code: 'EXAM_CONFLICT' });

      const rows = await session.db.select().from(examEntry).where(eq(examEntry.courseId, fixture.courseId));
      expect(rows).toHaveLength(1);
      expect(await countAuditEvents(session.db, 'exam_entry.created', created.id)).toBe(1);
    } finally {
      await session.close();
    }
  });

  it('rolls back an exam write when its audit statement fails and audits only successful writes', async () => {
    const session = createSession();
    try {
      const fixture = await seedBase(session.db);
      const candidate = {
        courseId: fixture.courseId,
        semester: fixture.semester,
        subjectId: fixture.subjectId,
        examDate: '2026-12-03',
        startTime: '15:00',
        endTime: '16:00',
        academicTerm: fixture.academicTerm,
      };

      await session.db.execute(sql`
        create or replace function fail_schedule_audit() returns trigger language plpgsql as $$
        begin
          if new.action = 'exam_entry.created' then
            raise exception 'forced audit failure';
          end if;
          return new;
        end;
        $$
      `);
      await session.db.execute(sql`
        create trigger fail_schedule_audit before insert on audit_event
        for each row execute function fail_schedule_audit()
      `);

      await expect(
        createExamEntry(adminCtx(session.db, fixture, 'req-schedule-audit-failure'), {
          ...candidate,
          venue: 'Room 1',
        })
      ).rejects.toThrow(/forced audit failure/);

      const rolledBack = await session.db.select().from(examEntry).where(and(
        eq(examEntry.courseId, fixture.courseId),
        eq(examEntry.examDate, candidate.examDate),
      ));
      expect(rolledBack).toEqual([]);
      const failedAuditRows = await session.db
        .select()
        .from(auditEvent)
        .where(eq(auditEvent.requestId, 'req-schedule-audit-failure'));
      expect(failedAuditRows).toEqual([]);

      await session.db.execute(sql`drop trigger if exists fail_schedule_audit on audit_event`);
      await session.db.execute(sql`drop function if exists fail_schedule_audit()`);

      const successful = await createExamEntry(adminCtx(session.db, fixture, 'req-schedule-audit-success'), {
        ...candidate,
        venue: 'Room 1',
      });
      expect(await countAuditEvents(session.db, 'exam_entry.created', successful.id)).toBe(1);

      await publishExamEntry(adminCtx(session.db, fixture, 'req-schedule-audit-publish'), successful.id, 'published');
      await expect(createExamEntry(adminCtx(session.db, fixture, 'req-schedule-audit-conflict'), {
        ...candidate,
        subjectId: fixture.secondSubjectId,
        venue: 'Room 2',
      })).rejects.toMatchObject({ code: 'EXAM_CONFLICT' });
      const rejectedAuditRows = await session.db
        .select()
        .from(auditEvent)
        .where(eq(auditEvent.requestId, 'req-schedule-audit-conflict'));
      expect(rejectedAuditRows).toEqual([]);
    } finally {
      await session.db.execute(sql`drop trigger if exists fail_schedule_audit on audit_event`);
      await session.db.execute(sql`drop function if exists fail_schedule_audit()`);
      await session.close();
    }
  });
});

describe('timetable conflicts at the PostgreSQL boundary', () => {
  it('rejects faculty, room, and section overlaps using the real guarded insert', async () => {
    const session = createSession();
    try {
      const fixture = await seedBase(session.db);
      const base = {
        courseId: fixture.courseId,
        semester: fixture.semester,
        weekday: 'monday',
        startTime: '09:00',
        endTime: '10:00',
        academicTerm: fixture.academicTerm,
      };

      const first = await createTimetableEntryAtomically(session.db, {
        id: randomUUID(),
        ...base,
        subjectId: fixture.subjectId,
        facultyId: fixture.facultyId,
        room: 'Room A',
        section: 'A',
      });
      expect(first).not.toBeNull();

      const facultyConflict = await createTimetableEntryAtomically(session.db, {
        id: randomUUID(),
        ...base,
        subjectId: fixture.subjectId,
        facultyId: fixture.facultyId,
        room: 'Room B',
        section: 'B',
      });
      expect(facultyConflict).toBeNull();

      const roomConflict = await createTimetableEntryAtomically(session.db, {
        id: randomUUID(),
        ...base,
        subjectId: fixture.secondSubjectId,
        facultyId: fixture.secondFacultyId,
        room: 'Room A',
        section: 'B',
      });
      expect(roomConflict).toBeNull();

      const sectionConflict = await createTimetableEntryAtomically(session.db, {
        id: randomUUID(),
        ...base,
        subjectId: fixture.secondSubjectId,
        facultyId: fixture.secondFacultyId,
        room: 'Room B',
        section: 'A',
      });
      expect(sectionConflict).toBeNull();

      const distinct = await createTimetableEntryAtomically(session.db, {
        id: randomUUID(),
        ...base,
        subjectId: fixture.secondSubjectId,
        facultyId: fixture.secondFacultyId,
        room: 'Room B',
        section: 'B',
      });
      expect(distinct).not.toBeNull();

      const rows = await session.db.select().from(timetableEntry).where(eq(timetableEntry.courseId, fixture.courseId));
      expect(rows).toHaveLength(2);
    } finally {
      await session.close();
    }
  });

  it('serializes concurrent timetable creation with two sessions', async () => {
    const seeder = createSession();
    try {
      const fixture = await seedBase(seeder.db);
      const input = {
        courseId: fixture.courseId,
        semester: fixture.semester,
        subjectId: fixture.subjectId,
        facultyId: fixture.facultyId,
        weekday: 'tuesday' as const,
        startTime: '11:00',
        endTime: '12:00',
        room: `Shared-${randomUUID()}`,
        academicTerm: fixture.academicTerm,
      };

      await withSessions(2, async ([first, second]) => {
        const outcomes = await Promise.allSettled([
          createTimetableEntry(adminCtx(first.db, fixture, 'req-tt-a'), input),
          createTimetableEntry(adminCtx(second.db, fixture, 'req-tt-b'), input),
        ]);

        expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
        expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
        const rejected = outcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult;
        expect(errorCode(rejected.reason)).toBe('TIMETABLE_CONFLICT');
      });

      const rows = await seeder.db.select().from(timetableEntry).where(eq(timetableEntry.academicTerm, fixture.academicTerm));
      expect(rows).toHaveLength(1);
      expect(await countAuditEvents(seeder.db, 'timetable_entry.created', rows[0]?.id)).toBe(1);
    } finally {
      await seeder.close();
    }
  });
});
