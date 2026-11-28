# Database Migrations

## Scope

CampusOS uses DrizzleKit for migration generation and Drizzle's PostgreSQL migrator for applying migrations. This document covers the current migration process, the CI compatibility gate, deployment sequencing, and operator responsibilities. It does not authorize migrations against production from CI or from application startup.

No secret values belong in this document. Use the deployment provider or a secret manager for `DATABASE_URL` and `DATABASE_URL_UNPOOLED`.

## Migration architecture

### Verified mechanics

- Schema source: `db/schema/index.ts`.
- DrizzleKit config: `db/drizzle.config.ts`, dialect `postgresql`, output directory `db/migrations`.
- Migration files: `db/migrations/0000_opposite_nebula.sql`, `0001_cooing_shockwave.sql`, `0002_breezy_the_enforcers.sql`, `0003_illegal_morbius.sql`.
- Migration journal: `db/migrations/meta/_journal.json`.
- Snapshots: `db/migrations/meta/0000_snapshot.json`, `0001_snapshot.json`, `0002_snapshot.json`, `0003_snapshot.json`.
- Trusted hash baseline: `db/migrations/meta/trusted-hashes.json`.
- Runtime migration ledger: `drizzle.__drizzle_migrations`, created by Drizzle when migrations are applied.

DrizzleKit generates migrations from schema changes. Drizzle applies migration files in journal order and records a SHA-256 hash plus the journal timestamp in `drizzle.__drizzle_migrations`. The migrator skips entries whose timestamp is not newer than the last recorded entry, so journal timestamps and order are safety-critical.

Migrations are manual. The application does not run migrations at startup. Vercel configuration has no migration command or build hook; Vercel's zero-config Hono detection builds `apps/api/src/index.ts`. Wrangler is local development only.

`DATABASE_URL` is the pooled runtime URL used by the API. `DATABASE_URL_UNPOOLED` is the direct URL used by DrizzleKit when set; `db/drizzle.config.ts` otherwise falls back to `DATABASE_URL`. Use the direct/unpooled endpoint for migrations.

CI provisions a local PostgreSQL 16 service via `.github/workflows/ci.yml`. The API integration global setup in `apps/api/integration/postgres/setup.ts` creates a disposable local database and applies all migrations with `drizzle-orm/node-postgres/migrator`. Before this workstream, CI applied migrations but did not validate journal/snapshot consistency, ledger state, or schema compatibility as a dedicated gate.

Concurrent production migration execution is possible because there is no repository-level migration lock or deployment hook. Only one operator or automated job may apply migrations to a given database at a time.

## Commands

Generate a migration after an intentional schema change:

```bash
pnpm db:generate
```

Apply migrations locally or to an explicitly selected non-production database:

```bash
pnpm db:migrate
```

Validate migration history and schema drift without any database connection:

```bash
pnpm db:validate:migrations:static
```

This now verifies trusted migration hashes, current Drizzle definitions against the latest snapshot, and SQL-only objects. See `docs/operations/migration-rollback-and-schema-drift.md` for the full drift model and rollback classification.

Run the full gate against a disposable local PostgreSQL database:

```bash
CAMPUSOS_TEST_POSTGRES_URL=postgresql://postgres@127.0.0.1:5432/campusos_local pnpm db:validate:migrations
```

`CAMPUSOS_TEST_POSTGRES_URL` must point to a local disposable `campusos*` database. The gate refuses non-local URLs, production environment markers, missing test URLs, and URLs that do not identify a `campusos*` database. It never reads `DATABASE_URL` and never connects to production.

## CI validation behavior

The GitHub Actions `checks` job runs:

```text
pnpm typecheck
pnpm lint
pnpm test
pnpm --filter @campusos/api test:integration
pnpm db:validate:migrations
pnpm build:api
pnpm build:web
```

The migration gate performs these checks:

1. Journal version, dialect, entry count, indices, tags, and timestamps are valid.
2. Journal tags match SQL filenames exactly; missing or extra files fail.
3. Snapshot files match journal entries and form a continuous `prevId` chain.
4. Every SQL file is non-empty and matches its pinned trusted SHA-256 hash.
5. Current Drizzle schema definitions match the latest committed snapshot.
6. SQL-only extensions and exclusion constraints remain present in migration SQL.
7. A new temporary database is created on `CAMPUSOS_TEST_POSTGRES_URL`.
8. The complete migration sequence applies from empty.
9. `drizzle.__drizzle_migrations` contains exactly the expected hashes in journal order.
10. A second migration run applies nothing and leaves the ledger unchanged.
11. The migrated PostgreSQL catalog matches the expected tables, columns, types, defaults, constraints, indexes, enums, extensions, and exclusion constraints.
12. Every table declared in the current Drizzle schema can be queried.
13. The temporary database is dropped.

A failure exits non-zero and CI fails. Error output redacts PostgreSQL connection strings.

Automated unit tests cover valid history, trusted hash mismatch, missing entries, malformed entries, duplicate tags, broken snapshot chains, snapshot drift, SQL-only object drift, rollback classification, rollback URL refusal, URL redaction, and CLI non-zero exit behavior. Disposable PostgreSQL integration tests cover fresh migration, migration failure, upgrade from the previous migration state, missing and unexpected ledger entries, constraint/index/extension drift, rollback experiment consent, reversible marker rollback, and refusal to use a non-local database.

## Current migration audit

No historical migration was rewritten.

| Severity | Finding | Reference |
|---|---|---|
| Info | Initial migration creates enums, tables, foreign keys, checks, and indexes. No `DROP`, column removal, rename, or type change exists. | `db/migrations/0000_opposite_nebula.sql:1-352` |
| Low | Several unique constraints are duplicated by unique indexes on `user.email` and `session.token`. This is redundant, not breaking. | `db/migrations/0000_opposite_nebula.sql:173`, `:260`, `:332`, `:350` |
| Low | Initial index creation uses non-concurrent `CREATE INDEX`. This is acceptable for a fresh database; future indexes on populated tables need an explicit locking plan. | `db/migrations/0000_opposite_nebula.sql:299-352` |
| Info | UUID defaults rely on `gen_random_uuid()`. CI uses PostgreSQL 16; provider version/extension support remains an external check. | `db/migrations/0000_opposite_nebula.sql:11` and throughout |
| Info | `0001` adds only nullable `bio`, `phone`, and `disabled_at` columns with no rewrite. Application code must tolerate `null`. | `db/migrations/0001_cooing_shockwave.sql:1-3` |
| Low | `0002` creates `rate_limit_counter` and an index. Deploy code that needs this table only after migration. Index creation on a populated future table could lock writes. | `db/migrations/0002_breezy_the_enforcers.sql:1-7` |
| Medium | `0003` adds two unique constraints, five exclusion constraints, and the `btree_gist` extension. Preflight checks fail the migration on existing violations. Unique and exclusion constraint creation takes table locks; apply during a maintenance window on populated production tables. | `db/migrations/0003_illegal_morbius.sql:1-94` |
| Pass | Journal indices `0-3` are sequential, tags match indices, and timestamps increase. | `db/migrations/meta/_journal.json:4-32` |
| Pass | Snapshot IDs form a continuous chain from the zero UUID. | `db/migrations/meta/0000_snapshot.json:2-4`, `0001_snapshot.json:2-5`, `0002_snapshot.json:2-5`, `0003_snapshot.json:2-5` |
| Medium | Manual migrations allow concurrent execution by two operators/jobs. The gate cannot prevent this; operational discipline must. | `package.json`, `db/package.json`, `.github/workflows/ci.yml` |

Current migrations are backward-compatible additions. No current change requires a coordinated frontend/backend lockstep deploy. Future destructive or narrowing changes must use expand-and-contract.

## Deployment sequencing

### Automated safeguards

- CI validates migration metadata and applies the full sequence to a disposable database.
- CI runs application integration tests against a database migrated from the same files.
- CI must pass before a release is considered deployable.
- The gate never connects to production.

These checks do not apply migrations to production and do not guarantee that a Vercel deployment happened after a production migration.

### Manual operator responsibilities

1. Confirm the exact commit passed CI.
2. Determine whether the commit includes a migration.
3. If it does, apply the migration to production once, using `DATABASE_URL_UNPOOLED`, before deploying code that requires the new schema.
4. Verify the production migration ledger and readiness endpoints.
5. Deploy application code only after migration verification.
6. Never run concurrent migration commands against the same database.
7. Never edit an applied migration file.

