import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { circular } from '@campusos/db';
import { CIRCULAR_LOCK_KEY } from '../db/offeringLock';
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
import { deleteCircular } from './ops';

vi.mock('../lib/audit');

const CIRCULAR_ID = '11111111-1111-4111-8111-111111111111';
const AUTHOR_ID = '22222222-2222-4222-8222-222222222222';
const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');

const circularRow = (state: 'draft' | 'published') =>
  tableRow(circular, {
    id: CIRCULAR_ID,
    title: 'Notice',
    body: 'Body',
    authorId: AUTHOR_ID,
    state,
    publishedAt: state === 'published' ? CREATED_AT : null,
    expiresAt: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  });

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

describe('circular removal at the Neon HTTP boundary', () => {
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

  it('deletes drafts under the circular lock', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(neonResult(tableFields(circular), [circularRow('draft')])),
      () => neonBatchResponse([rawResult(), idResult(CIRCULAR_ID)]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await deleteCircular(ctx, CIRCULAR_ID);

    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(2);
    expect(statements[0].params).toEqual([String(CIRCULAR_LOCK_KEY)]);
    expect(statements[1].query).toContain('delete from "circular"');
    expect(statements[1].query).toContain('"circular"."state" = \'draft\'');
    expect(writeAudit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'circular.deleted' }));
    expect(auditAtRequestCount).toBe(2);
  });

  it('archives published circulars under the circular lock', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(neonResult(tableFields(circular), [circularRow('published')])),
      () => neonBatchResponse([rawResult(), idResult(CIRCULAR_ID)]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await deleteCircular(ctx, CIRCULAR_ID);

    const statements = stub.batches[0].body.queries ?? [];
    expect(statements[1].query).toContain('update "circular" set "state" = $1');
    expect(statements[1].query).toContain('"circular"."state" <> \'draft\'');
    expect(writeAudit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'circular.archived' }));
  });
});
