import process from 'node:process';
import {
  defaultMigrationsDir,
  redactUrls,
  readMigrationSet,
  testUrlFromEnvironment,
} from '../migration-gate';
import { validateMigrationsAgainstDisposableDatabase } from '../migration-database';
import { assertCurrentSchemaMatchesMigrations } from '../schema-drift';

function optionValue(args: string[], name: string) {
  const exact = args.indexOf(name);
  if (exact >= 0) return args[exact + 1];
  const prefix = `${name}=`;
  return args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

async function main() {
  const args = process.argv.slice(2);
  const staticOnly = args.includes('--static');
  const migrationsDir = optionValue(args, '--migrations-dir') ?? defaultMigrationsDir();
  const validated = readMigrationSet(migrationsDir);
  process.stdout.write(`migration journal OK: ${validated.files.length} entries\n`);
  assertCurrentSchemaMatchesMigrations(migrationsDir);
  process.stdout.write('schema drift OK: Drizzle definitions and SQL-only objects match migrations\n');

  if (staticOnly) return;

  const adminUrl = testUrlFromEnvironment();
  const result = await validateMigrationsAgainstDisposableDatabase({ adminUrl, migrationsDir });
  process.stdout.write(
    `disposable migration validation OK: ${result.migrations} migrations, ${result.ledgerRows} ledger rows, ${result.tables} tables, schema drift ${result.schemaDrift}\n`,
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`migration validation failed: ${redactUrls(message)}\n`);
  process.exitCode = 1;
});
