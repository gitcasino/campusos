// Test-only helper for repository tests: a recording Neon HTTP client.
//
// Repository functions accept the real Drizzle `Database` built over the
// Neon serverless driver. This helper keeps that real query builder in the
// loop — SQL text and parameters are produced by Drizzle exactly as in
// production — while the external HTTP round-trip is answered from a FIFO
// queue of fixtures. Tests therefore assert on the SQL Drizzle actually
// emits, the parameters it binds, and the decoded row shapes, without
// requiring a live database. Not used by production code.

import type { NeonQueryFunction } from '@neondatabase/serverless';
import { getTableColumns, type Table } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/neon-http';
import * as schema from '@campusos/db';
import type { Database } from '../db/client';

export interface RecordedQuery {
  sql: string;
  params: unknown[];
}

/**
 * One queued answer: result rows in driver (array) shape, or an Error to
 * throw from the client. Queries with no queued fixture fail loudly.
 */
export type Fixture = unknown[][] | Error;

export interface RecordingDb {
  db: Database;
  /** Every query the fake client received, in call order. */
  queries: RecordedQuery[];
  /** Queued fixtures not yet consumed. */
  remaining(): number;
}

/** Builds a real Drizzle db answering each query from the next fixture (FIFO). */
export function createRecordingDb(fixtures: readonly Fixture[]): RecordingDb {
  const queries: RecordedQuery[] = [];
  let cursor = 0;
  const execute = async (sql: string, params: unknown[]) => {
    if (
      sql.includes("set_config('statement_timeout'") ||
      sql.includes("set_config('lock_timeout'")
    ) {
      return { rows: [['']] };
    }
    const index = cursor++;
    queries.push({ sql, params });
    const fixture = fixtures[index];
    if (fixture === undefined) {
      throw new Error(`No fixture queued for query #${index + 1}: ${sql}`);
    }
    if (fixture instanceof Error) throw fixture;
    return { rows: fixture };
  };
  const query = (sql: string, params: unknown[]) => {
    let pending: Promise<{ rows: unknown[][] }> | undefined;
    const promise = {
      queryData: { query: sql, params },
      then(onFulfilled?: unknown, onRejected?: unknown) {
        pending ??= execute(sql, params);
        return pending.then(onFulfilled as never, onRejected as never);
      },
      catch(onRejected?: unknown) {
        return promise.then(undefined, onRejected);
      },
    };
    return promise;
  };
  const client = execute as unknown as NeonQueryFunction<false, false>;
  const fake = client as unknown as {
    query: typeof query;
    transaction: (_statements: Array<{ queryData: { query: string; params: unknown[] } }>) => Promise<Array<{ rows: unknown[][] }>>;
  };
  fake.query = query;
  fake.transaction = async (statements) => {
    const results: Array<{ rows: unknown[][] }> = [];
    for (const statement of statements) {
      const { query: sql, params } = statement.queryData;
      results.push(await execute(sql, params));
    }
    return results;
  };
  return {
    db: drizzle(client, { schema }),
    queries,
    remaining: () => Math.max(0, fixtures.length - cursor),
  };
}

/**
 * One result row for a full-table select/returning: cells in the table's
 * schema column order, with omitted columns filled as null.
 */
export function tableRow(table: Table, values: Record<string, unknown> = {}): unknown[] {
  const columns = getTableColumns(table);
  return Object.keys(columns).map((key) => (values[key] === undefined ? null : values[key]));
}

/** One result row of explicit cells (for explicit projections). */
export function oneRow(...cells: unknown[]): unknown[] {
  return cells;
}

/** One `count(*)` result row (repositories convert with Number()). */
export function countRow(count: number): unknown[] {
  return [String(count)];
}
