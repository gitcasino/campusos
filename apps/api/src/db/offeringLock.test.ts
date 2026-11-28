import { describe, expect, it } from 'vitest';
import { createRecordingDb } from '../repositories/recordingClient';
import {
  ADVISORY_GLOBAL_NAMESPACE,
  ADVISORY_RESOURCE_NAMESPACE,
  advisoryKey,
  globalLockStatement,
  hashAdvisoryKey,
  offeringLockStatement,
  resourceLockStatements,
  resourceLockStatement,
} from './offeringLock';

describe('advisory lock keys', () => {
  it('hashes deterministically into the signed int4 range', () => {
    const key = hashAdvisoryKey('fee:student:tuition:2026T1');
    expect(hashAdvisoryKey('fee:student:tuition:2026T1')).toBe(key);
    expect(Number.isInteger(key)).toBe(true);
    expect(key).toBeGreaterThanOrEqual(-2147483648);
    expect(key).toBeLessThanOrEqual(2147483647);
    expect(hashAdvisoryKey('fee:student:tuition:2026T2')).not.toBe(key);
  });

  it('separates composite key parts unambiguously', () => {
    expect(advisoryKey('a:b', 'c')).not.toBe(advisoryKey('a', 'b:c'));
    expect(advisoryKey('fee', 's1', 'tuition', '2026T1')).not.toBe(advisoryKey('fee-id', 's1'));
  });

  it('emits the two-integer form with separate global and resource namespaces', async () => {
    const { db, queries } = createRecordingDb([[], [], []]);
    const key = advisoryKey('circular', 'cir1');
    await globalLockStatement(db, 42);
    await resourceLockStatement(db, key);
    expect(queries[0].sql).toContain('select pg_advisory_xact_lock($1, $2)');
    expect(queries[0].sql).not.toContain('hashtext');
    expect(queries[0].params).toEqual([ADVISORY_GLOBAL_NAMESPACE, 42]);
    expect(queries[1].params).toEqual([ADVISORY_RESOURCE_NAMESPACE, key]);
    await offeringLockStatement(db);
    expect(queries[2].params).toEqual([ADVISORY_GLOBAL_NAMESPACE, 0x4f666672]);
  });

  it('sorts and deduplicates multi-key acquisition by int4 key value', async () => {
    const { db, queries } = createRecordingDb([[], [], []]);
    const keys = [advisoryKey('z'), advisoryKey('a'), advisoryKey('m'), advisoryKey('a')];
    const sorted = [...new Set(keys)].sort((left, right) => left - right);
    const statements = resourceLockStatements(db, keys);
    expect(statements).toHaveLength(sorted.length);
    for (const statement of statements) await statement;
    expect(queries.map((query) => query.params[1])).toEqual(sorted);
    expect(queries.every((query) => query.params[0] === ADVISORY_RESOURCE_NAMESPACE)).toBe(true);
  });
});
