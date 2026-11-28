// Repository tests for ops: circulars, fee records, audit events, dashboard.
// The recording Neon HTTP client keeps real Drizzle in the loop so SQL,
// params, joins (including row/count join differences), the nine-query
// dashboard sequence, and numeric conversions are asserted as production
// emits them (see recordingClient.ts).

import { describe, expect, it } from 'vitest';
import { circular, feeRecord } from '@campusos/db';
import { ADVISORY_RESOURCE_NAMESPACE, advisoryKey } from '../db/offeringLock';
import { auditFromContext, prepareAuditEvent } from '../lib/audit';
import type { ListQuery } from '../lib/pagination';
import {
  archiveCircular,
  createFeeAtomically,
  dashboardMetrics,
  deleteCircular,
  deleteFeeAtomically,
  deleteFeeRecord,
  findFeeByBusinessKey,
  getCircularById,
  getFeeById,
  getVisibleCircularById,
  insertCircular,
  insertFee,
  listAuditEvents,
  listCirculars,
  listFees,
  listPublishedCircularFeeds,
  pendingGradingCount,
  draftResultCount,
  reportAggregates,
  upcomingAssignmentsForSubjects,
  updateCircular,
  updateFee,
  updateFeeAtomically,
} from './ops';
import { countRow, createRecordingDb, oneRow, tableRow } from './recordingClient';

const page1: ListQuery = { page: 1, pageSize: 20 };
const isoDate = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const createdAt = new Date('2026-01-01T00:00:00.000Z');
const updatedAt = new Date('2026-02-01T00:00:00.000Z');

const circularRow = (overrides: Record<string, unknown> = {}) =>
  tableRow(circular, {
    id: 'cir1',
    title: 'Annual day',
    body: 'Come one, come all',
    authorId: 'u1',
    state: 'published',
    publishedAt: new Date('2026-03-01T00:00:00.000Z'),
    expiresAt: null,
    createdAt,
    updatedAt,
    ...overrides,
  });

const feeRow = (overrides: Record<string, unknown> = {}) =>
  tableRow(feeRecord, {
    id: 'f1',
    studentId: 'st1',
    feeType: 'tuition',
    academicTerm: '2026S',
    amountDue: '1000.00',
    amountPaid: '400.00',
    dueDate: '2026-04-01',
    status: 'partially_paid',
    paymentReference: null,
    createdAt,
    updatedAt,
    ...overrides,
  });

describe('listCirculars', () => {
  it('applies the currently-valid published filter and flattens the author name', async () => {
    const { db, queries } = createRecordingDb([
      [[...circularRow(), 'Ada']],
      [countRow(2)],
    ]);
    const page = await listCirculars(db, { ...page1, q: 'ann' }, { currentlyValidPublished: true });
    expect(page.rows).toEqual([
      expect.objectContaining({ id: 'cir1', title: 'Annual day', authorName: 'Ada' }),
    ]);
    expect(page.total).toBe(2);
    expect(queries[0].sql).toContain('inner join "user" on "user"."id" = "circular"."author_id"');
    expect(queries[0].sql).toContain(
      'where (("circular"."published_at" is null or "circular"."published_at" <= now()) and "circular"."title" ilike $1 and "circular"."state" = $2 and ("circular"."expires_at" is null or "circular"."expires_at" > now()))'
    );
    expect(queries[0].sql).toContain(
      'order by "circular"."published_at" desc, "circular"."created_at" desc limit $3'
    );
    expect(queries[0].params).toEqual(['%ann%', 'published', 20]);
    expect(queries[1].sql).toContain('select count(*) from "circular"');
    expect(queries[1].sql).not.toContain('join');
    expect(queries[1].params).toEqual(['%ann%', 'published']);
  });

  it('filters by an explicit state', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    const page = await listCirculars(db, page1, { state: 'draft' });
    expect(page).toEqual({ rows: [], total: 0 });
    expect(queries[0].sql).toContain(
      'where (("circular"."published_at" is null or "circular"."published_at" <= now()) and "circular"."state" = $1)'
    );
    expect(queries[0].params).toEqual(['draft', 20]);
    expect(queries[1].params).toEqual(['draft']);
  });

  it('lists unfiltered circulars on page one but still excludes future publication times', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    await listCirculars(db, page1);
    expect(queries[0].sql).toContain(
      'where ("circular"."published_at" is null or "circular"."published_at" <= now())'
    );
    expect(queries[0].params).toEqual([20]);
  });
});

