// Unit tests for the atomic batch helper.
//
// The wire format of a batch and its failure behaviour are covered end to end
// by services/people.atomic.test.ts (real Drizzle + real Neon client).

import { describe, expect, it, vi } from 'vitest';
import type { Database } from '../db/client';
import { runAtomicBatch } from './batch';

describe('runAtomicBatch', () => {
  it('refuses an empty statement list', async () => {
    const db = { batch: vi.fn() } as unknown as Database;
    await expect(runAtomicBatch(db, [])).rejects.toThrow(
      'runAtomicBatch requires at least one statement'
    );
    expect(db.batch).not.toHaveBeenCalled();
  });

  it('hands the statements to the driver and returns their results in order', async () => {
    const batch = vi.fn(async (items: readonly unknown[]) => [
      'control-1',
      'control-2',
      ...items.slice(2).map((_item, index) => `result-${index + 1}`),
    ]);
    const select = vi.fn(() => ({ from: vi.fn(() => ({})) }));
    const db = { select, batch } as unknown as Database;
    const statements = [{ sql: 'select 1' }, { sql: 'select 2' }] as never;

    const results = await runAtomicBatch(db, statements);

    expect(batch).toHaveBeenCalledTimes(1);
    const items = batch.mock.calls[0]?.[0] ?? [];
    expect(items).toHaveLength(4);
    expect(items.slice(2)).toEqual(statements);
    expect(select).toHaveBeenCalledTimes(2);
    expect(results).toEqual(['result-1', 'result-2']);
  });
});
