import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

export interface MigrationJournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

export interface MigrationJournal {
  version: string;
  dialect: string;
  entries: MigrationJournalEntry[];
}

export interface MigrationSnapshot {
  id: string;
  prevId: string;
  version: string;
  dialect: string;
}

export interface MigrationFile {
  tag: string;
  sql: string;
  hash: string;
}

export interface ValidatedMigrationSet {
  journal: MigrationJournal;
  snapshots: Record<string, MigrationSnapshot>;
  files: MigrationFile[];
}

export interface TrustedMigrationHashes {
  version: number;
  hashes: Record<string, string>;
}

export class MigrationValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationValidationError';
  }
}

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TAG_PATTERN = /^(\d{4})_[a-z0-9]+(?:_[a-z0-9]+)*$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const PRODUCTION_ENV_MARKERS = ['APP_ENV', 'NODE_ENV', 'VERCEL_ENV', 'CI_ENV'];
const REDACTED_URL = '<redacted-database-url>';

function fail(message: string): never {
  throw new MigrationValidationError(message);
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function readJson(path: string, label: string): unknown {
  if (!existsSync(path)) fail(`${label} is missing`);
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    fail(`${label} is not valid JSON`);
  }
}

export function defaultMigrationsDir() {
  return fileURLToPath(new URL('./migrations/', import.meta.url));
}

export function readTrustedHashes(migrationsDir = defaultMigrationsDir()): TrustedMigrationHashes {
  const value = readJson(join(migrationsDir, 'meta', 'trusted-hashes.json'), 'trusted migration hashes');
  const record = asRecord(value, 'trusted migration hashes');
  if (record.version !== 1) fail('trusted hash baseline version must be 1');
  const hashesValue = record.hashes;
  if (!hashesValue || typeof hashesValue !== 'object' || Array.isArray(hashesValue)) {
    fail('trusted migration hashes must contain a hashes object');
  }
  const hashes: Record<string, string> = {};
  for (const [tag, hash] of Object.entries(hashesValue)) {
    if (!TAG_PATTERN.test(tag) || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) {
      fail(`trusted hash entry ${tag} is invalid`);
    }
    hashes[tag] = hash;
  }
  return { version: 1, hashes };
}

export function validateMigrationSet(input: {
  journal: unknown;
  snapshots: Record<string, unknown>;
  sqlFiles: Record<string, string>;
  trustedHashes: TrustedMigrationHashes;
}): ValidatedMigrationSet {
  const journalRecord = asRecord(input.journal, 'migration journal');
  const version = journalRecord.version;
  const dialect = journalRecord.dialect;
  const entriesValue = journalRecord.entries;

  if (version !== '7') fail('migration journal version must be 7');
  if (dialect !== 'postgresql') fail('migration journal dialect must be postgresql');
  if (!Array.isArray(entriesValue) || entriesValue.length === 0) {
    fail('migration journal must contain at least one entry');
  }

  const tags = new Set<string>();
  const indexes = new Set<number>();
  const timestamps = new Set<number>();
  const entries: MigrationJournalEntry[] = [];
  let previousWhen = -1;
  let previousSnapshotId: string | undefined;

  for (const [position, value] of entriesValue.entries()) {
    const record = asRecord(value, `migration journal entry ${position}`);
    const idx = record.idx;
    const tag = record.tag;
    const when = record.when;
    const entryVersion = record.version;
    const breakpoints = record.breakpoints;
    const label = `migration journal entry ${position}`;

    if (!Number.isInteger(idx) || (idx as number) < 0) fail(`${label} has an invalid idx`);
    if (typeof tag !== 'string' || !TAG_PATTERN.test(tag)) fail(`${label} has an invalid tag`);
    if (!Number.isFinite(when) || !Number.isInteger(when)) fail(`${label} has an invalid when`);
    if (entryVersion !== version) fail(`${label} has a version that differs from the journal`);
    if (typeof breakpoints !== 'boolean') fail(`${label} has an invalid breakpoints value`);
    if (indexes.has(idx as number)) fail(`duplicate migration idx ${String(idx)}`);
    if (tags.has(tag)) fail(`duplicate migration tag ${tag}`);
    if (timestamps.has(when as number)) fail(`duplicate migration timestamp ${String(when)}`);
    if ((idx as number) !== position) fail(`${label} is out of order`);
    if (Number(tag.slice(0, 4)) !== position) fail(`${label} tag does not match its index`);
    if ((when as number) < previousWhen) fail(`${label} timestamp predates the previous entry`);

    const snapshotKey = `${tag.slice(0, 4)}_snapshot.json`;
    const snapshotValue = input.snapshots[snapshotKey];
    if (!snapshotValue) fail(`snapshot ${snapshotKey} is missing`);
    const snapshotRecord = asRecord(snapshotValue, `snapshot ${snapshotKey}`);
    const snapshot = validateSnapshot(snapshotRecord, snapshotKey, version, dialect);
    if (position === 0 && snapshot.prevId !== ZERO_UUID) {
      fail(`${snapshotKey} must start from the zero UUID`);
    }
    if (position > 0 && snapshot.prevId !== previousSnapshotId) {
      fail(`${snapshotKey} does not continue the snapshot chain`);
    }
    if (position > 0 && snapshot.id === previousSnapshotId) {
      fail(`${snapshotKey} repeats the previous snapshot id`);
    }

    const sqlFiles = input.sqlFiles;
    const sql = sqlFiles[tag];
    if (typeof sql !== 'string' || sql.trim().length === 0) {
      fail(`migration file ${tag}.sql is missing or empty`);
    }

    indexes.add(idx as number);
    tags.add(tag);
    timestamps.add(when as number);
    previousWhen = when as number;
    previousSnapshotId = snapshot.id;
    entries.push({
      idx: idx as number,
      version: entryVersion as string,
      when: when as number,
      tag,
      breakpoints,
    });
  }

  for (const tag of Object.keys(input.sqlFiles)) {
    if (!tags.has(tag)) fail(`SQL file ${tag}.sql is not listed in the journal`);
  }
  for (const key of Object.keys(input.snapshots)) {
    if (!entries.some((entry) => `${entry.tag.slice(0, 4)}_snapshot.json` === key)) {
      fail(`snapshot ${key} is not associated with a journal entry`);
    }
  }

  if (input.trustedHashes.version !== 1) fail('trusted hash baseline version must be 1');

  const files = entries.map((entry) => {
    const sql = input.sqlFiles[entry.tag];
    const hash = createHash('sha256').update(sql).digest('hex');
    const trusted = input.trustedHashes.hashes[entry.tag];
    if (typeof trusted !== 'string' || !/^[a-f0-9]{64}$/.test(trusted)) {
      fail(`migration ${entry.tag} has no trusted hash`);
    }
    if (trusted !== hash) fail(`migration hash mismatch for ${entry.tag}`);
    return { tag: entry.tag, sql, hash };
  });

  for (const tag of Object.keys(input.trustedHashes.hashes)) {
    if (!tags.has(tag)) fail(`trusted hash ${tag} is not listed in the journal`);
  }

  return {
    journal: { version: version as string, dialect: dialect as string, entries },
    snapshots: entries.reduce<Record<string, MigrationSnapshot>>((accumulator, entry) => {
      accumulator[`${entry.tag.slice(0, 4)}_snapshot.json`] = validateSnapshot(
        asRecord(input.snapshots[`${entry.tag.slice(0, 4)}_snapshot.json`], 'snapshot'),
        `${entry.tag.slice(0, 4)}_snapshot.json`,
        version as string,
        dialect as string,
      );
      return accumulator;
    }, {}),
    files,
  };
}

