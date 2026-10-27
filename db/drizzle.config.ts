import 'dotenv/config';
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'drizzle-kit';

// Workspace package runs with db/ as cwd; fall back to the repo-root .env.
dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)), override: false });

export default defineConfig({
  schema: './schema/index.ts',
  out: './migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/campusos',
  },
  verbose: true,
  strict: true,
});