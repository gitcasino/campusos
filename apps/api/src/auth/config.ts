// Better Auth configuration placeholder
// Full implementation will be added during authentication feature implementation
// Per spec.md section 4: email/username + password login, secure server-side sessions

import { betterAuth } from 'better-auth';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { createDbClient } from '../db/client';

export const auth = (databaseUrl: string) =>
  betterAuth({
    database: drizzleAdapter(createDbClient(databaseUrl), {
      provider: 'pg',
    }),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false, // Admin-mediated password reset initially per spec
    },
    session: {
      cookieCache: {
        enabled: true,
        maxAge: 60 * 60 * 24 * 7, // 7 days
      },
    },
    trustedOrigins: ['http://localhost:5173'],
  });
