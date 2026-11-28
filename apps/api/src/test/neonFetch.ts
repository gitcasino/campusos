// Test-only helper: the production Neon HTTP client with its fetch boundary
// stubbed.
//
// The client is the real one (`neon()` from @neondatabase/serverless) driven
// by the real Drizzle query builder, so SQL text, bound parameters and the
// batch wire format are produced exactly as in production — including the
// single `{queries:[...]}` POST that makes a batch one server-side
// transaction. Only the HTTP round-trip is answered from a queue of canned
// responses, so a test can inject a failure where the real database would
// reject a statement.
//
// A request body carries `queries` when it is a batch and `query` when it is
// a single statement; the stub keeps both apart so a test can assert that
// (for example) an audit write travelled outside the batch.

import { neon } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import { getTableColumns, type Table } from 'drizzle-orm';
import * as schema from '@campusos/db';
import type { Database } from '../db/client';

export interface NeonField {
  name: string;
  dataTypeID: number;
}

export interface NeonRequest {
  url: string;
  signal?: AbortSignal;
  body: {
    queries?: Array<{ query: string; params: unknown[] }>;
    query?: string;
    params?: unknown[];
  };
}

export type NeonResponder = (_request: NeonRequest) => Response | Promise<Response>;

export interface NeonFetchStub {
  db: Database;
  /** Every request the client made, in call order. */
  requests: NeonRequest[];
  /** Raw wire requests, including transaction-local deadline setup statements. */
  wireRequests: NeonRequest[];
  /** Only the batch requests (`{queries:[...]}`). */
  batches: NeonRequest[];
  /** Only the single-statement requests (`{query, params}`). */
  statements: NeonRequest[];
}

/** Postgres type OIDs of the column kinds used in the CampusOS schema. */
const OID_BY_SQL_TYPE: Record<string, number> = {
  uuid: 2950,
  boolean: 16,
  integer: 23,
  smallint: 21,
  bigint: 20,
  timestamp: 1114,
  'timestamp with time zone': 1184,
  date: 1082,
};

/** Response metadata of a table, in the order the driver returns its columns. */
export function tableFields(table: Table): NeonField[] {
  return Object.entries(getTableColumns(table)).map(([key, column]) => ({
    name: column.name ?? key,
    dataTypeID: OID_BY_SQL_TYPE[column.getSQLType()] ?? 25,
  }));
}

/** A successful result set: column metadata plus rows in array mode. */
export function neonResult(fields: NeonField[], rows: unknown[][]) {
  return { command: 'INSERT', rowCount: rows.length, rowAsArray: true, fields, rows };
}

/** Response of a single-statement request. */
export function neonResponse(result: { fields: NeonField[]; rows: unknown[][] }): Response {
  return new Response(JSON.stringify(result), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

/** Response of a batch request: one result per statement, in order. */
export function neonBatchResponse(
  results: Array<{ fields: NeonField[]; rows: unknown[][] }>
): Response {
  return new Response(JSON.stringify({ results }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Failure of a statement: the SQL-over-HTTP API reports a rejected
 * transaction with HTTP 400 and the database error in the body.
 */
export function neonErrorResponse(message: string, code = 'XX000'): Response {
  return new Response(JSON.stringify({ message, code, severity: 'ERROR' }), {
    status: 400,
    headers: { 'content-type': 'application/json' },
  });
}

function isDeadlineControl(statement: { query: string; params: unknown[] }) {
  const query = statement.query.toLowerCase();
  return (
    query.includes("set_config('statement_timeout'") ||
    query.includes("set_config('lock_timeout'")
  ) && query.includes('true)');
}

function deadlineControlResult() {
  return { fields: [{ name: 'value', dataTypeID: 25 }], rows: [['']] };
}

function deadlineControlResults(count: number) {
  return Array.from({ length: count }, () => deadlineControlResult());
}

async function withDeadlineControlResults(response: Response, count: number): Promise<Response> {
  if (!response.ok || count === 0) return response;
  const payload = (await response.json()) as { results?: unknown[] };
  if (!Array.isArray(payload.results)) return response;
  return new Response(
    JSON.stringify({ results: [...deadlineControlResults(count), ...payload.results] }),
    { status: response.status, headers: { 'content-type': 'application/json' } }
  );
}

function visibleRequest(request: NeonRequest): NeonRequest {
  const queries = request.body.queries;
  if (!queries) return request;
  let offset = 0;
  while (offset < queries.length && isDeadlineControl(queries[offset])) offset += 1;
  if (offset === 0) return request;
  return {
    ...request,
    body: { ...request.body, queries: queries.slice(offset) },
  };
}

/**
 * Builds a real Drizzle database whose Neon client talks to `responders`
 * instead of the network. The global fetch is replaced for the lifetime of
 * the returned stub and restored by `restoreNeonFetch()`.
 */
export function createNeonFetchDb(
  responders: readonly NeonResponder[],
  signal?: AbortSignal
): NeonFetchStub {
  const requests: NeonRequest[] = [];
  const wireRequests: NeonRequest[] = [];
  let cursor = 0;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init: { body?: unknown; signal?: AbortSignal }) => {
    const body = JSON.parse(String(init.body ?? '{}')) as NeonRequest['body'];
    const request: NeonRequest = { url: String(input), signal: init.signal, body };
    wireRequests.push(request);
    requests.push(visibleRequest(request));
    let controls = 0;
    if (body.queries) {
      while (controls < body.queries.length && isDeadlineControl(body.queries[controls])) {
        controls += 1;
      }
    } else if (isDeadlineControl({ query: body.query ?? '', params: body.params ?? [] })) {
      return neonResponse(deadlineControlResult());
    }
    const responder = responders[cursor++];
    if (!responder) {
      throw new Error(
        `No responder queued for request #${cursor}: ${JSON.stringify(body).slice(0, 200)}`
      );
    }
    const response = await responder(request);
    return body.queries ? withDeadlineControlResults(response, controls) : response;
  }) as unknown as typeof fetch;

  const sql = neon(
    'postgresql://campusos:secret@db.test.example/campusos_test',
    signal ? { fetchOptions: { signal } } : undefined
  );
  const db = drizzle(sql, { schema });

  const stub: NeonFetchStub = {
    db,
    requests,
    wireRequests,
    get batches() {
      return requests.filter((request) => Array.isArray(request.body.queries));
    },
    get statements() {
      return requests.filter((request) => !Array.isArray(request.body.queries));
    },
  };

  (stub as { restore?: () => void }).restore = () => {
    globalThis.fetch = originalFetch;
  };
  return stub;
}

/** Restores the global fetch replaced by `createNeonFetchDb`. */
export function restoreNeonFetch(stub: NeonFetchStub): void {
  (stub as { restore?: () => void }).restore?.();
}
