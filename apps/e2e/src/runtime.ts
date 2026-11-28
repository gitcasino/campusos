import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';

export type E2eRole = 'admin' | 'faculty' | 'student';

export interface E2eIdentity {
  role: E2eRole;
  name: string;
  email: string;
  password: string;
}

export interface E2eRuntime {
  adminUrl: string;
  databaseUrl: string;
  databaseName: string;
  webUrl: string;
  apiUrl: string;
  secret: string;
  identities: Record<E2eRole, E2eIdentity>;
}

export function runtimePaths() {
  const cacheDir = process.env.CAMPUSOS_E2E_CACHE_DIR ?? resolve(process.cwd(), 'node_modules/.cache/campusos-e2e');
  return {
    cacheDir,
    runtimeFile: resolve(cacheDir, 'runtime.json'),
    apiEnvFile: resolve(cacheDir, 'api.env'),
  };
}

function createIdentity(role: E2eRole, name: string): E2eIdentity {
  return {
    role,
    name,
    email: `${role}.${randomBytes(12).toString('hex')}@campusos.test`,
    password: `E2e-${randomBytes(24).toString('base64url')}-9A`,
  };
}

export function createRuntime(input: {
  adminUrl: string;
  databaseUrl: string;
  databaseName: string;
}): E2eRuntime {
  return {
    adminUrl: input.adminUrl,
    databaseUrl: input.databaseUrl,
    databaseName: input.databaseName,
    webUrl: 'http://localhost:5173',
    apiUrl: 'http://127.0.0.1:8787',
    secret: randomBytes(32).toString('hex'),
    identities: {
      admin: createIdentity('admin', 'E2E Admin'),
      faculty: createIdentity('faculty', 'E2E Faculty'),
      student: createIdentity('student', 'E2E Student'),
    },
  };
}

export function writeRuntime(runtime: E2eRuntime) {
  const paths = runtimePaths();
  mkdirSync(paths.cacheDir, { recursive: true });
  writeFileSync(paths.runtimeFile, `${JSON.stringify(runtime, null, 2)}\n`, { mode: 0o600 });
  chmodSync(paths.runtimeFile, 0o600);
  return paths;
}

export function writeApiEnvFile(runtime: E2eRuntime) {
  const paths = runtimePaths();
  mkdirSync(paths.cacheDir, { recursive: true });
  const contents = [
    `DATABASE_URL=${runtime.databaseUrl}`,
    `BETTER_AUTH_SECRET=${runtime.secret}`,
    `BETTER_AUTH_URL=${runtime.webUrl}`,
    `CORS_ORIGIN=${runtime.webUrl}`,
    'APP_ENV=development',
    'OPENROUTER_MODEL=google/gemini-2.5-flash-lite',
    '',
  ].join('\n');
  writeFileSync(paths.apiEnvFile, contents, { mode: 0o600 });
  chmodSync(paths.apiEnvFile, 0o600);
  return paths.apiEnvFile;
}

export function readRuntime(): E2eRuntime {
  const paths = runtimePaths();
  if (!existsSync(paths.runtimeFile)) {
    throw new Error('E2E runtime file is missing; start the suite with pnpm test:e2e');
  }
  const parsed = JSON.parse(readFileSync(paths.runtimeFile, 'utf8')) as E2eRuntime;
  if (
    !parsed?.databaseUrl ||
    !parsed?.webUrl ||
    !parsed?.identities?.admin?.email ||
    !parsed?.identities?.faculty?.email ||
    !parsed?.identities?.student?.email
  ) {
    throw new Error('E2E runtime file is invalid');
  }
  return parsed;
}

export function removeRuntimeFiles() {
  const paths = runtimePaths();
  rmSync(paths.runtimeFile, { force: true });
  rmSync(paths.apiEnvFile, { force: true });
  rmSync(paths.cacheDir, { recursive: true, force: true });
}