describe('getCircularById', () => {
  it('returns the circular row', async () => {
    const { db, queries } = createRecordingDb([[circularRow()]]);
    await expect(getCircularById(db, 'cir1')).resolves.toMatchObject({ id: 'cir1', state: 'published' });
    expect(queries[0].params).toEqual(['cir1', 1]);
  });

  it('returns null when the circular does not exist', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(getCircularById(db, 'missing')).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('where "circular"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['missing', 1]);
  });
});

describe('getVisibleCircularById', () => {
  it('requires an id and a publication time that has arrived', async () => {
    const { db, queries } = createRecordingDb([[circularRow()]]);
    await expect(getVisibleCircularById(db, 'cir1')).resolves.toMatchObject({ id: 'cir1' });
    expect(queries[0].sql).toContain(
      'where ("circular"."id" = $1 and "circular"."state" = $2 and ("circular"."published_at" is null or "circular"."published_at" <= now()) and ("circular"."expires_at" is null or "circular"."expires_at" > now())) limit $3'
    );
    expect(queries[0].params).toEqual(['cir1', 'published', 1]);
  });
});

describe('listPublishedCircularFeeds', () => {
  it('uses the shared DB-time publication and expiry predicates', async () => {
    const publishedAt = new Date('2026-03-01T00:00:00.000Z');
    const { db, queries } = createRecordingDb([
      [oneRow('circular', 'Annual day', publishedAt, null)],
    ]);
    await expect(listPublishedCircularFeeds(db)).resolves.toEqual([
      { kind: 'circular', title: 'Annual day', publishedAt, expiresAt: null },
    ]);
    expect(queries[0].sql).toContain(
      'where ("circular"."state" = $1 and ("circular"."published_at" is null or "circular"."published_at" <= now()) and ("circular"."expires_at" is null or "circular"."expires_at" > now()))'
    );
    expect(queries[0].sql).toContain('order by "circular"."published_at" desc limit $2');
    expect(queries[0].params).toEqual(['published', 6]);
  });
});

describe('insertCircular', () => {
  it('inserts and returns the full circular row', async () => {
    const publishedAt = new Date('2026-03-01T00:00:00.000Z');
    const { db, queries } = createRecordingDb([[circularRow({ publishedAt })]]);
    const row = await insertCircular(db, {
      title: 'Annual day',
      body: 'Come one, come all',
      authorId: 'u1',
      state: 'published',
      publishedAt,
      expiresAt: null,
    });
    expect(row).toMatchObject({ id: 'cir1', state: 'published' });
    expect(queries[0].sql).toContain('insert into "circular"');
    expect(queries[0].params).toEqual(['Annual day', 'Come one, come all', 'u1', 'published', publishedAt.toISOString(), null]);
  });
});

describe('updateCircular', () => {
  it('updates under the circular lock and returns the row', async () => {
    const { db, queries } = createRecordingDb([[], [circularRow({ state: 'archived' })]]);
    const row = await updateCircular(db, 'cir1', { state: 'archived' });
    expect(row?.state).toBe('archived');
    expect(queries).toHaveLength(2);
    expect(queries[0].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, advisoryKey('circular', 'cir1')]);
    expect(queries[1].sql).toContain(
      'update "circular" set "state" = $1, "updated_at" = $2 where "circular"."id" = $3'
    );
    expect(queries[1].params[0]).toBe('archived');
    expect(queries[1].params[2]).toBe('cir1');
  });

  it('returns null when the update matches no circular', async () => {
    const { db, queries } = createRecordingDb([[], []]);
    await expect(updateCircular(db, 'missing', { state: 'draft' })).resolves.toBeNull();
    expect(queries).toHaveLength(2);
    expect(queries[1].sql).toContain('update "circular" set "state" = $1, "updated_at" = $2 where "circular"."id" = $3');
    expect(queries[1].params[0]).toBe('draft');
    expect(String(queries[1].params[1])).toMatch(isoDate);
    expect(queries[1].params[2]).toBe('missing');
  });
});

