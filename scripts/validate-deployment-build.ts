import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';

export interface ParityResult {
  repositoryConfig: 'validated';
  workerArtifact: 'validated';
  vercelBuildOutput: 'validated' | 'not-present';
}

export class BuildParityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BuildParityError';
  }
}

const PRODUCTION_SOURCE_DIRS = ['apps/api/src'];
const IGNORED_SOURCE_SUFFIXES = ['.test.ts', '.test.tsx'];
const REQUIRED_API_DEPENDENCIES = [
  '@better-auth/drizzle-adapter',
  '@campusos/db',
  '@hono/zod-validator',
  '@neondatabase/serverless',
  'better-auth',
  'drizzle-orm',
  'hono',
  'zod',
];

function fail(message: string): never {
  throw new BuildParityError(message);
}

function readJson(path: string, label: string): Record<string, unknown> {
  if (!existsSync(path)) fail(`${label} is missing`);
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch {
    fail(`${label} is not valid JSON`);
  }
}

function readText(path: string, label: string) {
  if (!existsSync(path)) fail(`${label} is missing`);
  return readFileSync(path, 'utf8');
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function defaultRepoRoot() {
  return fileURLToPath(new URL('../', import.meta.url));
}

export function validateWorkerArtifact(repoRoot = defaultRepoRoot()) {
  const buildDir = join(repoRoot, '.wrangler', 'build');
  if (!existsSync(buildDir)) fail('.wrangler/build is missing; run pnpm build:api first');
  for (const name of ['README.md', 'index.js']) {
    const path = join(buildDir, name);
    if (!existsSync(path)) fail(`.wrangler/build/${name} is missing`);
    if (statSync(path).size === 0) fail(`.wrangler/build/${name} is empty`);
  }
}

function collectTypeScriptFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTypeScriptFiles(path));
    } else if (entry.name.endsWith('.ts') && !IGNORED_SOURCE_SUFFIXES.some((suffix) => entry.name.endsWith(suffix))) {
      files.push(path);
    }
  }
  return files;
}

