import { randomBytes } from 'node:crypto';
import process from 'node:process';
import { URL } from 'node:url';
import { Client } from 'pg';
import { applyMigrations } from '../../../db/migration-database';
import {
  assertEphemeralTestUrl,
  assertNotProductionEnvironment,
  redactUrls,
} from '../../../db/migration-gate';

const DATABASE_NAME_PATTERN = /^campusos_e2e_[0-9a-f]{16}$/;

function comparableUrl(value: string) {
  const parsed = new URL(value);
  const port = parsed.port ? `:${parsed.port}` : '';
  return `${parsed.protocol}//${parsed.hostname}${port}${parsed.pathname.replace(/\/+$/, '')}`;
}

export function assertE2eAdminUrl(
  url: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  assertNotProductionEnvironment(env);
  if (!url) {
    throw new Error('CAMPUSOS_E2E_ADMIN_URL is required');
  }
  const safeUrl = assertEphemeralTestUrl(url, env);
  if (env.DATABASE_URL && comparableUrl(env.DATABASE_URL) === comparableUrl(safeUrl)) {
    throw new Error('CAMPUSOS_E2E_ADMIN_URL must not point to the application DATABASE_URL');
  }
  return safeUrl;
}

export async function dropE2eDatabase(adminUrl: string, databaseName: string) {
  if (!DATABASE_NAME_PATTERN.test(databaseName)) {
    throw new Error('Refusing to drop an unrecognized E2E database');
  }
  const admin = new Client({ connectionString: assertE2eAdminUrl(adminUrl) });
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

export async function createE2eDatabase(adminUrl: string | undefined) {
  const safeAdminUrl = assertE2eAdminUrl(adminUrl);
  const databaseName = `campusos_e2e_${randomBytes(8).toString('hex')}`;
  const admin = new Client({ connectionString: safeAdminUrl });
  await admin.connect();
  try {
    await admin.query(`create database "${databaseName}"`);
  } finally {
    await admin.end();
  }

  const parsed = new URL(safeAdminUrl);
  parsed.pathname = `/${databaseName}`;
  const databaseUrl = parsed.toString();

  try {
    await applyMigrations(databaseUrl);
  } catch (error) {
    await dropE2eDatabase(safeAdminUrl, databaseName);
    const message = error instanceof Error ? redactUrls(error.message) : 'unknown error';
    throw new Error(`E2E database setup failed: ${message}`);
  }

  return { adminUrl: safeAdminUrl, databaseName, databaseUrl };
}
