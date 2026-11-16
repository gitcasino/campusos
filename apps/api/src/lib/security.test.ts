import { describe, expect, it } from 'vitest';
import {
  authTrustedOrigins,
  constantTimeEqual,
  corsOrigins,
  isLoopbackOrigin,
  isProductionRuntime,
  normalizeOrigin,
  runtimeOrigins,
} from './security';

describe('security environment', () => {
  it('detects production through APP_ENV, VERCEL_ENV, or VERCEL', () => {
    expect(isProductionRuntime({ APP_ENV: 'production' })).toBe(true);
    expect(isProductionRuntime({ VERCEL_ENV: 'production' })).toBe(true);
    expect(isProductionRuntime({ VERCEL: '1' })).toBe(true);
    expect(isProductionRuntime({ APP_ENV: ' Production ' })).toBe(true);
    expect(isProductionRuntime({ APP_ENV: 'test' })).toBe(false);
    expect(isProductionRuntime({})).toBe(false);
  });

  it('normalizes origin casing and trailing slashes without changing the URL', () => {
    expect(normalizeOrigin(' https://app.example/ ')).toBe(
      'https://app.example'
    );
    expect(normalizeOrigin('https://app.example/path/')).toBe(
      'https://app.example/path'
    );
  });

  it('compares diagnostics tokens without an early exit for equal lengths', () => {
    expect(constantTimeEqual('same-token', 'same-token')).toBe(true);
    expect(constantTimeEqual('same-token', 'other-token')).toBe(false);
    expect(constantTimeEqual('short', 'longer-token')).toBe(false);
    expect(constantTimeEqual('', '')).toBe(true);
  });

  it('identifies loopback origins, including subdomains', () => {
    expect(isLoopbackOrigin('http://localhost:5173')).toBe(true);
    expect(isLoopbackOrigin('http://127.0.0.1:3000')).toBe(true);
    expect(isLoopbackOrigin('http://[::1]:3000')).toBe(true);
    expect(isLoopbackOrigin('http://app.localhost')).toBe(true);
    expect(isLoopbackOrigin('https://app.example')).toBe(false);
    expect(isLoopbackOrigin('not-a-url')).toBe(false);
  });
});

describe('runtime origins', () => {
  it('keeps configured origins outside production', () => {
    expect(
      runtimeOrigins({
        APP_ENV: 'test',
        CORS_ORIGIN: 'https://app.example/',
        BETTER_AUTH_URL: 'https://auth.example',
      })
    ).toEqual(['https://app.example', 'https://auth.example']);
  });

  it('removes loopback origins in production, including misconfigured ones', () => {
    expect(
      runtimeOrigins({
        APP_ENV: 'production',
        CORS_ORIGIN: 'http://localhost:5173',
        BETTER_AUTH_URL: 'https://auth.example',
      })
    ).toEqual(['https://auth.example']);
  });

  it('fails closed for CORS in production when no origin is configured', () => {
    expect(corsOrigins({ APP_ENV: 'production' })).toEqual([]);
  });

  it('keeps every supported localhost development origin outside production', () => {
    expect(corsOrigins({ APP_ENV: 'development' })).toEqual([
      'http://localhost:5173',
      'http://localhost:5174',
      'http://localhost:4173',
    ]);
  });
});

describe('auth trusted origins', () => {
  it('adds localhost defaults outside production', () => {
    expect(
      authTrustedOrigins(['https://app.example'], false)
    ).toEqual([
      'https://app.example',
      'http://localhost:5173',
      'http://localhost:5174',
      'http://localhost:4173',
    ]);
  });

  it('removes every loopback origin in production', () => {
    expect(
      authTrustedOrigins(
        [
          'https://app.example',
          'http://localhost:5173',
          'http://127.0.0.1:3000',
        ],
        true
      )
    ).toEqual(['https://app.example']);
  });
});
