import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertE2eAdminUrl } from '../../src/database';

const testEnv = (overrides: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  APP_ENV: 'test',
  ...overrides,
});

const localAdminUrl = 'postgresql://postgres:postgres@127.0.0.1:5432/campusos_ci';
const originalWebUrl = process.env.CAMPUSOS_E2E_WEB_URL;

afterEach(() => {
  if (originalWebUrl === undefined) {
    delete process.env.CAMPUSOS_E2E_WEB_URL;
  } else {
    process.env.CAMPUSOS_E2E_WEB_URL = originalWebUrl;
  }
  vi.resetModules();
});

describe('assertE2eAdminUrl', () => {
  it('accepts a local campusos database when no application database is configured', () => {
    expect(assertE2eAdminUrl(localAdminUrl, testEnv())).toBe(localAdminUrl);
  });

  it('rejects a production runtime', () => {
    expect(() => assertE2eAdminUrl(localAdminUrl, testEnv({ APP_ENV: 'production' }))).toThrow(
      /production/,
    );
  });

  it('rejects a Vercel runtime marker', () => {
    expect(() => assertE2eAdminUrl(localAdminUrl, testEnv({ VERCEL: '1' }))).toThrow(/VERCEL=1/);
  });

  it('rejects a missing URL', () => {
    expect(() => assertE2eAdminUrl(undefined, testEnv())).toThrow('CAMPUSOS_E2E_ADMIN_URL is required');
  });

  it('rejects a remote database', () => {
    expect(() =>
      assertE2eAdminUrl('postgresql://user:pass@db.example.test/campusos_ci', testEnv()),
    ).toThrow(/local disposable/);
  });

  it('rejects a database without a campusos test name', () => {
    expect(() =>
      assertE2eAdminUrl('postgresql://postgres@127.0.0.1:5432/app_production', testEnv()),
    ).toThrow(/campusos test database/);
  });

  it('rejects the application database URL', () => {
    expect(() =>
      assertE2eAdminUrl(localAdminUrl, testEnv({ DATABASE_URL: localAdminUrl })),
    ).toThrow(/must not point to/);
  });
});

describe('browser E2E URL safety', () => {
  it('ignores deployed web URL overrides and keeps baseURL on loopback', async () => {
    process.env.CAMPUSOS_E2E_WEB_URL = 'https://campusos.example.com';
    vi.resetModules();
    const { default: config, E2E_WEB_BASE_URL } = await import('../../playwright.config');

    expect(E2E_WEB_BASE_URL).toBe('http://localhost:5173');
    expect(config.use?.baseURL).toBe('http://localhost:5173');
    expect(config.webServer).toEqual(
      expect.arrayContaining([expect.objectContaining({ url: 'http://localhost:5173' })]),
    );
  });
});
