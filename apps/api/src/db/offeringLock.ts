import { sql } from 'drizzle-orm';
import type { AtomicStatement } from './batch';
import type { Database } from './client';

export const OFFERING_LOCK_KEY = 0x4f666672;
export const NOTE_LOCK_KEY = 0x4e6f7465;
export const ASSIGNMENT_LOCK_KEY = 0x4173736e;
export const FACULTY_SUBJECT_LOCK_KEY = 0x46617375;
export const CIRCULAR_LOCK_KEY = 0x43697263;

export function resourceLockStatement(db: Database, key: number): AtomicStatement {
  return db.execute(sql`select pg_advisory_xact_lock(${key})`);
}

export function offeringLockStatement(db: Database): AtomicStatement {
  return resourceLockStatement(db, OFFERING_LOCK_KEY);
}

export function noteLockStatement(db: Database): AtomicStatement {
  return resourceLockStatement(db, NOTE_LOCK_KEY);
}

export function assignmentLockStatement(db: Database): AtomicStatement {
  return resourceLockStatement(db, ASSIGNMENT_LOCK_KEY);
}

export function facultySubjectLockStatement(db: Database): AtomicStatement {
  return resourceLockStatement(db, FACULTY_SUBJECT_LOCK_KEY);
}

export function circularLockStatement(db: Database): AtomicStatement {
  return resourceLockStatement(db, CIRCULAR_LOCK_KEY);
}