describe('deleteCircular', () => {
  it('deletes only drafts under the circular lock', async () => {
    const { db, queries } = createRecordingDb([[], [circularRow({ state: 'draft' })]]);
    await expect(deleteCircular(db, 'cir1')).resolves.toMatchObject({ id: 'cir1' });
    expect(queries).toHaveLength(2);
    expect(queries[0].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, advisoryKey('circular', 'cir1')]);
    expect(queries[1].sql).toContain('delete from "circular"');
    expect(queries[1].sql).toContain('"circular"."state" = \'draft\'');
    expect(queries[1].params).toEqual(['cir1']);
  });
});

describe('archiveCircular', () => {
  it('archives non-draft circulars under the circular lock', async () => {
    const { db, queries } = createRecordingDb([[], [circularRow({ state: 'archived' })]]);
    await expect(archiveCircular(db, 'cir1')).resolves.toMatchObject({ state: 'archived' });
    expect(queries[1].sql).toContain('update "circular" set "state" = $1');
    expect(queries[1].sql).toContain('"circular"."state" <> \'draft\'');
  });
});

describe('listFees', () => {
  const joinedRow = () => [...feeRow(), 'Ada Lovelace', 'REG-001'];

  it('searches the student and applies ledger filters', async () => {
    const { db, queries } = createRecordingDb([[joinedRow()], [countRow(6)]]);
    const page = await listFees(
      db,
      { ...page1, q: 'ad' },
      { studentIds: ['st1', 'st2'], status: 'overdue' }
    );
    expect(page.rows).toEqual([
      expect.objectContaining({
        id: 'f1',
        amountDue: '1000.00',
        amountPaid: '400.00',
        studentName: 'Ada Lovelace',
        registrationNumber: 'REG-001',
      }),
    ]);
    expect(page.total).toBe(6);
    expect(queries[0].sql).toContain('inner join "student" on "student"."id" = "fee_record"."student_id"');
    expect(queries[0].sql).toContain(
      'where (("student"."first_name" ilike $1 or "student"."last_name" ilike $2 or "student"."registration_number" ilike $3) and "fee_record"."student_id" in ($4, $5) and "fee_record"."status" = $6)'
    );
    expect(queries[0].sql).toContain('order by "fee_record"."due_date" asc limit $7');
    expect(queries[0].params).toEqual(['%ad%', '%ad%', '%ad%', 'st1', 'st2', 'overdue', 20]);
    expect(queries[1].sql).toContain('select count(*) from "fee_record" inner join "student"');
    expect(queries[1].params).toEqual(['%ad%', '%ad%', '%ad%', 'st1', 'st2', 'overdue']);
  });

  it('filters by student id and academic term', async () => {
    const { db, queries } = createRecordingDb([[joinedRow()], [countRow(1)]]);
    const page = await listFees(db, page1, { studentId: 'st1', academicTerm: '2026S' });
    expect(page.total).toBe(1);
    expect(queries[0].params).toEqual(['st1', '2026S', 20]);
    expect(queries[1].params).toEqual(['st1', '2026S']);
  });

  it('returns an empty page when nothing matches', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    const page = await listFees(db, page1, { status: 'paid' });
    expect(page).toEqual({ rows: [], total: 0 });
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('inner join "student" on "student"."id" = "fee_record"."student_id"');
    expect(queries[0].params).toEqual(['paid', 20]);
    expect(queries[1].sql).toContain('select count(*) from "fee_record" inner join "student"');
    expect(queries[1].params).toEqual(['paid']);
  });
});

describe('getFeeById', () => {
  it('returns the fee row', async () => {
    const { db, queries } = createRecordingDb([[feeRow()]]);
    await expect(getFeeById(db, 'f1')).resolves.toMatchObject({ id: 'f1', status: 'partially_paid' });
    expect(queries[0].params).toEqual(['f1', 1]);
  });

  it('returns null when the fee does not exist', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(getFeeById(db, 'missing')).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('where "fee_record"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['missing', 1]);
  });
});

