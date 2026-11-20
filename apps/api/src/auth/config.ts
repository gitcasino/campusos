// Better Auth configuration
// Per spec.md section 4: email/username + password login, secure server-side sessions

import { betterAuth } from 'better-auth';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { createDbClient } from '../db/client';
import { authTrustedOrigins } from '../lib/security';
import * as schema from '@campusos/db';

function assertProductionAuthUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Production BETTER_AUTH_URL must be an absolute HTTPS URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Production BETTER_AUTH_URL must use HTTPS');
  }
}

export const createAuth = (
  databaseUrl: string,
  secret: string,
  url: string,
  runtimeTrustedOrigins: string[] = [],
  isProduction = false
) => {
  if (isProduction) assertProductionAuthUrl(url);

  return betterAuth({
    database: drizzleAdapter(createDbClient(databaseUrl), {
      provider: 'pg',
      schema,
    }),
    advanced: {
      database: {
        // The schema requires UUID primary keys on user/session/account;
        // Better Auth's default nano-style ids are rejected by Postgres.
        generateId: () => crypto.randomUUID(),
      },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      requireEmailVerification: false,
    },
    session: {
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
    trustedOrigins: authTrustedOrigins(
      runtimeTrustedOrigins,
      isProduction
    ),
  });
};

export type Auth = ReturnType<typeof createAuth>;

// Extract Session and User types from the auth instance
export type Session = Auth['$Infer']['Session']['session'];
export type User = Auth['$Infer']['Session']['user'];
