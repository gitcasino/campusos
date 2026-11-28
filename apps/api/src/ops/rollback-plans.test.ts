import { fileURLToPath, URL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readMigrationSet } from '../../../../db/migration-gate';
import {
  assertRollbackPlanApproved,
  buildRollbackPlan,
  formatRollbackPlan,
} from '../../../../db/rollback-plans';
import { assertDisposableRollbackUrl } from '../../../../db/rollback';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../../db/migrations/', import.meta.url));

describe('rollback planning', () => {
  it('classifies the current migration history conservatively', () => {
    const migrationSet = readMigrationSet(MIGRATIONS_DIR);
    const plan = buildRollbackPlan(migrationSet, 3);
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]?.tag).toBe('0003_illegal_morbius');
    expect(plan.steps[0]?.classification).toBe('irreversible');
    expect(plan.blockedByIrreversible).toBe(true);
    expect(formatRollbackPlan(plan)).toContain('Do not drop "btree_gist" automatically');
  });

  it('blocks rollback to the foundational migration and requires approval', () => {
    const migrationSet = readMigrationSet(MIGRATIONS_DIR);
    const plan = buildRollbackPlan(migrationSet, 0);
    expect(plan.steps.map((step) => step.tag)).toEqual([
      '0003_illegal_morbius',
      '0002_breezy_the_enforcers',
      '0001_cooing_shockwave',
      '0000_opposite_nebula',
    ]);
    expect(() => assertRollbackPlanApproved(plan, {})).toThrow(/destructive confirmation/);
    expect(() =>
      assertRollbackPlanApproved(plan, {
        confirmDestructive: true,
        acknowledgeIrreversible: true,
      }),
    ).not.toThrow();
  });

  it('refuses non-disposable rollback URLs', () => {
    expect(() =>
      assertDisposableRollbackUrl('postgresql://user@neon.example.com/campusos_prod', {
        allowRollback: true,
        env: {},
      }),
    ).toThrow(/local disposable/);
    expect(() =>
      assertDisposableRollbackUrl('postgresql://postgres@127.0.0.1/campusos_dev', {
        allowRollback: true,
        env: {},
      }),
    ).toThrow(/explicitly disposable/);
    expect(() =>
      assertDisposableRollbackUrl('postgresql://postgres@127.0.0.1/campusos_rollback_test', {
        env: {},
      }),
    ).toThrow(/allowRollback/);
    expect(
      assertDisposableRollbackUrl('postgresql://postgres@127.0.0.1/campusos_rollback_test', {
        allowRollback: true,
        env: {},
      }),
    ).toContain('campusos_rollback_test');
  });
});
