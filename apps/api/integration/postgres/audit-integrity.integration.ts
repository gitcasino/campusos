import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auditEvent, course } from '@campusos/db';
import { createCourse, updateCourse } from '../../src/services/academic';
import { createAssignment, upsertOwnSubmission } from '../../src/services/learning';
import { updateOwnProfile } from '../../src/services/people';
import { writeAudit } from '../../src/lib/audit';
import { createSession, postgresUrl, type LocalSession } from './db';
import { adminCtx, countAuditEvents, seedBase, studentCtx, type BaseFixture } from './fixtures';

let session: LocalSession | undefined;
let fixture: BaseFixture | undefined;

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

afterEach(async () => {
  await session!.db.execute(sql.raw(`
    drop trigger if exists audit_insert_failure on audit_event;
    drop function if exists fail_audit_insert();
  `));
});

async function installAuditFailure() {
  await session!.db.execute(sql.raw(`
    create function fail_audit_insert() returns trigger as $$
    begin
      raise exception 'audit unavailable';
    end;
    $$ language plpgsql;

    create trigger audit_insert_failure before insert on audit_event
    for each row execute function fail_audit_insert();
  `));
}

describe('audit event integrity at the PostgreSQL boundary', () => {
  it('rolls the business write back when audit persistence fails', async () => {
    await installAuditFailure();
    const code = `ROLLBACK-${randomUUID().slice(0, 8)}`;
    const ctx = adminCtx(session!.db, fixture!, randomUUID());
    const before = await countAuditEvents(session!.db, 'course.created');

    await expect(createCourse(ctx, { code, name: 'Rollback Program', durationSemesters: 4 })).rejects.toThrow();

    const rows = await session!.db.select().from(course).where(eq(course.code, code)).limit(1);
    expect(rows).toHaveLength(0);
    await expect(countAuditEvents(session!.db, 'course.created')).resolves.toBe(before);
  });

  it('leaves no audit for a rejected business write', async () => {
    const code = `DUPLICATE-${randomUUID().slice(0, 8)}`;
    const first = adminCtx(session!.db, fixture!, randomUUID());
    const second = adminCtx(session!.db, fixture!, randomUUID());
    const created = await createCourse(first, { code, name: 'First Program', durationSemesters: 4 });

    await expect(createCourse(second, { code, name: 'Duplicate Program', durationSemesters: 4 })).rejects.toThrow();

    await expect(countAuditEvents(session!.db, 'course.created', created.id)).resolves.toBe(1);
  });

  it('does not duplicate an audit event when the same request is retried', async () => {
    const requestId = randomUUID();
    const ctx = adminCtx(session!.db, fixture!, requestId);
    const id = fixture!.courseId;

    await updateCourse(ctx, id, { name: 'Renamed Once' });
    await updateCourse(ctx, id, { name: 'Renamed Twice' });

    await expect(countAuditEvents(session!.db, 'course.updated', id)).resolves.toBe(1);
  });

  it('audits both a newly created submission and a conflicting submission update', async () => {
    const assignment = await createAssignment(
      adminCtx(session!.db, fixture!, randomUUID()),
      fixture!.adminUserId,
      {
        title: `Audited Assignment ${randomUUID().slice(0, 8)}`,
        description: 'Submission audit target',
        subjectId: fixture!.subjectId,
        courseId: fixture!.courseId,
        semester: fixture!.semester,
        issueDate: '2026-01-01',
        dueDate: '2099-12-31',
        maxMarks: 100,
        publicationState: 'published',
      }
    );

    const created = await upsertOwnSubmission(
      studentCtx(session!.db, fixture!, randomUUID()),
      fixture!.studentUserId,
      assignment.id,
      { content: 'first answer' }
    );
    expect(await countAuditEvents(session!.db, 'submission.created', created.id)).toBe(1);

    const updated = await upsertOwnSubmission(
      studentCtx(session!.db, fixture!, randomUUID()),
      fixture!.studentUserId,
      assignment.id,
      { content: 'revised answer' }
    );
    expect(updated.id).toBe(created.id);
    expect(updated.content).toBe('revised answer');
    expect(await countAuditEvents(session!.db, 'submission.created', created.id)).toBe(1);
    expect(await countAuditEvents(session!.db, 'submission.updated', created.id)).toBe(1);
  });

  it('audits profile updates that only change linked student or faculty rows', async () => {
    const studentRequestId = randomUUID();
    await updateOwnProfile(
      studentCtx(session!.db, fixture!, studentRequestId),
      fixture!.studentUserId,
      { phone: '+15550001111', dateOfBirth: '2001-02-03' }
    );
    expect(await countAuditEvents(session!.db, 'profile.updated', fixture!.studentUserId)).toBe(1);

    const facultyRequestId = randomUUID();
    await updateOwnProfile(
      {
        db: session!.db,
        actorUserId: fixture!.facultyUserId,
        requestId: facultyRequestId,
        role: 'faculty',
      },
      fixture!.facultyUserId,
      { phone: '+15550002222' }
    );
    expect(await countAuditEvents(session!.db, 'profile.updated', fixture!.facultyUserId)).toBe(1);

    const events = await session!.db
      .select()
      .from(auditEvent)
      .where(and(
        eq(auditEvent.action, 'profile.updated'),
        sql`${auditEvent.requestId} in (${studentRequestId}, ${facultyRequestId})`
      ));
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.metadata)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fields: ['phone', 'dateOfBirth'] }),
        expect.objectContaining({ fields: ['phone'] }),
      ])
    );
  });

  it('redacts sensitive metadata before persistence', async () => {
    const requestId = randomUUID();
    await writeAudit(session!.db, {
      actorUserId: fixture!.adminUserId,
      action: 'auth.failure',
      resourceType: 'user',
      resourceId: fixture!.adminUserId,
      requestId,
      metadata: {
        email: 'student@example.edu',
        password: 'hunter2-not-a-real-secret',
        reason: 'invalid_credentials',
      },
    });

    const rows = await session!.db
      .select()
      .from(auditEvent)
      .where(and(eq(auditEvent.requestId, requestId), eq(auditEvent.action, 'auth.failure')))
      .limit(1);
    const metadata = rows[0]?.metadata as Record<string, unknown> | null;
    expect(metadata).toEqual({ reason: 'invalid_credentials' });
  });
});