function validateSnapshot(
  value: Record<string, unknown>,
  label: string,
  version: string,
  dialect: string,
): MigrationSnapshot {
  const id = value.id;
  const prevId = value.prevId;
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) fail(`${label} has an invalid id`);
  if (typeof prevId !== 'string' || !UUID_PATTERN.test(prevId)) fail(`${label} has an invalid prevId`);
  if (value.version !== version) fail(`${label} version differs from the journal`);
  if (value.dialect !== dialect) fail(`${label} dialect differs from the journal`);
  return {
    id,
    prevId,
    version: value.version as string,
    dialect: value.dialect as string,
  };
}

export function readMigrationSet(migrationsDir = defaultMigrationsDir()): ValidatedMigrationSet {
  if (!existsSync(migrationsDir)) fail('migrations directory is missing');
  const metaDir = join(migrationsDir, 'meta');
  if (!existsSync(metaDir)) fail('migrations meta directory is missing');

  const journal = readJson(join(metaDir, '_journal.json'), 'migration journal');
  const snapshots: Record<string, unknown> = {};
  for (const name of readdirSync(metaDir).sort()) {
    if (name.endsWith('_snapshot.json')) {
      snapshots[name] = readJson(join(metaDir, name), `snapshot ${name}`);
    }
  }

  const sqlFiles: Record<string, string> = {};
  for (const name of readdirSync(migrationsDir).sort()) {
    if (name.endsWith('.sql')) {
      sqlFiles[name.slice(0, -4)] = readFileSync(join(migrationsDir, name), 'utf8');
    }
  }

  return validateMigrationSet({
    journal,
    snapshots,
    sqlFiles,
    trustedHashes: readTrustedHashes(migrationsDir),
  });
}

export function assertNotProductionEnvironment(env: NodeJS.ProcessEnv = process.env) {
  for (const key of PRODUCTION_ENV_MARKERS) {
    if (env[key]?.toLowerCase() === 'production') {
      fail(`${key}=production is not allowed for migration validation`);
    }
  }
  if (env.VERCEL === '1') {
    fail('VERCEL=1 is not allowed for migration validation');
  }
}

export function assertEphemeralTestUrl(url: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  assertNotProductionEnvironment(env);
  if (!url) fail('CAMPUSOS_TEST_POSTGRES_URL is required');

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    fail('CAMPUSOS_TEST_POSTGRES_URL must be a local PostgreSQL connection string');
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    fail('CAMPUSOS_TEST_POSTGRES_URL must use postgres or postgresql');
  }
  if (!LOCAL_HOSTS.has(host)) {
    fail('CAMPUSOS_TEST_POSTGRES_URL must point to a local disposable PostgreSQL instance');
  }
  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!/^campusos[_-]/i.test(databaseName)) {
    fail('CAMPUSOS_TEST_POSTGRES_URL must point to a campusos test database');
  }
  return url;
}

export function testUrlFromEnvironment(env: NodeJS.ProcessEnv = process.env) {
  return assertEphemeralTestUrl(env.CAMPUSOS_TEST_POSTGRES_URL, env);
}

export function redactUrls(value: string) {
  return value.replace(/(postgres(?:ql)?:\/\/[^\s'"`]+)/gi, REDACTED_URL);
}
