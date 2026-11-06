// Self-tests for the recording Neon HTTP client helper used by the
// repository tests. Each test drives real Drizzle queries through the
// fake client so the FIFO, recording, and error behaviours are verified
// against the same code paths the repository tests will exercise.

import { describe, expect, it } from 'vitest';
import { DrizzleQueryError, eq, sql } from 'drizzle-orm';
import { user } from '@campusos/db';
import { countRow, createRecordingDb, oneRow, tableRow } from './recordingClient';

describe('createRecordingDb', () => {
  it('answers sequential queries from the fixture queue in FIFO order', async () => {
    const { db } = createRecordingDb([[oneRow('u1')], [oneRow('u2')]]);
    const first = await db.select({ id: user.id }).from(user).limit(1);
    const second = await db.select({ id: user.id }).from(user).limit(1);
    expect(first).toEqual([{ id: 'u1' }]);
    expect(second).toEqual([{ id: 'u2' }]);
  });

  it('records the SQL and parameters of every query it receives', async () => {
    const { db, queries } = createRecordingDb([[oneRow('u1')], [countRow(1)]]);
    await db.select({ id: user.id }).from(user).where(eq(user.id, 'u1')).limit(1);
    await db.select({ count: sql<string>`count(*)` }).from(user);
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('from "user"');
    expect(queries[0].sql).toContain('"id" = $1');
    expect(queries[0].sql).toContain('limit $2');
    expect(queries[0].params).toEqual(['u1', 1]);
    expect(queries[1].sql).toContain('count(*)');
    expect(queries[1].params).toEqual([]);
  });

  it('throws a descriptive error when a query has no queued fixture', async () => {
    const { db, queries } = createRecordingDb([]);
    let caught: unknown;
    try {
      await db.select().from(user).limit(1);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DrizzleQueryError);
    const cause = (caught as DrizzleQueryError).cause as Error;
    expect(cause.message).toContain('No fixture queued for query #1');
    expect(cause.message).toContain('from "user"');
    expect(queries).toHaveLength(1);
  });

  it('rethrows a queued Error fixture as the query failure', async () => {
    const boom = new Error('boom');
    const { db } = createRecordingDb([boom]);
    let caught: unknown;
    try {
      await db.select().from(user).limit(1);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DrizzleQueryError);
    expect((caught as DrizzleQueryError).cause).toBe(boom);
  });

  it('tracks unconsumed fixtures with remaining()', async () => {
    const { db, remaining } = createRecordingDb([[oneRow('u1')], [countRow(1)]]);
    expect(remaining()).toBe(2);
    await db.select({ id: user.id }).from(user).limit(1);
    expect(remaining()).toBe(1);
    await db.select({ count: sql<string>`count(*)` }).from(user);
    expect(remaining()).toBe(0);
  });

  it('supports raw (no-returning) statements such as delete', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await db.delete(user).where(eq(user.id, 'u1'));
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('delete from "user"');
    expect(queries[0].params).toEqual(['u1']);
  });
});

describe('tableRow', () => {
  it('orders cells by schema column order and fills omitted columns with null', async () => {
    const { db } = createRecordingDb([[tableRow(user, { id: 'u1', name: 'Ada', email: 'ada@example.com' })]]);
    const rows = await db.select().from(user).limit(1);
    expect(rows).toEqual([
      {
        id: 'u1',
        name: 'Ada',
        email: 'ada@example.com',
        emailVerified: null,
        image: null,
        role: null,
        bio: null,
        phone: null,
        disabledAt: null,
        createdAt: null,
        updatedAt: null,
      },
    ]);
  });

  it('keeps provided values, including null, as given', async () => {
    const { db } = createRecordingDb([[tableRow(user, { id: 'u1', name: 'Ada', email: 'a@x.y', bio: null })]]);
    const rows = await db.select().from(user).limit(1);
    expect(rows[0]).toMatchObject({ id: 'u1', bio: null });
  });
});

describe('oneRow / countRow', () => {
  it('builds a single row of explicit cells', () => {
    expect(oneRow('a', 1, null)).toEqual(['a', 1, null]);
  });

  it('builds a count row the repository Number() conversion accepts', async () => {
    const { db } = createRecordingDb([[countRow(42)]]);
    const [{ count }] = await db.select({ count: sql<string>`count(*)` }).from(user);
    expect(Number(count)).toBe(42);
  });
});
