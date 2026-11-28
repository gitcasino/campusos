import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import process from 'node:process';
import { runtimePaths } from './runtime';

const paths = runtimePaths();
if (!existsSync(paths.apiEnvFile)) {
  throw new Error('E2E API environment file is missing');
}

const command = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const child = spawn(
  command,
  [
    '--filter',
    '@campusos/api',
    'exec',
    'wrangler',
    'dev',
    'src/e2e-index.ts',
    '--local',
    '--ip',
    '127.0.0.1',
    '--port',
    '8787',
    '--inspector-port',
    '9230',
    '--env-file',
    paths.apiEnvFile,
    '--log-level',
    'warn',
  ],
  {
    stdio: 'inherit',
    env: process.env,
    detached: process.platform !== 'win32',
  },
);

let stopping = false;
const stop = (signal: NodeJS.Signals) => {
  if (stopping || !child.pid) return;
  stopping = true;
  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      child.kill(signal);
      return;
    }
  }
  child.kill(signal);
};
const onInterrupt = () => stop('SIGINT');
const onTerminate = () => stop('SIGTERM');

process.on('SIGINT', onInterrupt);
process.on('SIGTERM', onTerminate);

const [code] = await once(child, 'exit');
process.off('SIGINT', onInterrupt);
process.off('SIGTERM', onTerminate);
process.exitCode = typeof code === 'number' ? code : 1;
