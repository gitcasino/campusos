// Unit tests for audit log persistence (spec.md section 6). The mock sits
// on the drizzle insert boundary (db.insert(...).values(...)); writeAudit
// itself runs unchanged, including its failure handling.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { auditEvent } from '@campusos/db';
import type { Database } from '../db/client';
import { writeAudit, type AuditInput } from './audit';

interface InsertCall {
  table: unknown;
  row: Record<string, unknown>;
}

/** Chainable stub for the drizzle insert builder writeAudit chains on. */
function makeDb(failWith?: Error): { db: Database; inserts: InsertCall[] } {
  const inserts: InsertCall[] = [];
  const db = {
    insert: (table: unknown) => ({
      values: (row: Record<string, unknown>) => {
        inserts.push({ table, row });
        if (failWith) return Promise.reject(failWith);
        return Promise.resolve({ rowCount: 1 });
      },
    }),
  } as unknown as Database;
  return { db, inserts };
}

function input(overrides: Partial<AuditInput> = {}): AuditInput {
  return {
    actorUserId: 'user-42',
    action: 'student.create',
    resourceType: 'student',
    resourceId: 'stu-1',
    requestId: 'req-1',
    metadata: { registrationNumber: 'REG-1' },
    ...overrides,
  };
}

let consoleError: MockInstance;

beforeEach(() => {
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('successful persistence', () => {
  it('inserts the actor user id into the audit_event table', async () => {
    const { db, inserts } = makeDb();
    await writeAudit(db, input());
    expect(inserts).toHaveLength(1);
    expect(inserts[0].table).toBe(auditEvent);
    expect(inserts[0].row.actorUserId).toBe('user-42');
  });

  it('persists the action and resource type', async () => {
    const { db, inserts } = makeDb();
    await writeAudit(db, input());
    expect(inserts[0].row.action).toBe('student.create');
    expect(inserts[0].row.resourceType).toBe('student');
  });

  it('persists the resource id', async () => {
    const { db, inserts } = makeDb();
    await writeAudit(db, input({ resourceId: 'stu-99' }));
    expect(inserts[0].row.resourceId).toBe('stu-99');
  });

  it('persists the request id', async () => {
    const { db, inserts } = makeDb();
    await writeAudit(db, input({ requestId: 'req-99' }));
    expect(inserts[0].row.requestId).toBe('req-99');
  });

  it('defaults a missing resource id and request id to null', async () => {
    const { db, inserts } = makeDb();
    await writeAudit(db, input({ resourceId: undefined, requestId: undefined }));
    expect(inserts[0].row.resourceId).toBeNull();
    expect(inserts[0].row.requestId).toBeNull();
  });

  it('defaults missing metadata to null', async () => {
    const { db, inserts } = makeDb();
    await writeAudit(db, input({ metadata: undefined }));
    expect(inserts[0].row.metadata).toBeNull();
  });

  it('preserves supplied metadata by reference', async () => {
    const { db, inserts } = makeDb();
    const metadata = { ip: '10.0.0.1', attempts: 2 };
    await writeAudit(db, input({ metadata }));
    expect(inserts[0].row.metadata).toBe(metadata);
  });

  it('supports a null actor user id', async () => {
    const { db, inserts } = makeDb();
    await writeAudit(db, input({ actorUserId: null }));
    expect(inserts[0].row.actorUserId).toBeNull();
  });

  it('resolves without logging on success', async () => {
    const { db } = makeDb();
    await expect(writeAudit(db, input())).resolves.toBeUndefined();
    expect(consoleError).not.toHaveBeenCalled();
  });
});

describe('failure handling', () => {
  it('catches a database insertion failure without propagating it', async () => {
    const { db } = makeDb(new Error('insert failed'));
    await expect(writeAudit(db, input())).resolves.toBeUndefined();
  });

  it('logs the audit failure message through console.error', async () => {
    const { db } = makeDb(new Error('insert failed'));
    await writeAudit(db, input());
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError.mock.calls[0][0]).toBe('[audit] failed to record event');
  });

  it('passes the action and the original error to the logger', async () => {
    const failure = new Error('insert failed');
    const { db } = makeDb(failure);
    await writeAudit(db, input({ action: 'fee.waive' }));
    const payload = consoleError.mock.calls[0][1] as { action: string; err: unknown };
    expect(payload.action).toBe('fee.waive');
    expect(payload.err).toBe(failure);
  });

  it('never serialises metadata into the failure log', async () => {
    const { db } = makeDb(new Error('insert failed'));
    await writeAudit(db, input({ metadata: { password: 'hunter2-not-a-real-secret' } }));
    const payload = consoleError.mock.calls[0][1] as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual(['action', 'err']);
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('hunter2-not-a-real-secret');
  });
});
