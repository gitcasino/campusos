import { fileURLToPath, URL } from 'node:url';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { readMigrationSet } from '../../../../db/migration-gate';
import {
  applyMigrations,
  inspectMigrationLedger,
  withDisposableDatabase,
} from '../../../../db/migration-database';
import { assertPostgresSchemaMatchesMigrations } from '../../../../db/schema-drift';
import { runRollbackExperiment } from '../../../../db/rollback';
import { postgresUrl } from './db';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../../db/migrations/', import.meta.url));

async function withAppliedDatabase(run: (_databaseUrl: string, _pool: Pool) => Promise<void>) {
  await withDisposableDatabase(postgresUrl(), async (databaseUrl) => {
    await applyMigrations(databaseUrl, MIGRATIONS_DIR);
    const pool = new Pool({ connectionString: databaseUrl, max: 1 });
    try {
      await run(databaseUrl, pool);
    } finally {
      await pool.end();
    }
  });
}

describe('schema drift against disposable PostgreSQL', () => {
  it('detects a missing unique constraint', async () => {
    await withAppliedDatabase(async (_databaseUrl, pool) => {
      await pool.query('alter table "result" drop constraint "result_student_subject_assessment_unique"');
      await expect(assertPostgresSchemaMatchesMigrations(pool, MIGRATIONS_DIR)).rejects.toThrow(
        /database schema drifted/,
      );
    });
  });

  it('detects a missing index', async () => {
    await withAppliedDatabase(async (_databaseUrl, pool) => {
      await pool.query('drop index "user_email_idx"');
      await expect(assertPostgresSchemaMatchesMigrations(pool, MIGRATIONS_DIR)).rejects.toThrow(
        /database schema drifted/,
      );
    });
  });

  it('detects a missing extension', async () => {
    await withAppliedDatabase(async (_databaseUrl, pool) => {
      await pool.query('drop extension if exists btree_gist cascade');
      await expect(assertPostgresSchemaMatchesMigrations(pool, MIGRATIONS_DIR)).rejects.toThrow(
        /database schema drifted/,
      );
    });
  });

  it('reports missing and unexpected ledger entries', async () => {
    await withAppliedDatabase(async (databaseUrl, pool) => {
      const validated = readMigrationSet(MIGRATIONS_DIR);
      const last = validated.files[validated.files.length - 1];
      if (!last) throw new Error('migration set is empty');
      await pool.query('delete from drizzle.__drizzle_migrations where hash = $1', [last.hash]);
      await pool.query(
        'insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, $2)',
        ['unexpected-ledger-hash', Date.now()],
      );

      const inspection = await inspectMigrationLedger(databaseUrl, MIGRATIONS_DIR);
      expect(inspection.missing).toContain(last.tag);
      expect(inspection.unexpected).toContain('unexpected-ledger-hash');
      expect(inspection.pending).toContain(last.tag);
    });
  });
});

describe('rollback experiments', () => {
  it('refuses to start without explicit rollback consent', async () => {
    await expect(
      runRollbackExperiment({
        adminUrl: postgresUrl(),
        allowRollback: false,
        env: {},
      }),
    ).rejects.toThrow(/allowRollback/);
  });

  it('runs a reversible marker operation on an explicitly disposable database', async () => {
    const result = await runRollbackExperiment({
      adminUrl: postgresUrl(),
      allowRollback: true,
      env: {},
    });
    expect(result).toEqual({
      experiment: 'ok',
      migrationsApplied: 4,
      markerCreated: true,
      markerRemoved: true,
    });
  });
});
