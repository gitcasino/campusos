import { Client } from 'pg';
import { URL } from 'node:url';
import {
  MigrationValidationError,
  assertEphemeralTestUrl,
  defaultMigrationsDir,
  redactUrls,
} from './migration-gate';
import { applyMigrations, withDisposableDatabase } from './migration-database';

export interface RollbackExperimentResult {
  experiment: 'ok';
  migrationsApplied: number;
  markerCreated: boolean;
  markerRemoved: boolean;
}

function fail(message: string): never {
  throw new MigrationValidationError(message);
}

function disposableDatabaseName(databaseUrl: string): string {
  const parsed = new URL(databaseUrl);
  return decodeURIComponent(parsed.pathname.slice(1));
}

export function assertDisposableRollbackUrl(
  databaseUrl: string | undefined,
  options: {
    allowRollback?: boolean;
    env?: NodeJS.ProcessEnv;
  } = {},
): string {
  const env = options.env ?? process.env;
  if (options.allowRollback !== true && env.CAMPUSOS_ALLOW_ROLLBACK_EXPERIMENT !== '1') {
    fail('rollback experiments require explicit allowRollback consent');
  }
  const safeUrl = assertEphemeralTestUrl(databaseUrl, env);
  const name = disposableDatabaseName(safeUrl);
  if (!/^campusos_(migration_gate|rollback)_[a-z0-9_-]+$/i.test(name)) {
    fail('rollback experiments require an explicitly disposable database');
  }
  return safeUrl;
}

export async function runRollbackExperiment(options: {
  adminUrl: string;
  allowRollback?: boolean;
  env?: NodeJS.ProcessEnv;
  migrationsDir?: string;
}): Promise<RollbackExperimentResult> {
  const env = options.env ?? process.env;
  const safeAdminUrl = assertEphemeralTestUrl(options.adminUrl, env);
  if (options.allowRollback !== true && env.CAMPUSOS_ALLOW_ROLLBACK_EXPERIMENT !== '1') {
    fail('rollback experiments require explicit allowRollback consent');
  }
  const migrationsDir = options.migrationsDir ?? defaultMigrationsDir();

  return withDisposableDatabase(safeAdminUrl, async (databaseUrl) => {
    assertDisposableRollbackUrl(databaseUrl, { allowRollback: true, env });
    await applyMigrations(databaseUrl, migrationsDir);

    const client = new Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      await client.query('set statement_timeout = 10000');
      await client.query('set lock_timeout = 5000');
      await client.query('alter table "rate_limit_counter" add column if not exists "rollback_probe" text');

      const created = await client.query<{ exists: boolean }>(
        `select exists(
          select 1
          from information_schema.columns
          where table_schema = 'public' and table_name = 'rate_limit_counter' and column_name = 'rollback_probe'
        ) as exists`,
      );
      if (!created.rows[0]?.exists) fail('rollback experiment did not create its marker column');

      await client.query('alter table "rate_limit_counter" drop column if exists "rollback_probe"');
      const removed = await client.query<{ exists: boolean }>(
        `select exists(
          select 1
          from information_schema.columns
          where table_schema = 'public' and table_name = 'rate_limit_counter' and column_name = 'rollback_probe'
        ) as exists`,
      );
      if (removed.rows[0]?.exists) fail('rollback experiment did not remove its marker column');

      return {
        experiment: 'ok' as const,
        migrationsApplied: 4,
        markerCreated: true,
        markerRemoved: true,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      fail(`rollback experiment failed: ${redactUrls(message)}`);
    } finally {
      await client.end();
    }
  });
}
