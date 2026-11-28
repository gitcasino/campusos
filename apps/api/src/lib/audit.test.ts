import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { auditEvent } from '@campusos/db';
import type { Database } from '../db/client';
import {
  AuditPersistenceError,
  AuditValidationError,
  auditFromContext,
  prepareAuditEvent,
  writeAudit,
  writeBestEffortAudit,
  type AuditInput,
} from './audit';

interface InsertCall {
  table: unknown;
  row: Record<string, unknown>;
}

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

let warn: MockInstance;

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('prepareAuditEvent', () => {
  it('produces a deterministic id for the same request and event', () => {
    const first = prepareAuditEvent(input());
    const second = prepareAuditEvent(input());
    expect(first.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(second.id).toBe(first.id);
  });

  it('changes the id when the request id changes', () => {
    expect(prepareAuditEvent(input()).id).not.toBe(prepareAuditEvent(input({ requestId: 'req-2' })).id);
  });

  it('uses a random id when no request id is present', () => {
    const first = prepareAuditEvent(input({ requestId: null }));
    const second = prepareAuditEvent(input({ requestId: null }));
    expect(first.id).not.toBe(second.id);
  });

  it('defaults missing resource and request ids to null', () => {
    const event = prepareAuditEvent(input({ resourceId: undefined, requestId: undefined }));
    expect(event.resourceId).toBeNull();
    expect(event.requestId).toBeNull();
  });

  it('drops sensitive metadata keys and redacts email-like values', () => {
    const event = prepareAuditEvent(input({
      metadata: {
        password: 'hunter2-not-a-real-secret',
        token: 'secret-token',
        email: 'student@example.edu',
        reason: 'invalid_credentials',
        note: 'person@example.edu',
      },
    }));
    expect(event.metadata).toEqual({
      reason: 'invalid_credentials',
      note: '[redacted]',
    });
  });

  it('caps oversized metadata', () => {
    const event = prepareAuditEvent(input({
      metadata: {
        values: Array.from({ length: 100 }, (_, index) => `item-${index}`),
      },
    }));
    expect(JSON.stringify(event.metadata)).toContain('more items');
    expect(JSON.stringify(event.metadata).length).toBeLessThan(4096);
  });

  it('rejects invalid actions and resource types', () => {
    expect(() => prepareAuditEvent(input({ action: 'BAD ACTION' }))).toThrow(AuditValidationError);
    expect(() => prepareAuditEvent(input({ resourceType: 'bad-type' }))).toThrow(AuditValidationError);
  });

  it('rejects control characters in identifiers', () => {
    expect(() => prepareAuditEvent(input({ resourceId: 'bad\nid' }))).toThrow(AuditValidationError);
  });

  it('builds audit input from an auth context with role and outcome', () => {
    const built = auditFromContext(
      { actorUserId: 'user-1', requestId: 'req-7', role: 'admin' },
      { action: 'fee.updated', resourceType: 'fee_record', resourceId: 'fee-1' }
    );
    expect(built).toMatchObject({
      actorUserId: 'user-1',
      requestId: 'req-7',
      role: 'admin',
      outcome: 'success',
      action: 'fee.updated',
    });
  });
});

describe('writeAudit', () => {
  it('inserts the prepared event into the audit_event table', async () => {
    const { db, inserts } = makeDb();
    const event = prepareAuditEvent(input());
    await writeAudit(db, input());
    expect(inserts).toHaveLength(1);
    expect(inserts[0].table).toBe(auditEvent);
    expect(inserts[0].row).toEqual(event);
  });

  it('throws an opaque error when persistence fails', async () => {
    const { db } = makeDb(new Error('insert failed with secret detail'));
    await expect(writeAudit(db, input({ metadata: { password: 'hunter2' } }))).rejects.toThrow(AuditPersistenceError);
  });

  it('logs a structured failure without metadata', async () => {
    const { db } = makeDb(new Error('insert failed'));
    await expect(writeAudit(db, input({ metadata: { password: 'hunter2' } }))).rejects.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    const payload = JSON.parse(line) as Record<string, unknown>;
    expect(payload).toMatchObject({
      level: 'warn',
      event: 'audit.write_failed',
      action: 'student.create',
      requestId: 'req-1',
    });
    expect(line).not.toContain('hunter2');
  });
});

describe('writeBestEffortAudit', () => {
  it('returns true when the event is persisted', async () => {
    const { db } = makeDb();
    await expect(writeBestEffortAudit(db, input())).resolves.toBe(true);
  });

  it('logs and returns false when persistence fails', async () => {
    const { db } = makeDb(new Error('insert failed'));
    await expect(writeBestEffortAudit(db, input())).resolves.toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('returns false without logging when no database is available', async () => {
    await expect(writeBestEffortAudit(undefined, input())).resolves.toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });
});