describe('findFeeByBusinessKey', () => {
  it('matches the immutable student/fee type/term identity', async () => {
    const { db, queries } = createRecordingDb([[feeRow()]]);
    const row = await findFeeByBusinessKey(db, {
      studentId: 'st1',
      feeType: 'tuition',
      academicTerm: '2026S',
    });
    expect(row).toMatchObject({ id: 'f1' });
    expect(queries[0].sql).toContain(
      'where ("fee_record"."student_id" = $1 and "fee_record"."fee_type" = $2 and "fee_record"."academic_term" = $3) limit $4'
    );
    expect(queries[0].params).toEqual(['st1', 'tuition', '2026S', 1]);
  });
});

describe('insertFee', () => {
  it('inserts and returns the full fee row', async () => {
    const { db, queries } = createRecordingDb([[feeRow()]]);
    const row = await insertFee(db, {
      studentId: 'st1',
      feeType: 'tuition',
      academicTerm: '2026S',
      amountDue: '1000.00',
      amountPaid: '400.00',
      dueDate: '2026-04-01',
      status: 'partially_paid',
    });
    expect(row).toMatchObject({ id: 'f1', amountDue: '1000.00' });
    expect(queries[0].sql).toContain('insert into "fee_record"');
    expect(queries[0].params).toEqual([
      'st1',
      'tuition',
      '2026S',
      '1000.00',
      '400.00',
      '2026-04-01',
      'partially_paid',
    ]);
  });
});

describe('updateFee', () => {
  it('updates the given fields and returns the row', async () => {
    const { db, queries } = createRecordingDb([[feeRow({ amountPaid: '1000.00', status: 'paid' })]]);
    const row = await updateFee(db, 'f1', { amountPaid: '1000.00', status: 'paid' });
    expect(row).toMatchObject({ amountPaid: '1000.00', status: 'paid' });
    expect(queries[0].sql).toContain(
      'update "fee_record" set "amount_paid" = $1, "status" = $2, "updated_at" = $3 where "fee_record"."id" = $4'
    );
    expect(queries[0].params.slice(0, 2)).toEqual(['1000.00', 'paid']);
    expect(queries[0].params[3]).toBe('f1');
  });

  it('returns null when the update matches no fee', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(updateFee(db, 'missing', { status: 'paid' })).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('update "fee_record" set "status" = $1, "updated_at" = $2 where "fee_record"."id" = $3');
    expect(queries[0].params[0]).toBe('paid');
    expect(String(queries[0].params[1])).toMatch(isoDate);
    expect(queries[0].params[2]).toBe('missing');
  });
});

describe('deleteFeeRecord', () => {
  it('emits only the delete statement', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await deleteFeeRecord(db, 'f1');
    expect(queries[0].sql).toContain('delete from "fee_record" where "fee_record"."id" = $1');
    expect(queries[0].params).toEqual(['f1']);
  });
});

