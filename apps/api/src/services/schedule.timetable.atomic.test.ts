import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { timetableEntry } from '@campusos/db';
import type { AuthCtx } from '../lib/auth-context';
import { writeAudit } from '../lib/audit';
import * as academicRepo from '../repositories/academic';
import {
  createNeonFetchDb,
  neonBatchResponse,
  neonResponse,
  neonResult,
  restoreNeonFetch,
  tableFields,
  type NeonFetchStub,
} from '../test/neonFetch';
import { tableRow } from '../repositories/recordingClient';
import {
  createTimetableEntry,
  deleteTimetableEntry,
  updateTimetableEntry,
  type TimetableInput,
} from './schedule';

vi.mock('../repositories/academic');
vi.mock('../lib/audit');

const ENTRY_ID = '11111111-1111-4111-8111-111111111111';
const COURSE_ID = '22222222-2222-4222-8222-222222222222';
const SUBJECT_ID = '33333333-3333-4333-8333-333333333333';
const FACULTY_ID = '44444444-4444-4444-8444-444444444444';

const input: TimetableInput = {
  courseId: COURSE_ID,
  semester: 3,
  subjectId: SUBJECT_ID,
  facultyId: FACULTY_ID,
  weekday: 'monday',
  startTime: '09:00',
  endTime: '10:00',
  room: 'R-101',
  academicTerm: '2026-S1',
  section: 'A',
};

function timetableRow(overrides: Partial<typeof input> = {}) {
  return tableRow(timetableEntry, {
    id: ENTRY_ID,
    ...input,
    ...overrides,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  });
}

function timetableResult(overrides: Partial<typeof input> = {}) {
  return neonResult(tableFields(timetableEntry), [timetableRow(overrides)]);
}

function emptyResult() {
  return neonResult([], []);
}

function rawResult(
  rows: unknown[][] = [],
  fields: Array<{ name: string; dataTypeID: number }> = [],
) {
  return {
    command: 'OK',
    rowCount: rows.length,
    rowAsArray: true,
    fields,
    rows,
  } as never;
}

function idResult() {
  return rawResult([[ENTRY_ID]], [{ name: 'id', dataTypeID: 2950 }]);
}

function conflictResult() {
  return neonResult(
    [
      { name: 'id', dataTypeID: 2950 },
      { name: 'course_id', dataTypeID: 2950 },
      { name: 'semester', dataTypeID: 23 },
    ],
    [['99999999-9999-4999-8999-999999999999', COURSE_ID, 3]],
  );
}

describe('timetable atomic writes at the Neon HTTP boundary', () => {
  let stub: NeonFetchStub | undefined;
  let auditAtRequestCount: number | undefined;

  beforeEach(() => {
    vi.resetAllMocks();
    auditAtRequestCount = undefined;
    vi.mocked(academicRepo.listOfferings).mockResolvedValue({ rows: [], total: 1 } as never);
    vi.mocked(academicRepo.listFacultySubjects).mockResolvedValue({ rows: [], total: 1 } as never);
    vi.mocked(writeAudit).mockImplementation(() => {
      auditAtRequestCount = stub?.requests.length;
      return Promise.resolve(undefined as never);
    });
  });

  afterEach(() => {
    if (stub) restoreNeonFetch(stub);
    stub = undefined;
  });

  it('takes the lock before a guarded insert and audits after commit', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(emptyResult()),
      () => neonBatchResponse([rawResult(), rawResult(), rawResult(), idResult(), timetableResult()]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await createTimetableEntry(ctx, input);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(5);
    expect(statements[0].query).toContain('pg_advisory_xact_lock');
    expect(statements[1].query).toContain('pg_advisory_xact_lock');
    expect(statements[2].query).toContain('pg_advisory_xact_lock');
    expect(statements[3].query).toContain('insert into "timetable_entry"');
    expect(statements[3].query).toContain('"subject_offering" as offering');
    expect(statements[3].query).toContain('"faculty_subject" as assignment');
    expect(statements[3].query).toContain('conflicting."faculty_id"');
    expect(statements[3].query).toContain('conflicting."room"');
    expect(statements[3].query).toContain('conflicting."section" is not distinct from');
    expect(stub.requests).toHaveLength(2);
    expect(writeAudit).toHaveBeenCalledTimes(1);
    expect(auditAtRequestCount).toBe(2);
  });

  it('updates under the lock with offering, assignment and all conflict guards', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(timetableResult()),
      () => neonResponse(emptyResult()),
      () => neonBatchResponse([rawResult(), rawResult(), rawResult(), idResult(), timetableResult({ room: 'R-202' })]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await updateTimetableEntry(ctx, ENTRY_ID, { room: 'R-202' });

    const statements = stub.batches[0].body.queries ?? [];
    expect(statements[0].query).toContain('pg_advisory_xact_lock');
    expect(statements[1].query).toContain('pg_advisory_xact_lock');
    expect(statements[2].query).toContain('pg_advisory_xact_lock');
    expect(statements[3].query).toContain('update "timetable_entry" as target');
    expect(statements[3].query).toContain('"subject_offering" as offering');
    expect(statements[3].query).toContain('"faculty_subject" as assignment');
    expect(statements[3].query).toContain('conflicting."faculty_id"');
    expect(statements[3].query).toContain('conflicting."room"');
    expect(statements[3].query).toContain('conflicting."section" is not distinct from');
    expect(statements[3].query).toContain('"updated_at" = now()');
    expect(writeAudit).toHaveBeenCalledTimes(1);
    expect(auditAtRequestCount).toBe(3);
  });

  it('revalidates a conditional update miss and emits no audit event', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(timetableResult()),
      () => neonResponse(emptyResult()),
      () => neonBatchResponse([rawResult(), rawResult(), rawResult(), rawResult(), timetableResult()]),
      () => neonResponse(timetableResult()),
      () => neonResponse(conflictResult()),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await expect(updateTimetableEntry(ctx, ENTRY_ID, { room: 'R-202' })).rejects.toMatchObject({
      code: 'TIMETABLE_CONFLICT',
      message: 'A conflicting entry already exists for this cohort or faculty member',
      details: { conflicts: [{ id: '99999999-9999-4999-8999-999999999999' }] },
    });

    expect(stub.batches).toHaveLength(1);
    expect(stub.batches[0].body.queries?.[0].query).toContain('pg_advisory_xact_lock');
    expect(stub.batches[0].body.queries?.[1].query).toContain('pg_advisory_xact_lock');
    expect(stub.batches[0].body.queries?.[2].query).toContain('pg_advisory_xact_lock');
    expect(writeAudit).not.toHaveBeenCalled();
    expect(auditAtRequestCount).toBeUndefined();
  });

  it('deletes under the same lock and audits only after the batch', async () => {
    stub = createNeonFetchDb([
      () => neonBatchResponse([rawResult(), rawResult(), rawResult(), idResult()]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await deleteTimetableEntry(ctx, ENTRY_ID);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(4);
    expect(statements[0].query).toContain('pg_advisory_xact_lock');
    expect(statements[1].query).toContain('pg_advisory_xact_lock');
    expect(statements[2].query).toContain('pg_advisory_xact_lock');
    expect(statements[3].query).toContain('delete from "timetable_entry"');
    expect(stub.requests).toHaveLength(1);
    expect(writeAudit).toHaveBeenCalledTimes(1);
    expect(auditAtRequestCount).toBe(1);
  });
});
