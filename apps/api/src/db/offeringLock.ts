import { sql } from 'drizzle-orm';
import type { AtomicStatement } from './batch';
import type { Database } from './client';

export const ADVISORY_GLOBAL_NAMESPACE = 0x43616d70;
export const ADVISORY_RESOURCE_NAMESPACE = 0x5265734f;

export const OFFERING_LOCK_KEY = 0x4f666672;
export const NOTE_LOCK_KEY = 0x4e6f7465;
export const ASSIGNMENT_LOCK_KEY = 0x4173736e;
export const FACULTY_SUBJECT_LOCK_KEY = 0x46617375;
export const CIRCULAR_LOCK_KEY = 0x43697263;

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const KEY_SEPARATOR = '\u0000';

export function hashAdvisoryKey(value: string): number {
  let hash = FNV_OFFSET_BASIS;
  const encoder = new (globalThis as unknown as {
    TextEncoder: new () => { encode: (_value: string) => Uint8Array };
  }).TextEncoder();
  for (const byte of encoder.encode(value)) {
    hash ^= byte;
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash > 0x7fffffff ? hash - 0x100000000 : hash;
}

export function advisoryKey(...parts: readonly string[]): number {
  return hashAdvisoryKey(parts.join(KEY_SEPARATOR));
}

export function globalLockStatement(db: Database, key: number): AtomicStatement {
  return db.execute(sql`select pg_advisory_xact_lock(${ADVISORY_GLOBAL_NAMESPACE}, ${key})`);
}

export function resourceLockStatement(db: Database, key: number): AtomicStatement {
  return db.execute(sql`select pg_advisory_xact_lock(${ADVISORY_RESOURCE_NAMESPACE}, ${key})`);
}

export function resourceLockStatements(db: Database, keys: readonly number[]): AtomicStatement[] {
  return [...new Set(keys)]
    .sort((left, right) => left - right)
    .map((key) => resourceLockStatement(db, key));
}

export function offeringLockStatement(db: Database): AtomicStatement {
  return globalLockStatement(db, OFFERING_LOCK_KEY);
}

export function facultySubjectLockStatement(db: Database): AtomicStatement {
  return globalLockStatement(db, FACULTY_SUBJECT_LOCK_KEY);
}