describe('listAuditEvents', () => {
  it('left joins the actor and applies action/resource filters', async () => {
    const auditRow = (actorName: string | null) => [
      'ae1',
      'u1',
      'user.update',
      'user',
      'u1',
      'req-1',
      null,
      createdAt,
      actorName,
    ];
    const { db, queries } = createRecordingDb([[auditRow('Ada')], [countRow(11)]]);
    const page = await listAuditEvents(db, { ...page1, q: 'u1' }, { action: 'user.update', resourceType: 'user' });
    expect(page.rows).toEqual([
      expect.objectContaining({ id: 'ae1', action: 'user.update', actorName: 'Ada' }),
    ]);
    expect(page.total).toBe(11);
    expect(queries[0].sql).toContain('left join "user" on "user"."id" = "audit_event"."actor_user_id"');
    expect(queries[0].sql).toContain(
      'where ("audit_event"."action" = $1 and "audit_event"."resource_type" = $2 and "audit_event"."resource_id" ilike $3)'
    );
    expect(queries[0].sql).toContain('order by "audit_event"."created_at" desc limit $4');
    expect(queries[0].params).toEqual(['user.update', 'user', '%u1%', 20]);
    expect(queries[1].sql).toContain('select count(*) from "audit_event"');
    expect(queries[1].sql).not.toContain('join');
    expect(queries[1].params).toEqual(['user.update', 'user', '%u1%']);
  });

  it('keeps actorName null when the actor user is gone', async () => {
    const { db, queries } = createRecordingDb([
      [['ae1', null, 'user.delete', 'user', 'u1', null, null, createdAt, null]],
      [countRow(1)],
    ]);
    const page = await listAuditEvents(db, page1);
    expect(page.rows[0]).toMatchObject({ id: 'ae1', actorName: null });
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('left join "user" on "user"."id" = "audit_event"."actor_user_id"');
    expect(queries[0].params).toEqual([20]);
    expect(queries[1].params).toEqual([]);
  });

  it('returns an empty page when nothing matches', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    const page = await listAuditEvents(db, page1, { resourceType: 'none' });
    expect(page).toEqual({ rows: [], total: 0 });
    expect(queries).toHaveLength(2);
    expect(queries[0].params).toEqual(['none', 20]);
    expect(queries[1].sql).toContain('select count(*) from "audit_event"');
    expect(queries[1].sql).not.toContain('join');
    expect(queries[1].params).toEqual(['none']);
  });
});

describe('pendingGradingCount', () => {
  it('returns 0 without a query when no subjects are in scope', async () => {
    const { db, queries } = createRecordingDb([]);
    await expect(pendingGradingCount(db, [])).resolves.toBe(0);
    expect(queries).toHaveLength(0);
  });

  it('counts submitted and late submissions for the scoped subjects', async () => {
    const { db, queries } = createRecordingDb([[countRow(4)]]);
    await expect(pendingGradingCount(db, ['s1', 's2'])).resolves.toBe(4);
    expect(queries[0].sql).toContain('select count(*) from "submission" inner join "assignment"');
    expect(queries[0].sql).toContain(
      'where ("assignment"."subject_id" in ($1, $2) and "submission"."status" in ($3, $4))'
    );
    expect(queries[0].params).toEqual(['s1', 's2', 'submitted', 'late']);
  });
});

describe('draftResultCount', () => {
  it('returns 0 without a query when no subjects are in scope', async () => {
    const { db, queries } = createRecordingDb([]);
    await expect(draftResultCount(db, [])).resolves.toBe(0);
    expect(queries).toHaveLength(0);
  });

  it('counts draft results for the scoped subjects', async () => {
    const { db, queries } = createRecordingDb([[countRow(2)]]);
    await expect(draftResultCount(db, ['s1'])).resolves.toBe(2);
    expect(queries[0].sql).toContain(
      'where ("result"."subject_id" in ($1) and "result"."publication_state" = $2)'
    );
    expect(queries[0].params).toEqual(['s1', 'draft']);
  });
});

describe('upcomingAssignmentsForSubjects', () => {
  it('returns an empty list without a query when no subjects are in scope', async () => {
    const { db, queries } = createRecordingDb([]);
    await expect(upcomingAssignmentsForSubjects(db, [])).resolves.toEqual([]);
    expect(queries).toHaveLength(0);
  });

  it('lists upcoming assignments with the default limit of 5', async () => {
    const assignmentCells = [
      'a1', 'HW 1', 'Do it', 's1', 'u1', 'c1', 3, '2026-01-01', '2026-01-15', '10.00', 'published', createdAt, updatedAt,
    ];
    const { db, queries } = createRecordingDb([[[...assignmentCells, 'CS101']]]);
    const rows = await upcomingAssignmentsForSubjects(db, ['s1', 's2']);
    expect(rows).toEqual([expect.objectContaining({ id: 'a1', subjectCode: 'CS101' })]);
    expect(queries[0].sql).toContain(
      'where ("assignment"."subject_id" in ($1, $2) and "assignment"."due_date" >= current_date)'
    );
    expect(queries[0].sql).toContain('order by "assignment"."due_date" asc limit $3');
    expect(queries[0].params).toEqual(['s1', 's2', 5]);
  });

  it('honours a custom limit', async () => {
    const { db, queries } = createRecordingDb([[]]);
    const rows = await upcomingAssignmentsForSubjects(db, ['s1'], 2);
    expect(rows).toEqual([]);
    expect(queries[0].params).toEqual(['s1', 2]);
  });
});

