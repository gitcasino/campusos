import { spawn } from 'node:child_process';
import process from 'node:process';
import { redactUrls } from '../../../db/migration-gate';
import { createE2eDatabase, dropE2eDatabase } from './database';
import { startNeonBridge } from './neon-bridge';
import { createRuntime, removeRuntimeFiles, writeApiEnvFile, writeRuntime } from './runtime';

function runPlaywright() {
  const command = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  const child = spawn(
    command,
    ['exec', 'playwright', 'test', '--config', 'playwright.config.ts', ...process.argv.slice(2)],
    {
      stdio: 'inherit',
      env: process.env,
    },
  );

  let stopping = false;
  const stop = (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    child.kill(signal);
  };
  const onInterrupt = () => stop('SIGINT');
  const onTerminate = () => stop('SIGTERM');

  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onTerminate);

  return new Promise<number>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => {
      process.off('SIGINT', onInterrupt);
      process.off('SIGTERM', onTerminate);
      resolve(code ?? 1);
    });
  });
}

async function main() {
  let database: { adminUrl: string; databaseName: string; databaseUrl: string } | undefined;
  let bridge: { close: () => Promise<void> } | undefined;

  try {
    database = await createE2eDatabase(process.env.CAMPUSOS_E2E_ADMIN_URL);
    bridge = await startNeonBridge(database.databaseUrl);
    const runtime = createRuntime(database);
    const paths = writeRuntime(runtime);
    writeApiEnvFile(runtime);
    process.env.CAMPUSOS_E2E_CACHE_DIR = paths.cacheDir;
    process.env.CAMPUSOS_E2E_RUNTIME_FILE = paths.runtimeFile;
    process.exitCode = await runPlaywright();
  } catch (error) {
    const message = error instanceof Error ? redactUrls(error.message) : 'unknown error';
    process.stderr.write(`E2E setup failed: ${message}\n`);
    process.exitCode = 1;
  } finally {
    if (bridge) {
      try {
        await bridge.close();
      } catch (error) {
        const message = error instanceof Error ? redactUrls(error.message) : 'unknown error';
        process.stderr.write(`E2E bridge cleanup failed: ${message}\n`);
        process.exitCode = 1;
      }
    }
    if (database) {
      try {
        await dropE2eDatabase(database.adminUrl, database.databaseName);
      } catch (error) {
        const message = error instanceof Error ? redactUrls(error.message) : 'unknown error';
        process.stderr.write(`E2E database cleanup failed: ${message}\n`);
        process.exitCode = 1;
      }
    }
    removeRuntimeFiles();
  }
}

void main();
