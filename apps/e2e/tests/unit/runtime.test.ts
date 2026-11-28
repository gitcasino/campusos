import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { describe, expect, it } from 'vitest';
import { createRuntime, writeApiEnvFile, writeRuntime } from '../../src/runtime';

const input = {
  adminUrl: 'postgresql://postgres@127.0.0.1:5432/campusos_ci',
  databaseUrl: 'postgresql://postgres@127.0.0.1:5432/campusos_e2e_0123456789abcdef',
  databaseName: 'campusos_e2e_0123456789abcdef',
};

describe('E2E runtime fixtures', () => {
  it('generates unique identities and secrets for every run', () => {
    const first = createRuntime(input);
    const second = createRuntime(input);

    expect(first.identities.student.email).not.toBe(second.identities.student.email);
    expect(first.identities.student.password).not.toBe(second.identities.student.password);
    expect(first.secret).not.toBe(second.secret);
    expect(first.secret).toHaveLength(64);
  });

  it('writes runtime files with restrictive permissions and no identity passwords in the API env file', () => {
    const previous = process.env.CAMPUSOS_E2E_CACHE_DIR;
    const cacheDir = mkdtempSync(join(tmpdir(), 'campusos-e2e-unit-'));
    process.env.CAMPUSOS_E2E_CACHE_DIR = cacheDir;

    try {
      const runtime = createRuntime(input);
      const paths = writeRuntime(runtime);
      const apiEnvFile = writeApiEnvFile(runtime);
      const apiEnv = readFileSync(apiEnvFile, 'utf8');

      expect(statSync(paths.runtimeFile).mode & 0o777).toBe(0o600);
      expect(statSync(apiEnvFile).mode & 0o777).toBe(0o600);
      expect(apiEnv).toContain(`DATABASE_URL=${runtime.databaseUrl}`);
      expect(apiEnv).not.toContain(runtime.identities.student.password);
      expect(apiEnv).not.toContain(runtime.identities.faculty.email);
    } finally {
      if (previous === undefined) delete process.env.CAMPUSOS_E2E_CACHE_DIR;
      else process.env.CAMPUSOS_E2E_CACHE_DIR = previous;
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});