describe('dashboardMetrics', () => {
  it('runs the nine metric queries in order and converts their values', async () => {
    const { db, queries } = createRecordingDb([
      [['42']],
      [['10']],
      [['5']],
      [['20']],
      [['100']],
      [['7', '1500.00']],
      [['3']],
      [['2']],
      [['4']],
    ]);
    const metrics = await dashboardMetrics(db);
    expect(metrics).toEqual({
      activeStudents: 42,
      activeFaculty: 10,
      programs: 5,
      activeSubjects: 20,
      outstandingFees: 7,
      overdueFees: 3,
      outstandingFeeAmount: 1500,
      upcomingExams: 2,
      activeAssignments: 4,
      totalUsers: 100,
    });
    expect(queries).toHaveLength(9);
    expect(queries[0].sql).toContain('from "student" where "student"."enrollment_status" = $1');
    expect(queries[0].params).toEqual(['active']);
    expect(queries[1].params).toEqual(['active']);
    expect(queries[2].params).toEqual([true]);
    expect(queries[3].params).toEqual([true]);
    expect(queries[4].sql).toContain('select count(*) from "user"');
    expect(queries[4].params).toEqual([]);
    expect(queries[5].sql).toContain('coalesce(sum("amount_due" - "amount_paid"), 0)');
    expect(queries[5].params).toEqual(['unpaid', 'partially_paid', 'overdue']);
    expect(queries[6].params).toEqual(['overdue']);
    expect(queries[7].sql).toContain('"exam_entry"."exam_date" >= current_date');
    expect(queries[7].params).toEqual(['published']);
    expect(queries[8].sql).toContain('"assignment"."due_date" >= current_date');
    expect(queries[8].params).toEqual(['published']);
  });

  it('falls back to zeros when every metric query returns no row', async () => {
    const { db, queries } = createRecordingDb([[], [], [], [], [], [], [], [], []]);
    const metrics = await dashboardMetrics(db);
    expect(metrics).toEqual({
      activeStudents: 0,
      activeFaculty: 0,
      programs: 0,
      activeSubjects: 0,
      outstandingFees: 0,
      overdueFees: 0,
      outstandingFeeAmount: 0,
      upcomingExams: 0,
      activeAssignments: 0,
      totalUsers: 0,
    });
    expect(queries).toHaveLength(9);
  });
});

describe('reportAggregates', () => {
  it('groups programs, fee statuses, and published results with numeric conversion', async () => {
    const { db, queries } = createRecordingDb([
      [['c1', 'B.Tech CS', 'CS', '40']],
      [['unpaid', '4', '1000.00', '400.00'], ['paid', '2', '500.00', '0.00']],
      [['CS101', 'Intro', '15']],
    ]);
    const report = await reportAggregates(db);
    expect(report.studentsPerProgram).toEqual([
      { courseId: 'c1', programName: 'B.Tech CS', programCode: 'CS', count: '40' },
    ]);
    expect(report.feeTotals).toEqual([
      { status: 'unpaid', count: 4, totalDue: 1000, totalPaid: 400 },
      { status: 'paid', count: 2, totalDue: 500, totalPaid: 0 },
    ]);
    expect(report.publishedResults).toEqual([
      { subjectCode: 'CS101', subjectName: 'Intro', publishedCount: 15 },
    ]);
    expect(queries).toHaveLength(3);
    expect(queries[0].sql).toContain(
      'left join "student" on ("student"."program_id" = "course"."id" and "student"."enrollment_status" = $1)'
    );
    expect(queries[0].sql).toContain('group by "course"."id", "course"."name", "course"."code"');
    expect(queries[0].sql).toContain('order by count("student"."id") desc');
    expect(queries[0].params).toEqual(['active']);
    expect(queries[1].sql).toContain('group by "fee_record"."status"');
    expect(queries[1].params).toEqual([]);
    expect(queries[2].sql).toContain('where "result"."publication_state" = $1 group by');
    expect(queries[2].sql).toContain('limit $2');
    expect(queries[2].params).toEqual(['published', 10]);
  });

  it('returns empty aggregates when no rows match', async () => {
    const { db, queries } = createRecordingDb([[], [], []]);
    const report = await reportAggregates(db);
    expect(report).toEqual({ studentsPerProgram: [], feeTotals: [], publishedResults: [] });
    expect(queries).toHaveLength(3);
    expect(queries[0].sql).toContain('group by "course"."id", "course"."name", "course"."code"');
    expect(queries[0].params).toEqual(['active']);
    expect(queries[1].sql).toContain('group by "fee_record"."status"');
    expect(queries[1].params).toEqual([]);
    expect(queries[2].sql).toContain('where "result"."publication_state" = $1 group by');
    expect(queries[2].params).toEqual(['published', 10]);
  });
});

