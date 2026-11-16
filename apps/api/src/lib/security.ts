export type SecurityEnv = {
  CORS_ORIGIN?: string;
  BETTER_AUTH_URL?: string;
  APP_ENV?: string;
  VERCEL_ENV?: string;
  VERCEL?: string;
};

const LOCAL_DEV_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:4173',
];
const LOOPBACK_HOSTNAMES = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  '[::1]',
]);

function isProductionValue(value: string | undefined): boolean {
  return value?.trim().toLowerCase() === 'production';
}

export function isProductionRuntime(env: SecurityEnv): boolean {
  return (
    isProductionValue(env.APP_ENV) ||
    isProductionValue(env.VERCEL_ENV) ||
    env.VERCEL === '1'
  );
}

export function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, '');
}

export function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;

  let difference = 0;
  for (let index = 0; index < left.length; index++) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

export function isLoopbackOrigin(origin: string): boolean {
  try {
    const hostname = new URL(origin).hostname.toLowerCase();
    return (
      LOOPBACK_HOSTNAMES.has(hostname) ||
      hostname.endsWith('.localhost')
    );
  } catch {
    return false;
  }
}

function normalizeOrigins(
  origins: readonly string[],
  isProduction: boolean
): string[] {
  return [
    ...new Set(
      origins
        .filter((origin): origin is string => Boolean(origin))
        .map(normalizeOrigin)
        .filter(
          (origin) =>
            origin.length > 0 &&
            (!isProduction || !isLoopbackOrigin(origin))
        )
    ),
  ];
}

export function runtimeOrigins(
  env: SecurityEnv,
  isProduction = isProductionRuntime(env)
): string[] {
  return normalizeOrigins(
    [env.CORS_ORIGIN ?? '', env.BETTER_AUTH_URL ?? ''],
    isProduction
  );
}

export function corsOrigins(
  env: SecurityEnv,
  isProduction = isProductionRuntime(env)
): string[] {
  const configured = runtimeOrigins(env, isProduction);
  if (isProduction) return configured;
  return normalizeOrigins(
    [...configured, ...LOCAL_DEV_ORIGINS],
    isProduction
  );
}

export function authTrustedOrigins(
  runtimeTrustedOrigins: readonly string[],
  isProduction: boolean
): string[] {
  return normalizeOrigins(
    isProduction
      ? runtimeTrustedOrigins
      : [...runtimeTrustedOrigins, ...LOCAL_DEV_ORIGINS],
    isProduction
  );
}
