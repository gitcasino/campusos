import {
  MigrationValidationError,
  type ValidatedMigrationSet,
} from './migration-gate';

export type RollbackClassification = 'automatic-safe' | 'manual-data-loss' | 'irreversible';

export interface MigrationRollbackPlan {
  tag: string;
  classification: RollbackClassification;
  reason: string;
  operations: string[];
  warnings: string[];
}

export interface RollbackPlan {
  fromMigrations: number;
  targetMigrations: number;
  steps: MigrationRollbackPlan[];
  requiresConfirmation: boolean;
  blockedByIrreversible: boolean;
}

const PLANS: Record<string, Omit<MigrationRollbackPlan, 'tag'>> = {
  '0000_opposite_nebula': {
    classification: 'irreversible',
    reason: 'Foundational schema migration; the inverse would drop all application tables and their data.',
    operations: [
      'Rebuild the database from a reviewed backup or create a new database and replay a reviewed migration history.',
    ],
    warnings: [
      'Do not generate a down migration that drops the base schema.',
      'Existing records cannot be reconstructed from the inverse of this migration.',
    ],
  },
  '0001_cooing_shockwave': {
    classification: 'manual-data-loss',
    reason: 'Adds user profile columns; dropping them destroys any values written since deployment.',
    operations: [
      'ALTER TABLE "user" DROP COLUMN "disabled_at";',
      'ALTER TABLE "user" DROP COLUMN "phone";',
      'ALTER TABLE "user" DROP COLUMN "bio";',
    ],
    warnings: [
      'Archive or export column values before any destructive rollback.',
      'Require an explicit data-loss approval before executing these steps.',
    ],
  },
  '0002_breezy_the_enforcers': {
    classification: 'manual-data-loss',
    reason: 'Creates the rate-limit table and index; dropping the table destroys current rate-limit state.',
    operations: [
      'DROP INDEX IF EXISTS "rate_limit_counter_reset_at_idx";',
      'DROP TABLE IF EXISTS "rate_limit_counter";',
    ],
    warnings: [
      'Rate-limit counters may contain operational state that must be preserved.',
      'Require an explicit data-loss approval before executing these steps.',
    ],
  },
  '0003_illegal_morbius': {
    classification: 'irreversible',
    reason:
      'Adds integrity constraints and an extension whose prior existence cannot be inferred; removing them weakens invariants.',
    operations: [
      'ALTER TABLE "result" DROP CONSTRAINT IF EXISTS "result_student_subject_assessment_unique";',
      'ALTER TABLE "fee_record" DROP CONSTRAINT IF EXISTS "fee_student_type_term_unique";',
      'ALTER TABLE "exam_entry" DROP CONSTRAINT IF EXISTS "exam_published_no_overlap";',
      'ALTER TABLE "timetable_entry" DROP CONSTRAINT IF EXISTS "timetable_cohort_section_no_overlap";',
      'ALTER TABLE "timetable_entry" DROP CONSTRAINT IF EXISTS "timetable_cohort_null_no_overlap";',
      'ALTER TABLE "timetable_entry" DROP CONSTRAINT IF EXISTS "timetable_room_no_overlap";',
      'ALTER TABLE "timetable_entry" DROP CONSTRAINT IF EXISTS "timetable_faculty_no_overlap";',
      'Do not drop "btree_gist" automatically; verify dependants first.',
    ],
    warnings: [
      'Constraint removal permits data that the migration was designed to reject.',
      'The extension may have existed before this migration; never infer automatic ownership.',
      'Require explicit approval and a reviewed post-rollback integrity check.',
    ],
  },
};

function fail(message: string): never {
  throw new MigrationValidationError(message);
}

export function rollbackPlanForTag(tag: string): MigrationRollbackPlan {
  const plan = PLANS[tag];
  if (!plan) fail(`no rollback classification for migration ${tag}`);
  return {
    tag,
    classification: plan.classification,
    reason: plan.reason,
    operations: [...plan.operations],
    warnings: [...plan.warnings],
  };
}

export function buildRollbackPlan(
  migrationSet: ValidatedMigrationSet,
  targetMigrations: number,
): RollbackPlan {
  if (!Number.isInteger(targetMigrations)) fail('rollback target must be an integer');
  if (targetMigrations < 0 || targetMigrations > migrationSet.files.length) {
    fail(`rollback target ${targetMigrations} is outside applied migration range`);
  }

  const steps = migrationSet.files
    .slice(targetMigrations)
    .reverse()
    .map((file) => rollbackPlanForTag(file.tag));

  return {
    fromMigrations: migrationSet.files.length,
    targetMigrations,
    steps,
    requiresConfirmation: steps.length > 0,
    blockedByIrreversible: steps.some((step) => step.classification === 'irreversible'),
  };
}

export function assertRollbackPlanApproved(
  plan: RollbackPlan,
  approval: { confirmDestructive?: boolean; acknowledgeIrreversible?: boolean },
) {
  if (plan.steps.length === 0) return;
  if (!approval.confirmDestructive) fail('rollback requires explicit destructive confirmation');
  if (plan.blockedByIrreversible && !approval.acknowledgeIrreversible) {
    fail('rollback includes an irreversible migration and requires explicit acknowledgement');
  }
}

export function formatRollbackPlan(plan: RollbackPlan): string {
  const lines = [
    `Rollback from ${plan.fromMigrations} applied migrations to ${plan.targetMigrations}.`,
    `Irreversible steps: ${plan.blockedByIrreversible ? 'yes' : 'no'}.`,
  ];
  for (const step of plan.steps) {
    lines.push('', `${step.tag} [${step.classification}]`);
    lines.push(`Reason: ${step.reason}`);
    for (const operation of step.operations) lines.push(`  - ${operation}`);
    for (const warning of step.warnings) lines.push(`  ! ${warning}`);
  }
  return lines.join('\n');
}