describe('audited atomic ops writes', () => {
  const audit = auditFromContext(
    { actorUserId: 'u1', requestId: 'req-1', role: 'admin' },
    { action: 'circular.created', resourceType: 'circular', resourceId: 'cir1', outcome: 'success' }
  );
  const feeAudit = auditFromContext(
    { actorUserId: 'u1', requestId: 'req-1', role: 'admin' },
    { action: 'fee.updated', resourceType: 'fee_record', resourceId: 'f1', outcome: 'success' }
  );

  it('appends a deterministic guarded audit statement to a circular insert', async () => {
    const { db, queries } = createRecordingDb([[circularRow({ id: 'cir1' })], []]);

    await expect(insertCircular(db, {
      id: 'cir1',
      title: 'Notice',
      body: 'Body',
      authorId: 'u1',
      state: 'draft',
    }, audit)).resolves.toMatchObject({ id: 'cir1' });

    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('insert into "circular"');
    expect(queries[1].sql).toContain('insert into "audit_event"');
    expect(queries[1].sql).toContain('exists (select 1 from "circular" where "circular"."id"');
    expect(queries[1].sql).toContain('pg_current_xact_id()::xid');
    expect(queries[1].params[0]).toBe(prepareAuditEvent(audit).id);
  });

  it('propagates a failing audit statement from the same circular insert batch', async () => {
    const { db, queries } = createRecordingDb([[circularRow({ id: 'cir1' })], new Error('audit down')]);

    await expect(insertCircular(db, {
      id: 'cir1',
      title: 'Notice',
      body: 'Body',
      authorId: 'u1',
      state: 'draft',
    }, audit)).rejects.toThrow('audit down');

    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('insert into "circular"');
    expect(queries[1].sql).toContain('insert into "audit_event"');
  });

  it('guards circular updates on the row and archives on the archived state', async () => {
    const { db, queries } = createRecordingDb([[], [circularRow({ id: 'cir1' })], []]);
    await updateCircular(db, 'cir1', { title: 'New' }, { ...audit, action: 'circular.updated' });
    expect(queries[2].sql).toContain('exists (select 1 from "circular" where "circular"."id"');
    expect(queries[2].sql).toContain('pg_current_xact_id()::xid');

    const { db: archiveDb, queries: archiveQueries } = createRecordingDb([[], [circularRow({ id: 'cir1' })], []]);
    await archiveCircular(archiveDb, 'cir1', { ...audit, action: 'circular.archived' });
    expect(archiveQueries[2].sql).toContain('archived_circular."state" = \'archived\'');
    expect(archiveQueries[2].sql).toContain('pg_current_xact_id()::xid');
  });

  it('guards circular deletes on the row being gone', async () => {
    const { db, queries } = createRecordingDb([[], [circularRow({ id: 'cir1' })], []]);
    await expect(deleteCircular(db, 'cir1', { ...audit, action: 'circular.deleted' })).resolves.toMatchObject({ id: 'cir1' });
    expect(queries[2].sql).toContain('not exists (select 1 from "circular" where "circular"."id"');
  });

  it('appends a guarded audit after the fee read-back', async () => {
    const { db, queries } = createRecordingDb([[], [oneRow('f1')], [feeRow()], []]);

    await expect(createFeeAtomically(db, {
      id: 'f1',
      studentId: 'st1',
      feeType: 'tuition',
      academicTerm: '2026S',
      amountDue: '1000.00',
      amountPaid: '0',
      dueDate: '2026-04-01',
      status: 'unpaid',
    }, { ...feeAudit, action: 'fee.created' })).resolves.toMatchObject({ id: 'f1' });

    expect(queries).toHaveLength(4);
    expect(queries[0].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, advisoryKey('fee', 'st1', 'tuition', '2026S')]);
    expect(queries[3].sql).toContain('insert into "audit_event"');
    expect(queries[3].sql).toContain('exists (select 1 from "fee_record" where "fee_record"."id"');
    expect(queries[3].sql).toContain('pg_current_xact_id()::xid');
    expect(queries[3].params[0]).toBe(prepareAuditEvent({ ...feeAudit, action: 'fee.created' }).id);
  });

  it('mirrors the fee optimistic concurrency preconditions in the audit guard', async () => {
    const { db, queries } = createRecordingDb([[], [oneRow('f1')], [feeRow()], []]);

    await expect(updateFeeAtomically(db, 'f1', {
      amountPaid: '500.00',
      expectedAmountDue: '1000.00',
      expectedAmountPaid: '400.00',
      expectedPaymentReference: null,
      expectedDueDate: '2026-04-01',
      expectedStatus: 'partially_paid',
    }, feeAudit)).resolves.toMatchObject({ id: 'f1' });

    expect(queries).toHaveLength(4);
    expect(queries[0].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, advisoryKey('fee-id', 'f1')]);
    expect(queries[3].sql).toContain('insert into "audit_event"');
    expect(queries[3].sql).toContain('audited_fee."amount_due"');
    expect(queries[3].sql).toContain('audited_fee."amount_paid"');
    expect(queries[3].sql).toContain('audited_fee."payment_reference" is null');
    expect(queries[3].sql).toContain('audited_fee."due_date"');
    expect(queries[3].sql).toContain('audited_fee."status"');
    expect(queries[3].sql).toContain('pg_current_xact_id()::xid');
  });

  it('guards the audit statement when a conditional fee write misses', async () => {
    const { db, queries } = createRecordingDb([[], [], [feeRow()], []]);

    await expect(updateFeeAtomically(db, 'f1', {
      amountPaid: '500.00',
      expectedAmountDue: '1000.00',
      expectedAmountPaid: '1.00',
      expectedPaymentReference: null,
      expectedDueDate: '2026-04-01',
      expectedStatus: 'partially_paid',
    }, feeAudit)).resolves.toBeNull();

    expect(queries).toHaveLength(4);
    expect(queries[3].sql).toContain('audited_fee."amount_paid"');
    expect(queries[3].sql).toContain('pg_current_xact_id()::xid');
  });

  it('propagates a failing fee audit statement from the same batch', async () => {
    const { db, queries } = createRecordingDb([[], [oneRow('f1')], [feeRow()], new Error('audit down')]);

    await expect(createFeeAtomically(db, {
      id: 'f1',
      studentId: 'st1',
      feeType: 'tuition',
      academicTerm: '2026S',
      amountDue: '1000.00',
      amountPaid: '0',
      dueDate: '2026-04-01',
      status: 'unpaid',
    }, { ...feeAudit, action: 'fee.created' })).rejects.toThrow('audit down');

    expect(queries).toHaveLength(4);
    expect(queries[1].sql).toContain('insert into "fee_record"');
    expect(queries[3].sql).toContain('insert into "audit_event"');
  });

  it('guards fee deletes on the row being gone', async () => {
    const { db, queries } = createRecordingDb([[], [oneRow('f1')], []]);
    await expect(deleteFeeAtomically(db, 'f1', { ...feeAudit, action: 'fee.deleted' })).resolves.toBe(true);
    expect(queries[0].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, advisoryKey('fee-id', 'f1')]);
    expect(queries[2].sql).toContain('not exists (select 1 from "fee_record" where "fee_record"."id"');
  });
});
