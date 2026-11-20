import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { Client, Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { schema } from '@campusos/db';

interface GlobalSetupContext {
  provide: (_key: 'postgresUrl', _value: string) => void;
}

const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../../../db/migrations', import.meta.url));

let dataDir: string | undefined;
let rootDir: string | undefined;
let logFile: string | undefined;
let port: number | undefined;
let externalPostgresUrl: string | undefined;

function postgresBin(name: string) {
  const configured = process.env.POSTGRES_BIN_DIR;
  const discovered = execFileSync('pg_config', ['--bindir'], { encoding: 'utf8' }).trim();
  return join(configured || discovered, name);
}

function reservePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Could not reserve PostgreSQL port')));
        return;
      }
      const selected = address.port;
      server.close(() => resolve(selected));
    });
  });
}

function stopPostgres() {
  if (!dataDir) return;
  try {
    execFileSync(postgresBin('pg_ctl'), ['-D', dataDir, '-m', 'immediate', '-w', 'stop'], { stdio: 'pipe' });
  } catch {
    if (logFile) process.stderr.write(`postgres stop failed; log: ${logFile}\n`);
  }
}

function assertEphemeralTestUrl(url: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('CAMPUSOS_TEST_POSTGRES_URL must be a local PostgreSQL connection string');
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  const local = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  const scheme = parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:';
  if (!local || !scheme) {
    throw new Error('CAMPUSOS_TEST_POSTGRES_URL must point to a local ephemeral PostgreSQL instance');
  }
}

async function migrateDatabase(url: string) {
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    await migrate(drizzle(pool, { schema }), { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await pool.end();
  }
}

export async function setup({ provide }: GlobalSetupContext) {
  let url = process.env.CAMPUSOS_TEST_POSTGRES_URL;

  if (url) {
    assertEphemeralTestUrl(url);
    externalPostgresUrl = url;
  } else {
    rootDir = mkdtempSync(join(tmpdir(), 'campusos-pg-'));
    dataDir = join(rootDir, 'data');
    const socketDir = join(rootDir, 'socket');
    logFile = join(rootDir, 'postgres.log');
    mkdirSync(socketDir, { recursive: true });
    port = await reservePort();

    execFileSync(postgresBin('initdb'), [
      '-D', dataDir,
      '-U', 'postgres',
      '--auth=trust',
      '--no-locale',
      '--encoding=UTF8',
    ], { stdio: 'pipe' });

    execFileSync(postgresBin('pg_ctl'), [
      '-D', dataDir,
      '-l', logFile,
      '-o', `-p ${port} -h 127.0.0.1 -k ${socketDir} -F`,
      '-w',
      'start',
    ], { stdio: 'pipe' });

    const admin = new Client({
      connectionString: `postgresql://postgres@127.0.0.1:${port}/postgres`,
    });
    await admin.connect();
    await admin.query('create database campusos_integration');
    await admin.end();

    url = `postgresql://postgres@127.0.0.1:${port}/campusos_integration`;
    process.env.CAMPUSOS_TEST_POSTGRES_URL = url;
  }

  await migrateDatabase(url);
  provide('postgresUrl', url);
}

export async function teardown() {
  if (externalPostgresUrl) {
    externalPostgresUrl = undefined;
    return;
  }
  stopPostgres();
  if (rootDir) rmSync(rootDir, { recursive: true, force: true });
  dataDir = undefined;
  rootDir = undefined;
  logFile = undefined;
  port = undefined;
}
