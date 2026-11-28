import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  applyMigrations,
  validateDatabaseAtUrl,
  withDisposableDatabase,
} from '../../../../db/migration-database';
import { postgresUrl } from './db';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../../db/migrations/', import.meta.url));

function copyMigrationsDir() {
  const dir = mkdtempSync(join(tmpdir(), 'campusos-migrations-'));
  cpSync(MIGRATIONS_DIR, dir, { recursive: true });
  return dir;
}

function truncateJournal(dir: string, keep: number) {
  const journalPath = join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: unknown[] };
  journal.entries = journal.entries.slice(0, keep);
  writeFileSync(journalPath, JSON.stringify(journal));
}

function rewriteTrustedHashes(dir: string) {
  const hashesPath = join(dir, 'meta', 'trusted-hashes.json');
  const trusted = JSON.parse(readFileSync(hashesPath, 'utf8')) as { hashes: Record<string, string> };
  const hashes: Record<string, string> = {};
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.sql')) continue;
    const tag = name.slice(0, -4);
    hashes[tag] = createHash('sha256')
      .update(readFileSync(join(dir, name), 'utf8'))
      .digest('hex');
  }
  trusted.hashes = hashes;
  writeFileSync(hashesPath, JSON.stringify(trusted, null, 2));
}

describe('migration gate against disposable PostgreSQL', () => {
  it('applies the complete migration sequence to an empty database and verifies it', async () => {
    await withDisposableDatabase(postgresUrl(), async (databaseUrl) => {
      const result = await validateDatabaseAtUrl(databaseUrl, MIGRATIONS_DIR);
      expect(result).toEqual({ migrations: 4, ledgerRows: 4, tables: 20, schemaDrift: 'ok' });
    });
  });

  it('fails when a migration cannot be applied', async () => {
    const dir = copyMigrationsDir();
    try {
      appendFileSync(join(dir, '0003_illegal_morbius.sql'), '\nTHIS IS NOT VALID SQL;\n');
      rewriteTrustedHashes(dir);
      await withDisposableDatabase(postgresUrl(), async (databaseUrl) => {
        await expect(validateDatabaseAtUrl(databaseUrl, dir)).rejects.toThrow(
          /migration application failed/,
        );
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates an upgrade from the previous migration state', async () => {
    const previousState = copyMigrationsDir();
    try {
      truncateJournal(previousState, 3);
      rmSync(join(previousState, '0003_illegal_morbius.sql'), { force: true });
      rmSync(join(previousState, 'meta', '0003_snapshot.json'), { force: true });
      rewriteTrustedHashes(previousState);

      await withDisposableDatabase(postgresUrl(), async (databaseUrl) => {
        await applyMigrations(databaseUrl, previousState);
        const result = await validateDatabaseAtUrl(databaseUrl, MIGRATIONS_DIR);
        expect(result.migrations).toBe(4);
        expect(result.ledgerRows).toBe(4);
        expect(result.tables).toBe(20);
        expect(result.schemaDrift).toBe('ok');
      });
    } finally {
      rmSync(previousState, { recursive: true, force: true });
    }
  });

  it('refuses to connect to a non-local database', async () => {
    const callback = vi.fn();
    await expect(
      withDisposableDatabase('postgresql://example@neon.example.com/campusos_prod', async () => {
        callback();
      }),
    ).rejects.toThrow(/local disposable/);
    expect(callback).not.toHaveBeenCalled();
  });
});
