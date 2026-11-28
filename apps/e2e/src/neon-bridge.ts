import { createServer, type IncomingMessage, type Server } from 'node:http';
import { Pool, type PoolClient, type QueryResult } from 'pg';

const BRIDGE_HOST = '127.0.0.1';
const BRIDGE_PORT = 8788;

interface NeonQuery {
  query: string;
  params?: string[];
}

interface NeonRequest {
  query?: string;
  params?: string[];
  queries?: NeonQuery[];
}

interface NeonField {
  name: string;
  dataTypeID: number;
}

interface NeonResponse {
  fields: NeonField[];
  rows: Array<Array<string | null>>;
  rowCount: number | null;
  command: string;
}

function rawValue(value: unknown, dataTypeID?: number): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    if (dataTypeID === 1082) {
      const year = value.getFullYear();
      const month = String(value.getMonth() + 1).padStart(2, '0');
      const day = String(value.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    }
    return value.toISOString();
  }
  if (Buffer.isBuffer(value)) return `\\x${value.toString('hex')}`;
  if (typeof value === 'boolean') return value ? 't' : 'f';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function toNeonResponse(result: QueryResult): NeonResponse {
  const fields = result.fields.map((field) => ({
    name: field.name,
    dataTypeID: Number(field.dataTypeID),
  }));
  return {
    fields,
    rows: result.rows.map((row) => fields.map((field) => rawValue((row as Record<string, unknown>)[field.name], field.dataTypeID))),
    rowCount: result.rowCount,
    command: result.command,
  };
}

async function readBody(request: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of request) {
    body += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
  }
  return body;
}

function safeBatchOptions(headers: IncomingMessage['headers']) {
  const isolationValues = new Set(['read committed', 'repeatable read', 'serializable']);
  const rawIsolation = headers['neon-batch-isolation-level'];
  const isolation = Array.isArray(rawIsolation) ? rawIsolation[0] : rawIsolation;
  const readOnly = headers['neon-batch-read-only'] === 'true';
  const deferrable = headers['neon-batch-deferrable'] === 'true';
  const clauses = ['begin'];
  if (isolation && isolationValues.has(isolation.toLowerCase())) {
    clauses.push(`isolation level ${isolation}`);
  }
  if (readOnly) clauses.push('read only');
  if (deferrable) clauses.push('deferrable');
  return clauses.join(' ');
}

function errorPayload(error: unknown) {
  const err = error as { message?: string; code?: string; detail?: string; hint?: string; position?: string };
  return {
    message: err?.message ?? 'Database query failed',
    code: err?.code,
    detail: err?.detail,
    hint: err?.hint,
    position: err?.position,
  };
}

export async function startNeonBridge(databaseUrl: string) {
  const pool = new Pool({ connectionString: databaseUrl, max: 10 });
  let client: PoolClient;
  try {
    client = await pool.connect();
    client.release();
  } catch (error) {
    await pool.end();
    throw error;
  }

  const server: Server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/sql') {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ message: 'Not found' }));
      return;
    }

    let connection: PoolClient | undefined;
    try {
      const body = JSON.parse(await readBody(request)) as NeonRequest;
      connection = await pool.connect();
      let result: NeonResponse;

      if (Array.isArray(body.queries)) {
        await connection.query(safeBatchOptions(request.headers));
        try {
          const results: NeonResponse[] = [];
          for (const item of body.queries) {
            results.push(
              toNeonResponse(
                await connection.query({
                  text: item.query,
                  values: item.params ?? [],
                }),
              ),
            );
          }
          await connection.query('commit');
          result = { fields: [], rows: [], rowCount: null, command: 'BATCH' };
          Object.assign(result, { results });
        } catch (error) {
          await connection.query('rollback').catch(() => undefined);
          throw error;
        }
      } else {
        if (typeof body.query !== 'string') {
          throw new Error('Neon bridge received a request without a query');
        }
        result = toNeonResponse(
          await connection.query({
            text: body.query,
            values: body.params ?? [],
          }),
        );
      }

      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(result));
    } catch (error) {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify(errorPayload(error)));
    } finally {
      connection?.release();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(BRIDGE_PORT, BRIDGE_HOST, () => {
      server.off('error', reject);
      resolve();
    });
  });

  return {
    url: `http://${BRIDGE_HOST}:${BRIDGE_PORT}/sql`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      await pool.end();
    },
  };
}
