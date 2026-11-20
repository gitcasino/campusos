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
// - audit events are deliberately not part of the batch: spec.md §5.12
//   requires a failed audit write not to roll back a successful business
//   action, so audit writes stay best-effort and outside the transaction.

import type { BatchItem, BatchResponse } from 'drizzle-orm/batch';
import type { Database } from './client';

/** One statement of an atomic batch. */
export type AtomicStatement = BatchItem<'pg'>;

/** Per-statement results of an atomic batch, in submission order. */
export type AtomicResults<T extends readonly AtomicStatement[]> = BatchResponse<T>;

/**
 * Runs every statement as one atomic write: a single Neon HTTP transaction
 * request, all statements committed together or none of them.
 */
export async function runAtomicBatch<T extends readonly AtomicStatement[]>(
  db: Database,
  statements: T
): Promise<AtomicResults<T>> {
  if (statements.length === 0) {
    throw new Error('runAtomicBatch requires at least one statement');
  }
  // The driver's generic signature expects a non-empty tuple of one single
  // statement type; the runtime contract it implements is the one documented
  // above, and the statements are built by the same query builders that
  // produce single-statement execution.
  const results = await db.batch(
    statements as unknown as Readonly<[BatchItem<'pg'>, ...BatchItem<'pg'>[]]>
  );
  return results as unknown as AtomicResults<T>;
}
