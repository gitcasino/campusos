# Migration Rollback and Schema Drift

## Scope

This document defines how CampusOS classifies rollback safety and detects schema drift. It complements `docs/operations/database-migrations.md`. It does not authorize production rollback, does not provide automatic down migrations, and does not allow CI or application startup to connect to production.

No secret values belong in this document. Use the deployment provider or a secret manager for database URLs.

## Safety principles

- Historical migrations `0000` through `0003` are immutable.
- Production rollback is never automatic.
- A migration does not have a safe inverse merely because its SQL can be inverted syntactically.
- Dropping tables, columns, constraints, or extensions requires a reviewed plan and explicit approval.
- Data deletion or rewrite is never silent.
- Rollback experiments run only against a newly created disposable local database with an explicit `campusos_*` database name and explicit rollback consent.
- `DATABASE_URL` is never used by validation or rollback tooling.

## What drift control checks

Static checks run without a database connection:

1. Journal tags, order, timestamps, SQL filenames, snapshot filenames, snapshot chain, and trusted SHA-256 hashes.
2. Current Drizzle schema definitions in `db/schema/index.ts` match the latest committed Drizzle snapshot.
3. SQL-only objects remain present in migration SQL:
   - `btree_gist`
   - five exclusion constraints added in `db/migrations/0003_illegal_morbius.sql`

Runtime checks run only against a disposable database:

1. The complete migration sequence applies from empty.
2. The ledger contains exactly the expected hashes in order.
3. A second migration run applies nothing and leaves the ledger unchanged.
4. The migrated PostgreSQL catalog matches the expected schema for:
   - tables
   - columns
   - types
   - nullability
   - defaults
   - primary keys
   - foreign keys and referential actions
   - unique constraints, including `NULLS NOT DISTINCT`
   - check constraints
   - non-constraint indexes, including uniqueness, method, column order, direction, null ordering, and predicate
   - enums and label order
   - required non-system extensions
   - SQL-only exclusion constraints

Names, casts, redundant parentheses, whitespace, and PostgreSQL display formatting are normalized before comparison. Semantic equivalence of complex SQL expressions is not claimed; SQL-only objects are protected by pinned committed SQL statements plus `db/migrations/meta/trusted-hashes.json`.

`drizzle-kit pushSchema` is not used as a gate. It reports a false positive for the current `result_student_subject_assessment_unique` constraint and cannot see SQL-only objects.

## Commands

Static validation with no database connection:

```bash
pnpm db:validate:migrations:static
```

Full validation against a disposable local PostgreSQL database:

```bash
CAMPUSOS_TEST_POSTGRES_URL=postgresql://postgres@127.0.0.1:5432/campusos_local pnpm db:validate:migrations
```

The URL must be local, must identify a `campusos*` database, and must not run under a production environment marker. Connection strings are redacted in failure output.

Rollback plans are generated in code from `db/rollback-plans.ts` and inspected in unit tests. There is no production rollback command.

## Rollback classification

| Migration | Classification | Reason |
|---|---|---|
| `0000_opposite_nebula` | `irreversible` | Foundational schema; inverse would drop all application tables and their data. |
| `0001_cooing_shockwave` | `manual-data-loss` | Adds `user.bio`, `user.phone`, and `user.disabled_at`; dropping them destroys values. |
| `0002_breezy_the_enforcers` | `manual-data-loss` | Creates `rate_limit_counter`; dropping it destroys operational state. |
| `0003_illegal_morbius` | `irreversible` | Adds integrity constraints and an extension whose prior ownership cannot be inferred. |

Plan generation is conservative:

- `buildRollbackPlan(migrationSet, targetMigrations)` lists every migration that would be undone, newest first.
- A plan that includes an irreversible migration is marked `blockedByIrreversible`.
- Every non-empty plan requires `confirmDestructive`.
- Irreversible plans additionally require `acknowledgeIrreversible`.
- The tool emits step-by-step operations and warnings; it does not execute a production rollback.

## Disposable rollback experiments

`db/rollback.ts` provides `runRollbackExperiment`. It:

1. Requires local ephemeral admin credentials.
2. Requires `allowRollback: true` or `CAMPUSOS_ALLOW_ROLLBACK_EXPERIMENT=1`.
3. Creates a new `campusos_migration_gate_*` database.
4. Applies all committed migrations.
5. Creates and removes a reversible marker column under `statement_timeout = 10000` and `lock_timeout = 5000`.
6. Verifies the marker is gone and drops the disposable database.

Non-local URLs, production environment markers, ordinary `campusos_dev` URLs, and missing consent are refused before any database work.

## Ledger and failure diagnostics

`inspectMigrationLedger` reports:

- `applied`: expected hashes present in the ledger.
- `missing`: journal migrations absent from the ledger.
- `unexpected`: ledger hashes not present in the journal.
- `pending`: journal migrations still absent from the ledger.

Migration application failures are wrapped with `migration application failed`, and connection strings are redacted. Do not print raw provider URLs into logs.

## CI behavior

The existing `checks` job runs `pnpm db:validate:migrations`. That command now includes static drift validation and disposable runtime catalog validation. No new workflow job is required, and the migration gate still never connects to production.

## Operator procedure

When drift is suspected:

1. Stop further migration and deployment attempts.
2. Run `pnpm db:validate:migrations:static` on the deployed commit.
3. Reproduce on a disposable database with `pnpm db:validate:migrations`.
4. Inspect the reported path and compare it to `db/schema/index.ts`, the latest snapshot, and SQL-only registry entries.
5. Do not edit historical migrations.
6. Add a new forward migration through `pnpm db:generate` after review.
7. Re-run static, disposable, and integration checks.
8. Escalate to the database owner if ledger state is unclear.

When rollback is requested:

1. Generate and review the plan from `db/rollback-plans.ts`.
2. Confirm a verified backup or restore point; see `docs/operations/database-backup-recovery.md`.
3. Do not execute irreversible steps automatically.
4. Require explicit destructive and irreversible approval from the incident owner.
5. Prefer forward fixes and verified restores over inverse SQL.
6. Never run rollback experiments against production or shared development databases.

## Limitations

- Catalog comparison detects missing, extra, renamed, and structurally changed objects against the expected model. It does not prove query-plan equivalence.
- Complex exclusion expressions are protected by pinned migration SQL text; changing them requires an intentional reviewed registry and baseline change.
- Concurrent migration execution remains an operator discipline; no repository-level migration lock is implemented.
- Provider-managed production databases are never contacted by these checks.
