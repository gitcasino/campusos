import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { runAtomicBatch } from './batch';
import { RequestTimeoutError } from '../lib/timeouts';
import {
  createNeonFetchDb,
  neonBatchResponse,
  neonResponse,
  neonResult,
  restoreNeonFetch,
} from '../test/neonFetch';

describe('database deadline plumbing', () => {
  it('passes the request abort signal to Neon HTTP fetch', async () => {
    const controller = new AbortController();
    const stub = createNeonFetchDb(
      [() => neonResponse(neonResult([{ name: 'value', dataTypeID: 23 }], [[1]]))],
      controller.signal
    );
    try {
      await stub.db.execute(sql`select 1 as value`);
      expect(stub.wireRequests[0].signal).toBe(controller.signal);
    } finally {
      restoreNeonFetch(stub);
    }
  });

  it('aborts an in-flight Neon request when the request signal aborts', async () => {
    const controller = new AbortController();
    const stub = createNeonFetchDb(
      [
        (request) =>
          new Promise<Response>((_resolve, reject) => {
            request.signal?.addEventListener('abort', () => reject(new Error('fetch aborted')));
          }),
      ],
      controller.signal
    );
    try {
      const pending = stub.db.execute(sql`select 1 as value`);
      void pending.then(
        () => undefined,
        () => undefined
      );
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      expect(stub.wireRequests).toHaveLength(1);
      controller.abort(new RequestTimeoutError(10_000));
      await expect(pending).rejects.toBeDefined();
    } finally {
      restoreNeonFetch(stub);
    }
  });

  it('sets transaction-local statement and lock timeouts before atomic statements', async () => {
    const stub = createNeonFetchDb([
      () =>
        neonBatchResponse([
          { fields: [{ name: 'value', dataTypeID: 23 }], rows: [[1]] },
        ]),
    ]);
    try {
      const results = await runAtomicBatch(
        stub.db,
        [
          stub.db
            .select({ value: sql<number>`1` })
            .from(sql.raw('(select 1) as campusos_value')),
        ],
        {
          statementMs: 10_000,
          lockMs: 5_000,
        }
      );

      expect(results).toHaveLength(1);
      const queries = stub.wireRequests[0].body.queries ?? [];
      expect(queries).toHaveLength(3);
      expect(queries[0].query).toContain("set_config('statement_timeout'");
      expect(queries[0].params).toEqual(['10000']);
      expect(queries[1].query).toContain("set_config('lock_timeout'");
      expect(queries[1].params).toEqual(['5000']);
      expect(stub.requests[0].body.queries).toHaveLength(1);
    } finally {
      restoreNeonFetch(stub);
    }
  });

  it('rejects invalid database deadline values', async () => {
    const stub = createNeonFetchDb([]);
    try {
      await expect(
        runAtomicBatch(stub.db, [stub.db.execute(sql`select 1 as value`)], {
          statementMs: 0,
          lockMs: 5_000,
        })
      ).rejects.toThrow(/positive integers/);
    } finally {
      restoreNeonFetch(stub);
    }
  });
});
