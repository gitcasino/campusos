import { randomBytes } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { URL } from 'node:url';
import { Client, Pool } from 'pg';
import {
  MigrationValidationError,
  assertEphemeralTestUrl,
  defaultMigrationsDir,
  readMigrationSet,
  redactUrls,
  type ValidatedMigrationSet,
} from './migration-gate';
import { schema } from './schema/index';
import { assertPostgresSchemaMatchesMigrations } from './schema-drift';

export interface MigrationValidationResult {
  migrations: number;
  ledgerRows: number;
  tables: number;
  schemaDrift: 'ok';
}

export interface LedgerInspection {
  applied: string[];
  missing: string[];
  unexpected: string[];
  pending: string[];
}

function throwValidation(message: string): never {
  throw new MigrationValidationError(message);
}

function disposableUrl(adminUrl: string, databaseName: string) {
  const parsed = new URL(adminUrl);
  parsed.pathname = `/${databaseName}`;
  return parsed.toString();
}

async function dropDisposableDatabase(adminUrl: string, databaseName: string) {
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(
      'select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()',
      [databaseName],
    );
    await admin.query(`drop database if exists "${databaseName}"`);
  } finally {
    await admin.end();
  }
}

export async function withDisposableDatabase<T>(
  adminUrl: string,
  run: (_databaseUrl: string) => Promise<T>,
): Promise<T> {
  const safeAdminUrl = assertEphemeralTestUrl(adminUrl);
  const databaseName = `campusos_migration_gate_${randomBytes(8).toString('hex')}`;
  const admin = new Client({ connectionString: safeAdminUrl });
  await admin.connect();
  try {
    await admin.query(`create database "${databaseName}"`);
  } finally {
    await admin.end();
  }

  try {
    return await run(disposableUrl(safeAdminUrl, databaseName));
  } finally {
    await dropDisposableDatabase(safeAdminUrl, databaseName);
  }
}

async function runMigration(db: ReturnType<typeof drizzle>, migrationsDir: string) {
  try {
    await migrate(db, { migrationsFolder: migrationsDir });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throwValidation(`migration application failed: ${redactUrls(message)}`);
  }
}

export async function applyMigrations(databaseUrl: string, migrationsDir = defaultMigrationsDir()) {
  readMigrationSet(migrationsDir);
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const db = drizzle(pool, { schema });
  try {
    await runMigration(db, migrationsDir);
  } finally {
    await pool.end();
  }
}

async function readLedgerHashes(db: ReturnType<typeof drizzle>) {
  const result = await db.execute(sql`
    select hash from drizzle.__drizzle_migrations
    order by created_at::bigint, id
  `);
  return (result.rows as Array<{ hash: string }>).map((row) => row.hash);
}

export function inspectLedgerHashes(hashes: string[], validated: ValidatedMigrationSet): LedgerInspection {
  const used = new Set<number>();
  const missing: string[] = [];
  const applied: string[] = [];

  for (const file of validated.files) {
    const index = hashes.findIndex((hash, position) => !used.has(position) && hash === file.hash);
    if (index === -1) {
      missing.push(file.tag);
      continue;
    }
    used.add(index);
    applied.push(file.hash);
  }

  const unexpected = hashes.filter((_hash, index) => !used.has(index));
  return { applied, missing, unexpected, pending: missing };
}

function assertLedger(hashes: string[], validated: ValidatedMigrationSet) {
  const inspection = inspectLedgerHashes(hashes, validated);
  if (inspection.missing.length === 0 && inspection.unexpected.length === 0) return;
  throwValidation(
    `migration ledger drift: missing=[${inspection.missing.join(', ')}] unexpected=[${inspection.unexpected.join(', ')}]`,
  );
}

export async function inspectMigrationLedger(
  databaseUrl: string,
  migrationsDir = defaultMigrationsDir(),
): Promise<LedgerInspection> {
  const validated = readMigrationSet(migrationsDir);
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    return inspectLedgerHashes(await readLedgerHashes(drizzle(pool, { schema })), validated);
  } finally {
    await pool.end();
  }
}

async function verifyCurrentSchema(db: ReturnType<typeof drizzle>) {
  const result = await db.execute(sql`
    select count(*)::text as count
    from information_schema.tables
    where table_schema = 'public' and table_type = 'BASE TABLE'
  `);
  const tableCount = Number((result.rows as Array<{ count: string }>)[0]?.count);
  const expectedTables = Object.keys(schema).length;
  if (tableCount !== expectedTables) {
    throwValidation(`restored schema has ${tableCount} base tables; expected ${expectedTables}`);
  }

  for (const table of Object.values(schema) as unknown as PgTable[]) {
    await db.select().from(table).limit(0);
  }
  return tableCount;
}

export async function validateDatabaseAtUrl(
  databaseUrl: string,
  migrationsDir = defaultMigrationsDir(),
): Promise<MigrationValidationResult> {
  const validated = readMigrationSet(migrationsDir);
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const db = drizzle(pool, { schema });
  try {
    await runMigration(db, migrationsDir);
    assertLedger(await readLedgerHashes(db), validated);
    await runMigration(db, migrationsDir);
    assertLedger(await readLedgerHashes(db), validated);
    await assertPostgresSchemaMatchesMigrations(pool, migrationsDir);
    const tables = await verifyCurrentSchema(db);
    return {
      migrations: validated.files.length,
      ledgerRows: validated.files.length,
      tables,
      schemaDrift: 'ok',
    };
  } finally {
    await pool.end();
  }
}

export async function validateMigrationsAgainstDisposableDatabase(options: {
  adminUrl: string;
  migrationsDir?: string;
}): Promise<MigrationValidationResult> {
  const safeAdminUrl = assertEphemeralTestUrl(options.adminUrl);
  const migrationsDir = options.migrationsDir ?? defaultMigrationsDir();
  readMigrationSet(migrationsDir);
  return withDisposableDatabase(safeAdminUrl, (databaseUrl) =>
    validateDatabaseAtUrl(databaseUrl, migrationsDir),
  );
}
