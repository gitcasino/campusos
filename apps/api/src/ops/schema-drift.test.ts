import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  assertCurrentSchemaMatchesMigrations,
  assertSqlOnlySchemaObjects,
  inspectSchemaDifferences,
} from '../../../../db/schema-drift';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../../db/migrations/', import.meta.url));

function copyMigrations() {
  return mkdtempSync(join(tmpdir(), 'campusos-schema-drift-'));
}

function rewriteHashes(dir: string) {
  const hashesPath = join(dir, 'meta', 'trusted-hashes.json');
  const trusted = JSON.parse(readFileSync(hashesPath, 'utf8')) as { hashes: Record<string, string> };
  trusted.hashes = {};
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.sql')) continue;
    trusted.hashes[name.slice(0, -4)] = createHash('sha256')
      .update(readFileSync(join(dir, name), 'utf8'))
      .digest('hex');
  }
  writeFileSync(hashesPath, JSON.stringify(trusted, null, 2));
}

describe('schema drift validation', () => {
  it('accepts the committed Drizzle schema and SQL-only objects', () => {
    expect(() => assertCurrentSchemaMatchesMigrations(MIGRATIONS_DIR)).not.toThrow();
  });

  it('fails when the committed snapshot diverges from current Drizzle definitions', () => {
    const dir = copyMigrations();
    try {
      cpSync(MIGRATIONS_DIR, dir, { recursive: true });
      const path = join(dir, 'meta', '0003_snapshot.json');
      const snapshot = JSON.parse(readFileSync(path, 'utf8')) as {
        tables: Record<string, { columns: Record<string, { notNull: boolean }> }>;
      };
      snapshot.tables['public.result'].columns.marks_obtained.notNull = false;
      writeFileSync(path, JSON.stringify(snapshot));
      expect(() => assertCurrentSchemaMatchesMigrations(dir)).toThrow(/current Drizzle schema drifted/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails when a SQL-only exclusion constraint is missing', () => {
    const dir = copyMigrations();
    try {
      cpSync(MIGRATIONS_DIR, dir, { recursive: true });
      const path = join(dir, '0003_illegal_morbius.sql');
      const sql = readFileSync(path, 'utf8').replace(
        /ALTER TABLE "timetable_entry" ADD CONSTRAINT "timetable_faculty_no_overlap".*\n/,
        '',
      );
      writeFileSync(path, sql);
      rewriteHashes(dir);
      expect(() => assertSqlOnlySchemaObjects(dir)).toThrow(/timetable_faculty_no_overlap drifted/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports normalized structural differences', () => {
    expect(
      inspectSchemaDifferences(
        { columns: { id: { type: 'uuid' } } },
        { columns: { id: { type: 'text' } } },
      ),
    ).toEqual(['columns.id.type: "uuid" != expected "text"']);
  });
});
