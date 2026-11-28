import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { inspectLedgerHashes } from '../../../../db/migration-database';
import {
  assertEphemeralTestUrl,
  readMigrationSet,
  redactUrls,
  testUrlFromEnvironment,
  validateMigrationSet,
  type TrustedMigrationHashes,
} from '../../../../db/migration-gate';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../../db/migrations/', import.meta.url));
const DB_DIR = fileURLToPath(new URL('../../../../db/', import.meta.url));
const CLI = fileURLToPath(new URL('../../../../db/scripts/validate-migrations.ts', import.meta.url));
const TSX = fileURLToPath(new URL('../../../../db/node_modules/.bin/tsx', import.meta.url));

function fixtureInput() {
  const metaDir = join(MIGRATIONS_DIR, 'meta');
  const journal = JSON.parse(readFileSync(join(metaDir, '_journal.json'), 'utf8')) as unknown;
  const snapshots: Record<string, unknown> = {};
  for (const name of readdirSync(metaDir)) {
    if (name.endsWith('_snapshot.json')) {
      snapshots[name] = JSON.parse(readFileSync(join(metaDir, name), 'utf8')) as unknown;
    }
  }
  const sqlFiles: Record<string, string> = {};
  for (const name of readdirSync(MIGRATIONS_DIR)) {
    if (name.endsWith('.sql')) {
      sqlFiles[name.slice(0, -4)] = readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
    }
  }
  const trustedHashes = JSON.parse(
    readFileSync(join(metaDir, 'trusted-hashes.json'), 'utf8'),
  ) as TrustedMigrationHashes;
  return { journal, snapshots, sqlFiles, trustedHashes };
}

describe('migration gate static validation', () => {
  it('accepts the current migration history', () => {
    const result = readMigrationSet(MIGRATIONS_DIR);
    expect(result.journal.version).toBe('7');
    expect(result.journal.dialect).toBe('postgresql');
    expect(result.files.map((file) => file.tag)).toEqual([
      '0000_opposite_nebula',
      '0001_cooing_shockwave',
      '0002_breezy_the_enforcers',
      '0003_illegal_morbius',
    ]);
    expect(result.files.every((file) => file.hash.length === 64)).toBe(true);
    expect(validateMigrationSet(fixtureInput()).files).toHaveLength(4);
  });

  it('fails when a trusted migration hash does not match the SQL file', () => {
    const input = fixtureInput();
    const sqlFiles = input.sqlFiles as Record<string, string>;
    sqlFiles['0003_illegal_morbius'] = `${sqlFiles['0003_illegal_morbius']}\nSELECT 1;\n`;
    expect(() => validateMigrationSet(input)).toThrow(/migration hash mismatch/);
  });

  it('detects duplicated ledger hashes as missing and unexpected entries', () => {
    const migrationSet = readMigrationSet(MIGRATIONS_DIR);
    const hashes = migrationSet.files.map((file) => file.hash);
    hashes[2] = hashes[1] ?? '';
    const inspection = inspectLedgerHashes(hashes, migrationSet);
    expect(inspection.missing).toContain('0002_breezy_the_enforcers');
    expect(inspection.unexpected).toEqual([hashes[1]]);
  });

  it('fails when a journal entry is missing', () => {
    const input = fixtureInput();
    const journal = input.journal as { entries: unknown[] };
    journal.entries.pop();
    expect(() => validateMigrationSet(input)).toThrow(/not listed in the journal/);
  });

  it('fails on a malformed journal entry', () => {
    const input = fixtureInput();
    const journal = input.journal as { entries: Array<{ idx: number }> };
    journal.entries[1].idx = 9;
    expect(() => validateMigrationSet(input)).toThrow(/out of order/);
  });

  it('fails on duplicate tags and inconsistent ordering', () => {
    const duplicate = fixtureInput();
    const duplicateJournal = duplicate.journal as { entries: Array<{ tag: string }> };
    duplicateJournal.entries[1].tag = duplicateJournal.entries[0].tag;
    expect(() => validateMigrationSet(duplicate)).toThrow(/duplicate migration tag/);

    const chain = fixtureInput();
    const snapshots = chain.snapshots as Record<string, { prevId: string }>;
    snapshots['0002_snapshot.json'].prevId = '00000000-0000-0000-0000-000000000000';
    expect(() => validateMigrationSet(chain)).toThrow(/does not continue the snapshot chain/);
  });

  it('never uses a production or non-local test URL', () => {
    expect(() => assertEphemeralTestUrl('postgresql://example@neon.example.com/campusos_prod', {}))
      .toThrow(/local disposable/);
    expect(() => assertEphemeralTestUrl('postgresql://postgres@127.0.0.1/campusos_ci', { APP_ENV: 'production' }))
      .toThrow(/APP_ENV=production/);
    expect(() => assertEphemeralTestUrl('postgresql://postgres@127.0.0.1/campusos_ci', { NODE_ENV: 'production' }))
      .toThrow(/NODE_ENV=production/);
    expect(() => assertEphemeralTestUrl('postgresql://postgres@127.0.0.1/campusos_ci', { VERCEL_ENV: 'production' }))
      .toThrow(/VERCEL_ENV=production/);
    expect(() => assertEphemeralTestUrl('postgresql://postgres@127.0.0.1/campusos_ci', { CI_ENV: 'production' }))
      .toThrow(/CI_ENV=production/);
    expect(() => assertEphemeralTestUrl('postgresql://postgres@127.0.0.1/campusos_ci', { VERCEL: '1' }))
      .toThrow(/VERCEL=1/);
    expect(() =>
      testUrlFromEnvironment({ DATABASE_URL: 'postgresql://postgres@127.0.0.1/campusos_ci' }),
    ).toThrow(/CAMPUSOS_TEST_POSTGRES_URL/);
    expect(assertEphemeralTestUrl('postgresql://postgres@127.0.0.1/campusos_ci', {}))
      .toBe('postgresql://postgres@127.0.0.1/campusos_ci');
  });

  it('redacts connection strings from failure output', () => {
    expect(redactUrls('failed postgresql://postgres@neon.example.com/campusos_prod here'))
      .toBe('failed <redacted-database-url> here');
  });

  it('returns a non-zero CLI exit code for an invalid journal without connecting to a database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'campusos-migration-gate-'));
    try {
      cpSync(MIGRATIONS_DIR, dir, { recursive: true });
      const journalPath = join(dir, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: unknown[] };
      journal.entries.pop();
      writeFileSync(journalPath, JSON.stringify(journal));

      const result = spawnSync(TSX, [CLI, '--static', '--migrations-dir', dir], {
        cwd: DB_DIR,
        encoding: 'utf8',
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('migration validation failed');
      expect(result.stderr).not.toContain('postgresql://');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);
});
