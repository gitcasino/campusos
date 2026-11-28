import { Pool, types as pgTypes, type QueryResult } from 'pg';
import * as drizzleUtils from 'drizzle-orm/utils';
import { drizzle } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';
import { inject } from 'vitest';
import { schema } from '@campusos/db';
import type { AtomicStatement } from '../../src/db/batch';
import type { Database } from '../../src/db/client';

const mapResultRow = (drizzleUtils as unknown as {
  mapResultRow: (_columns: never, _row: unknown[], _joins: Record<string, boolean> | undefined) => unknown;
}).mapResultRow;

declare module 'vitest' {
  interface ProvidedContext {
    postgresUrl: string;
  }
}

type QueryLike = { sql: string; params?: readonly unknown[] };

interface PreparedLike {
  getQuery: () => QueryLike;
  fields?: readonly unknown[];
  joinsNotNullableMap?: Record<string, boolean>;
  customResultMapper?: (_rows: unknown[]) => unknown;
  mapResult?: (_result: unknown, _isFromBatch?: boolean) => unknown;
}

const pgDialect = new PgDialect();

function preparedFor(statement: AtomicStatement): PreparedLike {
  const candidate = statement as unknown as {
    _prepare?: () => PreparedLike;
    getQuery?: () => QueryLike;
    getSQL?: () => unknown;
    toSQL?: () => QueryLike;
  };
  if (typeof candidate._prepare === 'function') return candidate._prepare();
  if (typeof candidate.getQuery === 'function') return candidate as PreparedLike;
  if (typeof candidate.getSQL === 'function') {
    const query = pgDialect.sqlToQuery(candidate.getSQL() as never);
    return { getQuery: () => ({ sql: query.sql, params: query.params }) };
  }
  if (typeof candidate.toSQL === 'function') {
    return { getQuery: candidate.toSQL.bind(candidate) };
  }
  throw new Error('Unsupported batch statement');
}

function typeParser(typeId: number, format?: string) {
  const preserveStringTypes = new Set<number>([
    pgTypes.builtins.TIMESTAMPTZ,
    pgTypes.builtins.TIMESTAMP,
    pgTypes.builtins.DATE,
    pgTypes.builtins.INTERVAL,
    1231,
    1115,
    1185,
    1187,
    1182,
  ]);
  return preserveStringTypes.has(typeId)
    ? (value: unknown) => value
    : pgTypes.getTypeParser(typeId, format as never);
}

function resultFor(prepared: PreparedLike, result: QueryResult) {
  if (prepared.fields) {
    if (prepared.customResultMapper) return prepared.customResultMapper(result.rows);
    return result.rows.map((row) => mapResultRow(prepared.fields as never, row, prepared.joinsNotNullableMap));
  }
  if (prepared.mapResult) return prepared.mapResult(result, true);
  return result;
}

export interface LocalSession {
  db: Database;
  close: () => Promise<void>;
}

export function postgresUrl() {
  return inject('postgresUrl');
}

export function createSession(url = postgresUrl(), max = 4): LocalSession {
  const pool = new Pool({ connectionString: url, max });
  const db = drizzle(pool, { schema });

  const batch = async (statements: readonly AtomicStatement[]) => {
    const client = await pool.connect();
    try {
      await client.query('begin');
      const results: unknown[] = [];
      for (const statement of statements) {
        const prepared = preparedFor(statement);
        const query = prepared.getQuery();
        const result = await client.query({
          text: query.sql,
          values: query.params as unknown[] | undefined,
          rowMode: 'array',
          types: { getTypeParser: typeParser },
        }) as QueryResult;
        results.push(resultFor(prepared, result));
      }
      await client.query('commit');
      return results;
    } catch (error) {
      try {
        await client.query('rollback');
      } catch (rollbackError) {
        void rollbackError;
      }
      throw error;
    } finally {
      client.release();
    }
  };

  Object.assign(db, { batch });

  return {
    db: db as unknown as Database,
    close: () => pool.end(),
  };
}

export async function withSessions<T>(
  count: number,
  run: (_sessions: LocalSession[]) => Promise<T>
): Promise<T> {
  const sessions = Array.from({ length: count }, () => createSession());
  try {
    return await run(sessions);
  } finally {
    await Promise.all(sessions.map((session) => session.close()));
  }
}
