import { defineConfig, devices } from '@playwright/test';
import process from 'node:process';

const isCi = Boolean(process.env.CI);
export const E2E_WEB_BASE_URL = 'http://localhost:5173';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  forbidOnly: isCi,
  retries: 0,
  workers: 1,
  reporter: isCi
    ? [
        ['line'],
        ['html', { open: 'never', outputFolder: '../../playwright-report/e2e' }],
        ['junit', { outputFile: '../../test-results/e2e/junit.xml' }],
      ]
    : [['list']],
  outputDir: '../../test-results/e2e/artifacts',
  use: {
    baseURL: E2E_WEB_BASE_URL,
    trace: 'off',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
      },
    },
  ],
  webServer: [
    {
      command: 'pnpm --filter @campusos/e2e exec tsx src/start-api.ts',
      url: 'http://127.0.0.1:8787/health',
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    },
    {
      command: 'pnpm --filter @campusos/web exec vite --config vite.e2e.config.ts --port 5173 --strictPort',
      url: E2E_WEB_BASE_URL,
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    },
  ],
});
