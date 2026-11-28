import { afterEach, describe, expect, it } from 'vitest';
import { circular } from '@campusos/db';
import { ADVISORY_RESOURCE_NAMESPACE, advisoryKey } from '../db/offeringLock';
import type { AuthCtx } from '../lib/auth-context';
import {
  createNeonFetchDb,
  neonBatchResponse,
  neonErrorResponse,
  neonResponse,
  neonResult,
  restoreNeonFetch,
  tableFields,
  type NeonFetchStub,
} from '../test/neonFetch';
import { tableRow } from '../repositories/recordingClient';
import { deleteCircular } from './ops';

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

  afterEach(() => {
    if (stub) restoreNeonFetch(stub);
    stub = undefined;
  });

  it('deletes drafts under the circular lock with a guarded audit in the same batch', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(neonResult(tableFields(circular), [circularRow('draft')])),
      () => neonBatchResponse([rawResult(), idResult(CIRCULAR_ID), rawResult()]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await deleteCircular(ctx, CIRCULAR_ID);

    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(3);
    expect(statements[0].params).toEqual([String(ADVISORY_RESOURCE_NAMESPACE), String(advisoryKey('circular', CIRCULAR_ID))]);
    expect(statements[1].query).toContain('delete from "circular"');
    expect(statements[1].query).toContain('"circular"."state" = \'draft\'');
    expect(statements[2].query).toContain('insert into "audit_event"');
    expect(statements[2].query).toContain('not exists (select 1 from "circular"');
    expect(statements[2].params).toContain('req-1');
    expect(stub.requests).toHaveLength(2);
  });

  it('archives published circulars with a post-state audit guard in the same batch', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(neonResult(tableFields(circular), [circularRow('published')])),
      () => neonBatchResponse([rawResult(), idResult(CIRCULAR_ID), rawResult()]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await deleteCircular(ctx, CIRCULAR_ID);

    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(3);
    expect(statements[1].query).toContain('update "circular" set "state" = $1');
    expect(statements[1].query).toContain('"circular"."state" <> \'draft\'');
    expect(statements[2].query).toContain('archived_circular."state" = \'archived\'');
    expect(statements[2].query).toContain('pg_current_xact_id()::xid');
    expect(statements[2].params).toContain('circular.archived');
  });

  it('rolls back the business write when the guarded audit statement fails', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(neonResult(tableFields(circular), [circularRow('draft')])),
      () => neonErrorResponse('forced audit failure'),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await expect(deleteCircular(ctx, CIRCULAR_ID)).rejects.toThrow(/forced audit failure/);

    expect(stub.batches).toHaveLength(1);
    const statements = stub.batches[0].body.queries ?? [];
    expect(statements).toHaveLength(3);
    expect(statements[1].query).toContain('delete from "circular"');
    expect(statements[2].query).toContain('insert into "audit_event"');
  });

  it('keeps both write guards when a conditional circular write misses', async () => {
    stub = createNeonFetchDb([
      () => neonResponse(neonResult(tableFields(circular), [circularRow('draft')])),
      () => neonBatchResponse([rawResult(), rawResult(), rawResult()]),
      () => neonResponse(neonResult(tableFields(circular), [circularRow('published')])),
      () => neonBatchResponse([rawResult(), idResult(CIRCULAR_ID), rawResult()]),
    ]);
    const ctx: AuthCtx = { db: stub.db, actorUserId: 'user-1', requestId: 'req-1', role: 'admin' };

    await deleteCircular(ctx, CIRCULAR_ID);

    expect(stub.batches[0].body.queries?.[2].query).toContain('not exists (select 1 from "circular"');
    expect(stub.batches[1].body.queries?.[2].query).toContain('archived_circular."state" = \'archived\'');
    expect(stub.batches[1].body.queries?.[2].query).toContain('pg_current_xact_id()::xid');
  });
});
