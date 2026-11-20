import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { facultySubject } from '@campusos/db';
import { FACULTY_SUBJECT_LOCK_KEY, OFFERING_LOCK_KEY } from '../db/offeringLock';
import type { AuthCtx } from '../lib/auth-context';
import { writeAudit } from '../lib/audit';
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
import { deleteFacultySubject } from './academic';

vi.mock('../lib/audit');

const ASSIGNMENT_ID = '11111111-1111-4111-8111-111111111111';
const FACULTY_ID = '22222222-2222-4222-8222-222222222222';
const SUBJECT_ID = '33333333-3333-4333-8333-333333333333';
const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');

function facultySubjectRow() {
  return tableRow(facultySubject, {
    id: ASSIGNMENT_ID,
    facultyId: FACULTY_ID,
    subjectId: SUBJECT_ID,
    createdAt: CREATED_AT,
  });
}

function rawResult() {
  return {
    command: 'OK',
    rowCount: 0,
    rowAsArray: true,
    fields: [],
    rows: [],
  } as never;
}

function idResult(id: string) {
  return {
    command: 'OK',
    rowCount: 1,
    rowAsArray: true,
    fields: [{ name: 'id', dataTypeID: 2950 }],
    rows: [[id]],
  } as never;
}

describe('faculty-subject removal at the Neon HTTP boundary', () => {
  let stub: NeonFetchStub | undefined;
  let auditAtRequestCount: number | undefined;

  beforeEach(() => {
    vi.resetAllMocks();
    auditAtRequestCount = undefined;
    vi.mocked(writeAudit).mockImplementation(() => {
      auditAtRequestCount = stub?.requests.length;
      return Promise.resolve(undefined as never);
    });
  });

  afterEach(() => {
    if (stub) restoreNeonFetch(stub);
    stub = undefined;
  });

  it('rejects deletion when a timetable entry depends on the assignment', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(neonResult(tableFields(facultySubject), [facultySubjectRow()])),
      () => neonResponse(neonResult([{ name: 'count', dataTypeID: 25 }], [['2']])),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await expect(deleteFacultySubject(ctx, ASSIGNMENT_ID)).rejects.toMatchObject({
      code: 'FACULTY_SUBJECT_HAS_TIMETABLE_ENTRIES',
      details: { timetableEntries: 2 },
    });

    expect(stub.batches).toHaveLength(0);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('guards the delete under both locks and audits only after commit', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(neonResult(tableFields(facultySubject), [facultySubjectRow()])),
      () => neonResponse(neonResult([{ name: 'count', dataTypeID: 25 }], [['0']])),
      () => neonBatchResponse([rawResult(), rawResult(), idResult(ASSIGNMENT_ID)]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await deleteFacultySubject(ctx, ASSIGNMENT_ID);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(3);
    expect(statements[0].params).toEqual([String(OFFERING_LOCK_KEY)]);
    expect(statements[1].params).toEqual([String(FACULTY_SUBJECT_LOCK_KEY)]);
    expect(statements[2].query).toContain('delete from "faculty_subject" as target');
    expect(statements[2].query).toContain('"timetable_entry" as dependent_entry');
    expect(auditAtRequestCount).toBe(3);
  });
});
