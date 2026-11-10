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
      requireEmailVerification: false, // Admin-mediated password reset initially per spec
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
          defaultValue: 'student',
          input: false, // Client input never reaches role; the hook below sets it
        },
      },
    },
    databaseHooks: {
      user: {
        create: {
          // Explicitly assigns the STUDENT role on every account creation.
          // Public self-registration must never leave role blank and must
          // never honor a client-supplied role (input:false above rejects
          // client input; this hook stamps the server-side value).
          before: async (user) => {
            const student = { ...user, role: 'student' as const };
            return { data: student };
          },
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