Vercel Git integration may deploy on push, but no integration is configured in this repository to run migrations. If branch protection is not configured outside this repository, require CI status checks and manual release approval. If a migration is not backward-compatible, disable automatic deployment until the migration is applied, then deploy deliberately.

## Expand-and-contract strategy

Use this strategy for any change that is not backward-compatible:

1. **Expand** — add the new structure without removing the old one. Make new columns nullable or give them safe defaults. Add new tables/indexes before code relies on them.
2. **Deploy** — release application code that reads/writes both old and new shapes where necessary.
3. **Migrate/backfill** — transform data in bounded, retryable steps; verify counts and invariants.
4. **Contract** — remove obsolete columns/tables/constraints only after no active application version uses them.

Changes requiring this strategy include:

- Dropping tables or columns.
- Renaming columns or tables.
- Changing column types or enum values.
- Adding `NOT NULL` columns to populated tables.
- Adding constraints that existing rows may violate.
- Replacing a field with a derived or replacement field.
- Removing indexes still used by old application versions.

CampusOS-specific examples:

- Adding a new nullable profile field follows expand/deploy; no contract step is needed.
- Replacing `course` with `program` would require expand, dual-read/dual-write support, backfill, deploy, and a later contract migration.
- Removing `session.token` or changing its type would require all active API versions to stop using it before contraction.
- Enum value removal requires confirming no deployed version writes the old value.

## Production migration procedure

This procedure is manual and must be performed by an authorized operator.

1. Confirm CI passed for the exact commit.
2. Read the migration audit and classify the migration as backward-compatible or expand-and-contract.
3. Confirm a verified backup or restore point exists; see `docs/operations/database-backup-recovery.md`.
4. Confirm no other operator or job is applying migrations.
5. Inject `DATABASE_URL_UNPOOLED` from the secret manager. Do not print it.
6. Run `pnpm db:migrate` exactly once.
7. Record the migration tag applied and the timestamp.
8. Verify the migration ledger:

```sql
select id, hash, created_at
from drizzle.__drizzle_migrations
order by created_at::bigint, id;
```

9. Verify `GET /health/db` returns `ok` and review structured logs for database errors.
10. Deploy application code only after verification succeeds.

Do not run `pnpm db:migrate` through Vercel functions, application startup, or an unverified webhook.

## Migration failure handling

If `pnpm db:migrate` fails:

1. Stop further migration and deployment attempts.
2. Capture the failing tag and sanitized logs. Do not include connection strings.
3. Do not edit applied migration files.
4. Do not blindly re-run the migration.
5. Check `drizzle.__drizzle_migrations` to determine whether the entry was recorded.
6. Use a restore copy or disposable database to reproduce the failure.
7. Determine whether partial SQL committed. Drizzle applies each migration inside a transaction, but the ledger write is part of that transaction for the PostgreSQL driver used here.
8. Add a new forward migration through `pnpm db:generate` after review.
9. Rehearse the new sequence in CI and on a disposable database.
10. Escalate to the database owner and incident commander if ledger state is unclear.

Migrations are not automatically rolled back. Recovery depends on the verified backup/branch strategy and on forward fixes. See `docs/operations/database-backup-recovery.md` for restore limitations and `docs/operations/migration-rollback-and-schema-drift.md` for rollback classification and drift diagnostics.

## Post-deployment verification

After deployment:

- `GET /health` returns liveness.
- `GET /health/db` returns database readiness.
- The migration ledger contains the expected tags/hashes for the deployed commit.
- `pnpm db:validate:migrations:static` passes on the deployed commit.
- One authenticated role-scoped read and one low-risk privileged mutation succeed.
- Structured logs show no schema-related errors.

If verification fails, stop rollout, preserve logs, and follow the failure procedure above. Do not modify production data or schema manually without an approved incident decision.

## Acceptance criteria

Migration compatibility is accepted only when:

1. CI includes `pnpm db:validate:migrations` and it passes.
2. Disposable database tests pass for fresh and upgrade paths.
3. No gate command reads or prints `DATABASE_URL`.
4. Production migrations remain manual and use the direct/unpooled endpoint.
5. Operators follow single-writer migration discipline.
6. Future non-backward-compatible changes follow expand-and-contract.
7. Post-deployment ledger and health checks are recorded.
