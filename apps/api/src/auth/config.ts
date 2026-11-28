// Better Auth configuration
// Per spec.md section 4: email/username + password login, secure server-side sessions

import { betterAuth } from 'better-auth';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { createDbClient } from '../db/client';
import { authTrustedOrigins } from '../lib/security';
import * as schema from '@campusos/db';

const SEVEN_DAYS_IN_SECONDS = 60 * 60 * 24 * 7;
const ONE_DAY_IN_SECONDS = 60 * 60 * 24;
const MIN_SECRET_LENGTH = 32;

function assertProductionAuthConfig(
  url: string,
  secret: string,
  trustedOrigins: readonly string[]
): void {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error('Production BETTER_AUTH_URL must be an absolute HTTPS URL');
  }

  if (parsedUrl.protocol !== 'https:') {
    throw new Error('Production BETTER_AUTH_URL must use HTTPS');
  }

  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `Production BETTER_AUTH_SECRET must be at least ${MIN_SECRET_LENGTH} characters`
    );
  }

  if (trustedOrigins.length === 0) {
    throw new Error('Production authentication requires a trusted origin');
  }

  for (const origin of trustedOrigins) {
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(origin);
    } catch {
      throw new Error('Production trusted origins must be absolute HTTPS URLs');
    }

    if (parsedOrigin.protocol !== 'https:') {
      throw new Error('Production trusted origins must use HTTPS');
    }
  }
}

export const createAuth = (
  databaseUrl: string,
  secret: string,
  url: string,
  runtimeTrustedOrigins: string[] = [],
  isProduction = false,
  signal?: AbortSignal
) => {
  const trustedOrigins = authTrustedOrigins(
    runtimeTrustedOrigins,
    isProduction
  );

  if (isProduction) {
    assertProductionAuthConfig(url, secret, trustedOrigins);
  }

  return betterAuth({
    database: drizzleAdapter(createDbClient(databaseUrl, signal), {
      provider: 'pg',
      schema,
    }),
    advanced: {
      database: {
        // The schema requires UUID primary keys on user/session/account;
        // Better Auth's default nano-style ids are rejected by Postgres.
        generateId: () => crypto.randomUUID(),
      },
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
      },
      useSecureCookies: isProduction,
      disableCSRFCheck: false,
      disableOriginCheck: false,
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      requireEmailVerification: false,
      minPasswordLength: 8,
      maxPasswordLength: 128,
    },
    session: {
      expiresIn: SEVEN_DAYS_IN_SECONDS,
      updateAge: ONE_DAY_IN_SECONDS,
      freshAge: ONE_DAY_IN_SECONDS,
      disableSessionRefresh: false,
      deferSessionRefresh: false,
      cookieCache: {
        enabled: false,
      },
    },
    user: {
      additionalFields: {
        role: {
          type: 'string',
          required: true,
          input: false,
        },
      },
    },
    secret,
    baseURL: url,
    // Trusted origins for Better Auth's own request-origin check. The
    // runtime origins (CORS_ORIGIN, BETTER_AUTH_URL) keep production
    // logins working; localhost is trusted only outside production.
    trustedOrigins,
  });
};

export type Auth = ReturnType<typeof createAuth>;

// Extract Session and User types from the auth instance
export type Session = Auth['$Infer']['Session']['session'];
export type User = Auth['$Infer']['Session']['user'];
export type SessionResolution = {
  headers?: Headers;
  response: { session: Session; user: User } | null;
} | null;
