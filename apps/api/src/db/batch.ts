// Atomic multi-statement writes on the Neon HTTP driver.
//
// drizzle-orm/neon-http has no interactive transactions: `db.transaction()`
// throws "No transactions support in neon-http driver". `db.batch()` is the
// supported mechanism — every statement of the batch travels in ONE Neon
// SQL-over-HTTP request and the server runs them inside a single
// non-interactive Postgres transaction, so a failing statement rolls the
// whole batch back and nothing is partially persisted.
//
// Two consequences shape the callers:
// - the batch is non-interactive, so every value a later statement depends
//   on has to be generated before the batch is sent;
// - mandatory audit events are part of the batch so a failed audit write
//   rolls the business write back and a rolled-back write leaves no audit.

import { sql } from 'drizzle-orm';
import type { BatchItem, BatchResponse } from 'drizzle-orm/batch';
import type { Database } from './client';
import { DATABASE_DEADLINES } from '../lib/timeouts';

/** One statement of an atomic batch. */
export type AtomicStatement = BatchItem<'pg'>;

/** Per-statement results of an atomic batch, in submission order. */
export type AtomicResults<T extends readonly AtomicStatement[]> = BatchResponse<T>;

export interface DatabaseDeadlines {
  readonly statementMs: number;
  readonly lockMs: number;
}

/**
 * Runs every statement as one atomic write: a single Neon HTTP transaction
 * request, all statements committed together or none of them.
 */
export async function runAtomicBatch<T extends readonly AtomicStatement[]>(
  db: Database,
  statements: T,
  deadlines: DatabaseDeadlines = DATABASE_DEADLINES
): Promise<AtomicResults<T>> {
  if (statements.length === 0) {
    throw new Error('runAtomicBatch requires at least one statement');
  }
  for (const value of [deadlines.statementMs, deadlines.lockMs]) {
    if (!Number.isInteger(value) || value <= 0) {
      throw new Error('Database deadlines must be positive integers');
    }
  }

  const controlSource = sql.raw('(select 1) as campusos_deadline_control');
  const controls = [
    db
      .select({
        value: sql<string>`set_config('statement_timeout', ${String(deadlines.statementMs)} || 'ms', true)`,
      })
      .from(controlSource),
    db
      .select({
        value: sql<string>`set_config('lock_timeout', ${String(deadlines.lockMs)} || 'ms', true)`,
      })
      .from(controlSource),
  ] as unknown as AtomicStatement[];

  // The driver's generic signature expects a non-empty tuple of one single
  // statement type; the runtime contract it implements is the one documented
  // above, and the statements are built by the same query builders that
  // produce single-statement execution.
  const results = await db.batch(
    [...controls, ...statements] as unknown as Readonly<
      [BatchItem<'pg'>, ...BatchItem<'pg'>[]]
    >
  );
  return results.slice(controls.length) as unknown as AtomicResults<T>;
}