export function validateProductionSourceCompatibility(repoRoot = defaultRepoRoot()) {
  for (const relativeDir of PRODUCTION_SOURCE_DIRS) {
    for (const path of collectTypeScriptFiles(join(repoRoot, relativeDir))) {
      const source = readFileSync(path, 'utf8');
      if (/from\s+['"]pg['"]|require\(\s*['"]pg['"]\s*\)/.test(source)) {
        fail(`${path} imports pg outside test code`);
      }
      if (/from\s+['"]node:/.test(source)) {
        fail(`${path} imports a Node builtin outside test code`);
      }
    }
  }
}

export function validateVercelOutput(repoRoot = defaultRepoRoot()): 'validated' | 'not-present' {
  const outputDir = join(repoRoot, '.vercel', 'output');
  if (!existsSync(outputDir)) return 'not-present';
  const functionsDir = join(outputDir, 'functions');
  if (!existsSync(functionsDir)) fail('.vercel/output/functions is missing');

  const hasFunction = readdirSync(functionsDir, { withFileTypes: true }).some((entry) => {
    if (!entry.isDirectory()) return false;
    return readdirSync(join(functionsDir, entry.name), { withFileTypes: true })
      .some((file) => file.isFile() && /\.(js|mjs|cjs)$/.test(file.name));
  });
  if (!hasFunction) fail('.vercel/output/functions contains no function entry file');
  return 'validated';
}

export function validateDeploymentParity(repoRoot = defaultRepoRoot()): ParityResult {
  const vercel = readJson(join(repoRoot, 'vercel.json'), 'vercel.json');
  const rootPackage = readJson(join(repoRoot, 'package.json'), 'package.json');
  const apiPackage = readJson(join(repoRoot, 'apps', 'api', 'package.json'), 'apps/api/package.json');
  const webPackage = readJson(join(repoRoot, 'apps', 'web', 'package.json'), 'apps/web/package.json');
  const ci = readText(join(repoRoot, '.github', 'workflows', 'ci.yml'), '.github/workflows/ci.yml');
  const wrangler = readText(join(repoRoot, 'apps', 'api', 'wrangler.toml'), 'apps/api/wrangler.toml');
  const entry = readText(join(repoRoot, 'apps', 'api', 'src', 'index.ts'), 'apps/api/src/index.ts');
  const security = readText(join(repoRoot, 'apps', 'api', 'src', 'lib', 'security.ts'), 'apps/api/src/lib/security.ts');
  const rateLimit = readText(join(repoRoot, 'apps', 'api', 'src', 'lib', 'rateLimit.ts'), 'apps/api/src/lib/rateLimit.ts');

  const services = asRecord(vercel.services, 'vercel.json services');
  const backend = asRecord(services.backend, 'vercel.json services.backend');
  if (backend.root !== 'apps/api') fail('Vercel backend root must be apps/api');
  if (backend.framework !== 'hono') fail('Vercel backend framework must be hono');
  for (const forbidden of ['buildCommand', 'outputDirectory', 'installCommand']) {
    if (forbidden in backend) fail(`Vercel backend must not override ${forbidden}`);
  }

  const rewrites = vercel.rewrites;
  if (!Array.isArray(rewrites)) fail('vercel.json rewrites must be an array');
  const backendRoutes = rewrites.filter((rewrite) => {
    const value = asRecord(rewrite, 'rewrite');
    return asRecord(value.destination, 'rewrite destination').service === 'backend';
  });
  if (!backendRoutes.some((rewrite) => asRecord(rewrite, 'rewrite').source === '/api/(.*)')) {
    fail('vercel.json must route /api/(.*) to backend');
  }
  if (!backendRoutes.some((rewrite) => asRecord(rewrite, 'rewrite').source === '/health/(.*)')) {
    fail('vercel.json must route /health/(.*) to backend');
  }
  if (!backendRoutes.some((rewrite) => asRecord(rewrite, 'rewrite').source === '/health')) {
    fail('vercel.json must route /health to backend');
  }

  const engines = asRecord(rootPackage.engines, 'package.json engines');
  if (engines.node !== '>=22.13.0') fail('root Node engine must be >=22.13.0');
  if (rootPackage.packageManager !== 'pnpm@9.0.0') fail('root packageManager must be pnpm@9.0.0');
  if (!ci.includes('node-version: 22.13.0')) fail('CI must pin Node 22.13.0');
  if (!ci.includes('pnpm install --frozen-lockfile')) fail('CI must install with a frozen lockfile');
  if (!ci.includes('run: pnpm build:api')) fail('CI must run pnpm build:api');
  if (!ci.includes('run: pnpm build:web')) fail('CI must run pnpm build:web');
  if (!ci.includes('run: pnpm build:parity')) fail('CI must run pnpm build:parity');

  if (apiPackage.type !== 'module') fail('apps/api must be an ES module');
  if (apiPackage.main !== 'src/index.ts') fail('apps/api main must be src/index.ts');
  const apiDependencies = asRecord(apiPackage.dependencies, 'apps/api dependencies');
  for (const dependency of REQUIRED_API_DEPENDENCIES) {
    if (!(dependency in apiDependencies)) fail(`apps/api is missing production dependency ${dependency}`);
  }
  if ('pg' in apiDependencies) fail('pg must remain a development-only dependency');

  const apiDevDependencies = asRecord(apiPackage.devDependencies, 'apps/api devDependencies');
  const webDevDependencies = asRecord(webPackage.devDependencies, 'apps/web devDependencies');
  for (const shared of ['typescript', 'vite', 'vitest']) {
    if (apiDevDependencies[shared] !== webDevDependencies[shared]) {
      fail(`${shared} versions differ between API and web workspaces`);
    }
  }

  if (!wrangler.includes('main = "src/index.ts"')) fail('Wrangler entry point must be src/index.ts');
  if (!wrangler.includes('APP_ENV = "development"')) fail('Wrangler must remain local development');
  if (!wrangler.includes('Production is deployed on Vercel')) {
    fail('Wrangler config must identify Vercel as production');
  }

  if (!entry.includes("import { Hono } from 'hono'")) fail('API entry must import Hono');
  if (!entry.includes("import { env } from 'hono/adapter'")) fail('API entry must use hono/adapter env');
  if (!entry.includes('const app = new Hono')) fail('API entry must create a Hono app');
  if (!entry.includes('export default app;')) fail('API entry must default-export the Hono app');
  if (!entry.includes('VERCEL_ENV?: string;') || !entry.includes('VERCEL?: string;')) {
    fail('API entry must declare Vercel runtime bindings');
  }
  if (!security.includes('VERCEL_ENV') || !security.includes("env.VERCEL === '1'")) {
    fail('security.ts must validate Vercel production bindings');
  }
  if (!rateLimit.includes('x-vercel-forwarded-for')) {
    fail('rateLimit.ts must validate the Vercel forwarding header');
  }

  validateProductionSourceCompatibility(repoRoot);
  validateWorkerArtifact(repoRoot);
  const vercelBuildOutput = validateVercelOutput(repoRoot);

  return {
    repositoryConfig: 'validated',
    workerArtifact: 'validated',
    vercelBuildOutput,
  };
}

function optionValue(args: string[], name: string) {
  const exact = args.indexOf(name);
  if (exact >= 0) return args[exact + 1];
  const prefix = `${name}=`;
  return args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

function main() {
  const repoRoot = optionValue(process.argv.slice(2), '--repo-root') ?? defaultRepoRoot();
  const result = validateDeploymentParity(repoRoot);
  process.stdout.write('deployment build parity: repository configuration validated\n');
  process.stdout.write('deployment build parity: Worker build artifact validated\n');
  if (result.vercelBuildOutput === 'validated') {
    process.stdout.write('deployment build parity: Vercel build output validated\n');
  } else {
    process.stdout.write('deployment build parity: Vercel build output not present; Vercel build unverified\n');
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : undefined;
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`deployment build parity failed: ${message}\n`);
    process.exitCode = 1;
  }
}
