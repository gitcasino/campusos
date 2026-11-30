import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { validateDeploymentParity, validateVercelOutput } from '../../../../scripts/validate-deployment-build';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const DB_DIR = join(REPO_ROOT, 'db');
const CLI = join(REPO_ROOT, 'scripts', 'validate-deployment-build.ts');
const TSX = join(DB_DIR, 'node_modules', '.bin', 'tsx');
const FIXTURE_FILES = [
  'vercel.json',
  'package.json',
  '.github/workflows/ci.yml',
  'apps/api/package.json',
  'apps/web/package.json',
  'apps/api/wrangler.toml',
  'apps/api/src/index.ts',
  'apps/api/src/lib/security.ts',
  'apps/api/src/lib/rateLimit.ts',
];

const WORKER_FIXTURE_FILES: Record<string, string> = {
  '.wrangler/build/README.md': 'Deployment parity test Worker fixture.\n',
  '.wrangler/build/index.js': 'export default { fetch() { return new Response("fixture"); } };\n',
};

const tempRoots: string[] = [];

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function fixtureRoot() {
  const root = mkdtempSync(join(tmpdir(), 'campusos-build-parity-'));
  tempRoots.push(root);
  for (const file of FIXTURE_FILES) {
    const target = join(root, file);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(REPO_ROOT, file), target);
  }
  for (const [file, contents] of Object.entries(WORKER_FIXTURE_FILES)) {
    const target = join(root, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, contents);
  }
  return root;
}

function replace(root: string, file: string, search: string, replacement: string) {
  const path = join(root, file);
  const source = readFileSync(path, 'utf8');
  if (!source.includes(search)) throw new Error(`fixture missing expected text: ${search}`);
  writeFileSync(path, source.split(search).join(replacement));
}

describe('deployment build parity validation', () => {
  it('accepts the current repository and reports Vercel build output as unverified when absent', () => {
    const result = validateDeploymentParity(fixtureRoot());
    expect(result.repositoryConfig).toBe('validated');
    expect(result.workerArtifact).toBe('validated');
    expect(result.vercelBuildOutput).toBe('not-present');
  });

  it('fails when the expected Worker artifact is missing', () => {
    const root = fixtureRoot();
    unlinkSync(join(root, '.wrangler', 'build', 'index.js'));
    expect(() => validateDeploymentParity(root)).toThrow(/\.wrangler\/build\/index\.js is missing/);
  });

  it('fails when the Vercel entry point no longer default-exports the Hono app', () => {
    const root = fixtureRoot();
    replace(root, 'apps/api/src/index.ts', 'export default app;', 'export { app };');
    expect(() => validateDeploymentParity(root)).toThrow(/default-export the Hono app/);
  });

  it('fails when CI no longer pins the deployment Node version', () => {
    const root = fixtureRoot();
    replace(root, '.github/workflows/ci.yml', 'node-version: 22.13.0', 'node-version: 20.0.0');
    expect(() => validateDeploymentParity(root)).toThrow(/CI must pin Node 22\.13\.0/);
  });

  it('fails when CI no longer executes the parity check', () => {
    const root = fixtureRoot();
    replace(root, '.github/workflows/ci.yml', 'run: pnpm build:parity', 'run: pnpm build:web');
    expect(() => validateDeploymentParity(root)).toThrow(/CI must run pnpm build:parity/);
  });

  it('fails when the exact /health rewrite is removed', () => {
    const root = fixtureRoot();
    replace(root, 'vercel.json', '"source": "/health"', '"source": "/health-check"');
    expect(() => validateDeploymentParity(root)).toThrow(/must route \/health to backend/);
  });

  it('validates a real Vercel output artifact when one is present', () => {
    const root = fixtureRoot();
    const functionDir = join(root, '.vercel', 'output', 'functions', 'api.func');
    mkdirSync(functionDir, { recursive: true });
    writeFileSync(join(functionDir, 'index.js'), 'export default async function () {}');
    expect(validateVercelOutput(root)).toBe('validated');
    expect(validateDeploymentParity(root).vercelBuildOutput).toBe('validated');
  });

  it('returns a non-zero CLI exit code for an invalid artifact without printing secrets', () => {
    const root = fixtureRoot();
    unlinkSync(join(root, '.wrangler', 'build', 'index.js'));

    const result = spawnSync(TSX, [CLI, '--repo-root', root], {
      cwd: DB_DIR,
      encoding: 'utf8',
      env: {
        ...process.env,
        BETTER_AUTH_SECRET: 'fixture-secret-must-not-be-logged',
        DATABASE_URL: 'postgresql://fixture:fixture@127.0.0.1:5432/fixture',
      },
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('deployment build parity failed');
    expect(result.stderr).not.toContain('fixture-secret-must-not-be-logged');
    expect(result.stderr).not.toContain('postgresql://');
  }, 20000);
});
