// Database client configuration for Cloudflare Workers with Neon
// Per spec.md: Drizzle ORM + Neon serverless driver

import { drizzle } from 'drizzle-orm/neon-http';
import { neon } from '@neondatabase/serverless';
import * as schema from '@campusos/db';

export function createDbClient(databaseUrl: string, signal?: AbortSignal) {
  const sql = neon(
    databaseUrl,
    signal ? { fetchOptions: { signal } } : undefined
  );
  return drizzle(sql, { schema });
}

export type Database = ReturnType<typeof createDbClient>;