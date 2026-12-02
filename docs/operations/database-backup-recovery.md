# Database Backup & Disaster Recovery Readiness

## Status at a glance

| Area | Status |
|---|---|
| Backup automation documented in repository | NOT VERIFIED |
| PITR enabled/documented | NOT VERIFIED |
| Retention requirement | NOT VERIFIED |
| Recovery ownership | NOT VERIFIED |
| Approved RTO/RPO | NOT VERIFIED |
| Restore procedure | Documented here; execution NOT VERIFIED |
| Restore drill performed | BLOCKED — no isolated target/approval; not performed |
| Backup independence from primary failure domain | NOT VERIFIED |
| Workstream status | RUNBOOK COMPLETE — PROVIDER VERIFICATION AND RESTORE BLOCKED |

This document records repository evidence and defines a safe recovery procedure. It does not claim that a backup exists or that a restore has succeeded. Provider-side facts must be verified in the Neon dashboard or provider API by an authorized operator before this runbook can be treated as operationally ready.

## Scope and safety invariants

This runbook applies to the production Neon PostgreSQL database used by CampusOS.

Non-negotiable safety rules:

1. Never restore over production.
2. Never drop or truncate production tables.
3. Never execute production migrations as part of a drill.
4. Never expose database URLs, passwords, tokens, or other secret values.
5. Never assume a backup exists without provider evidence.
6. Never claim a restore drill passed unless it was executed and verified.
7. Do not modify application functionality, schema, or migration history.
8. Use an isolated restore target for every drill.
9. Treat the production database as read-only during evidence collection and backup verification unless an approved incident commander authorizes a specific recovery action.
10. Do not commit, push, or deploy as part of DB-03.

Secrets must be supplied through the deployment provider or a secret manager. Commands below use environment variables such as `SOURCE_DIRECT_URL` and `RESTORE_DB_URL`. Do not echo them, paste them into tickets, place them in shell history, or commit them.

## Verified repository facts

These facts were verified by inspecting the repository. They describe repository
behavior only and do not assert any provider-side backup state.

- Production database provider is PostgreSQL on Neon (`README.md`, `spec.md`).
- Runtime API connects with the Neon serverless driver through `DATABASE_URL` (`apps/api/src/db/client.ts`, `apps/api/src/index.ts`, `spec.md`).
- `DATABASE_URL_UNPOOLED` is documented as the direct endpoint used by drizzle-kit when set; otherwise drizzle-kit falls back to `DATABASE_URL` (`README.md`, `db/drizzle.config.ts`, `spec.md`).
- Wrangler is local development only; production deploy target is Vercel (`apps/api/wrangler.toml`, `vercel.json`, `README.md`).
- Drizzle migrations are version-controlled: `0000_opposite_nebula`, `0001_cooing_shockwave`, `0002_breezy_the_enforcers`, `0003_illegal_morbius` (`db/migrations/meta/_journal.json`).
- Migration tooling is limited to `pnpm db:generate`, `pnpm db:migrate`, `pnpm db:studio`, and `pnpm db:seed`; there is no backup or restore script (`package.json`, `db/package.json`).
- CI provisions an ephemeral local PostgreSQL service for typecheck/lint/tests/integration tests and performs a secret scan; it does not back up or restore any production database (`.github/workflows/ci.yml`).
- README/spec document liveness (`/health`), database readiness (`/health/db`), and token-protected diagnostics (`/health/db/details`). Detailed diagnostics are disabled when the token is unset (`README.md`, `spec.md`, `apps/api/src/index.ts`).
- The schema declares 20 base tables in `public`: `user`, `session`, `account`, `verification`, `course`, `subject`, `student`, `faculty`, `subject_offering`, `faculty_subject`, `timetable_entry`, `exam_entry`, `result`, `circular`, `note`, `assignment`, `submission`, `fee_record`, `audit_event`, `rate_limit_counter` (`db/schema/index.ts`, `spec.md`).
- `pnpm db:seed` refuses all seeding when `APP_ENV`, `NODE_ENV`, or `VERCEL_ENV` is `production`; its reset mode truncates seeded academic tables and development audit events only (`db/scripts/seed.ts`, `README.md`).
- No repository documentation or automation was found for backup schedules, PITR, retention, restore, RTO, RPO, recovery ownership, migration-failure recovery, destructive-operation recovery, or backup independence.
- No secret values were read or recorded during this workstream.

## Provider-side checks requiring dashboard access

The following cannot be verified from the repository. An authorized Neon project administrator must capture dated evidence for each item.

| Check | Evidence required | Result |
|---|---|---|
| Automated backups enabled | Project/branch setting showing backup schedule; last successful backup timestamp | Pending |
| Backup frequency | Documented interval and next scheduled backup | Pending |
| Retention | Configured retention window and projected expiry of oldest restorable point | Pending |
| PITR availability | Plan entitlement, enabled setting, and visible selectable restore timestamp | Pending |
| Restore capability | Provider restore UI/API shows an isolated branch or project target | Pending |
| Production branch identity | Exact project and branch name recorded without credentials | Pending |
| Region/failure domain | Project region, backup storage location, and whether restore survives project/region/account failure | Pending |
| Access control | Named admins with least-privilege restore permission | Pending |
| Provider support path | Support plan and escalation route | Pending |
| Audit logging | Provider-side audit events for restore/config changes, if available | Pending |

Do not mark any item complete based on provider capability alone. Record the actual setting and timestamp for the production project. No provider dashboard or provider API was accessed during this repository work; provider verification is explicitly **NOT CLAIMED**.

## Operational verification attempt (2026-11-30)

At `2026-11-30T08:05:53Z`, on branch `main` at HEAD `2bc76f5423d2391f5ad32eae6528b4ee60df9c65`:

- The provider remains Neon according to repository documentation and environment-variable names. No connection string, credential, or database value was printed or used for production access.
- `gh` authentication was available, but GitHub access does not provide Neon backup/PITR settings.
- No `neonctl` binary, Neon config directory, `NEON_*` API token variable, isolated restore target, or written drill approval was available.
- Therefore backup automation, retention, PITR availability, recovery window, and restore capability remain **BLOCKED**, not verified and not failed.
- No restore drill was performed. No production database was read from, written to, migrated, dumped, restored over, or deleted. No ambiguous database URL was touched.

To unblock, an authorized Neon administrator must supply dated provider evidence for every row in the provider-side table above and approve a provably isolated restore target. After that, run Steps 1–8 of this runbook and record a signed PASS/FAIL/ABORTED drill result with duration and sanitized verification output.

## Operator evidence checklist (DB-03)

Every row stays `Pending` until an authorized Neon administrator records dated, attributable evidence. Repository inspection, provider documentation, an undated screenshot, or a capability description is not sufficient. The evidence owner collects; the incident commander or security/compliance owner approves. Store evidence in the approved record location with secrets removed.

| # | Check | Exact evidence to record | Verified only when | Evidence owner / approver |
|---|---|---|---|---|
| 1 | Production branch identity | Project identifier, production branch name, region, and capture timestamp; no credentials | Values match the application's configured Neon target and are signed | Neon administrator / incident commander |
| 2 | Backup automation | Provider setting showing automated backups enabled, last successful backup timestamp with timezone, and evidence reference | Setting is enabled and the timestamp is present and dated | Neon administrator / incident commander |
| 3 | Backup frequency | Displayed interval or schedule, next scheduled backup time, and capture timestamp | Schedule is explicit and consistent with the observed last successful backup; the target itself must be approved | Neon administrator / incident commander |
| 4 | Retention | Configured retention window, oldest restorable timestamp, and capture timestamp | Oldest restorable point is at least as old as the approved retention target; if no target is approved, remain `Pending` | Neon administrator / incident commander |
| 5 | PITR | Plan entitlement, enabled/disabled setting, and oldest and newest selectable restore timestamps | PITR is enabled and a timestamp immediately before a test incident is selectable; otherwise record `not enabled` and revise the RPO proposal | Neon administrator / incident commander |
| 6 | Recovery window | Incident timestamp, detection timestamp, oldest restorable timestamp, and the computed gap | Gap does not exceed the approved RPO/retention decision; otherwise stop and escalate | Incident commander / data steward |
| 7 | Isolated restore target | New branch/project identifier, confirmation it is not the production branch, and provider restore logs | Target identity is provably isolated before any connectivity check | Neon administrator / incident commander |
| 8 | Restore drill | Selected restore point, commands executed, schema check, migration ledger result, `/health` and `/health/db` results, integrity query results, and signed PASS/FAIL/ABORTED record | All Steps 4–7 succeeded and the record is signed by the responsible roles | Application owner + data steward / incident commander |
| 9 | Backup independence | Provider region/account/storage location and, if the backup shares the primary failure domain, evidence of a separate export and successful restore from it | Independence is documented or the residual risk is explicitly accepted | Neon administrator / security-compliance owner |
| 10 | Access control and escalation | Named least-privilege admins, provider audit events for restore/config changes if available, and provider support path | Named owners and escalation route are approved | Security/compliance owner / incident commander |

Required evidence before marking any item `Verified`:

1. Dated provider export, API response, or screenshot containing the project/branch identity and the exact setting or timestamp.
2. Operator name, capture time with timezone, and evidence reference.
3. Approver name and decision recorded in the drill record.
4. No secret values, connection strings, or row contents containing personal data in the evidence artifact.
5. Consistency with the signed drill record and the approved RTO/RPO/retention decision.

If any field is absent or inconsistent, keep the item `Pending`; do not infer a pass from a neighboring item or from the runbook text.

Limitations of this workstream:

- Repository checks can prove only code, configuration, and disposable-database behavior; they cannot prove Neon backup state, PITR, retention, or restore capability.
- Proposed RTO, RPO, retention, and PITR values above are unapproved proposals, not commitments.
- A logical dump may omit provider-side settings; provider-managed branch restore evidence is required for those settings.
- Count and invariant queries do not prove semantic correctness; a data steward must sign off.
- No drill has been executed here, so every restore-related row remains `Pending`.

## Backup and recovery configuration requirements

Before this workstream can be considered ready:

1. Automated backups must be enabled for the production Neon project/branch, with captured provider evidence.
2. Backup frequency and retention must be documented and approved.
3. If PITR is required, it must be confirmed enabled for the production branch; a selectable restore timestamp is the minimum evidence.
4. A restore target must be creatable in an isolated branch/project without touching production.
5. Backup storage must be assessed for independence from the primary database failure domain. If Neon-managed backups share the project/account failure domain, define a separate export/storage path in a different account or failure domain and prove it with a restore drill.
6. Recovery roles must be named and approved.
7. The restore drill in this runbook must be executed and its record retained.
8. RTO/RPO must be reviewed and explicitly approved.

Until those conditions are met, operational readiness remains unverified.

## Proposed RTO, RPO, and retention

These are proposals only and are not approved targets.

| Metric | Proposed target | Condition |
|---|---|---|
| RPO | 15 minutes | Only if PITR/WAL-level recovery with suitable granularity is confirmed enabled. Otherwise RPO is the timestamp of the last verified restorable backup. |
| RTO | 4 hours | From incident declaration to an isolated restored database that passes schema, integrity, and application smoke checks. Controlled production cutover time is separate and requires approval. |
| Backup retention | 35 days | Proposed to cover delayed detection of corruption or application-level mistakes. |
| PITR/restore-point retention | 7 days | Proposed only if the provider exposes and enables this window. |

Do not publish these values as committed guarantees until approved.

## Recovery responsibilities

The repository does not assign owners. The following roles are proposed and must be mapped to named people before acceptance.

| Role | Responsibility |
|---|---|
| Incident commander | Declares recovery, freezes writes if needed, approves cutover, records timestamps and decisions |
| Neon project administrator | Verifies backup evidence, performs isolated restore/branch creation, coordinates provider escalation |
| Platform/deployment owner | Maintains non-production connectivity settings and performs approved cutover; never changes production settings during a drill |
| Application owner | Runs `/health`, `/health/db`, login, role-scope, and mutation smoke checks against the isolated target |
| Data steward | Compares integrity/count baselines and signs off that restored data is acceptable |
| Security/compliance owner | Confirms secrets were not exposed and reviews provider/audit evidence |

## Restore drill procedure

### Prerequisites

- Written authorization and a scheduled drill window.
- Provider evidence that a restorable backup or restore point exists.
- A named incident commander, Neon administrator, application owner, and data steward.
- An isolated target project/branch/database that is not used by production.
- Read-only source access for baseline queries and backup export.
- Secret manager access for `SOURCE_DIRECT_URL` and `RESTORE_DB_URL`.
- `psql`, `pg_dump`, `pg_restore`, `curl`, and pnpm/node 22.13+ available where commands are run.
- A drill record file with timestamps, operators, decisions, and results.

### Step 1 — Verify backup configuration

In the Neon dashboard, record:

- Project and production branch identity.
- Last successful backup timestamp.
- Backup schedule and retention.
- Whether PITR is enabled and the oldest and newest selectable restore timestamps.
- Whether the selected restore point is later than the proposed RPO window.

If there is no dated provider evidence, stop. Do not proceed as if a backup exists.

### Step 2 — Verify retention and recovery window

Record the oldest and newest restorable timestamps. Confirm they cover:

- The proposed 35-day backup retention target, if approved.
- The proposed 7-day PITR window, if enabled.
- The time between the incident and detection.

If the incident is discovered after the oldest restorable point, stop and escalate; do not guess or partially restore.

### Step 3 — PITR, if supported and enabled

If and only if the provider console shows PITR enabled:

1. Select a timestamp immediately before the incident or known destructive operation.
2. Restore into a new isolated branch/project, not the production branch.
3. Record the selected timestamp and the new target identity.
4. Export or capture provider restore logs.

If PITR is not confirmed, stop this branch of the procedure and use the most recent verified backup snapshot. Do not describe the result as point-in-time recovery.

### Step 4 — Restore into an isolated database or branch

**Provider-managed branch restore (preferred when available):**

1. Use the provider dashboard/API to create a new branch or project from the verified restore point.
2. Confirm the target is not the production branch.
3. Set `RESTORE_DB_URL` from the secret manager for that isolated target.
4. Verify the connected database identity:

```bash
psql "$RESTORE_DB_URL" -Atqc "select current_database(), current_setting('server_version');"
```

Confirm the printed database identity matches the expected isolated target before continuing.

**Logical restore from a verified dump (alternative):**

Use direct/unpooled endpoints and secret-manager-injected variables. Do not place URLs in the command line as literals.

```bash
psql "$SOURCE_DIRECT_URL" -Atqc "select current_database(), current_setting('server_version');"
pg_dump --format=custom --file=/tmp/campusos-drill.dump --no-owner --no-privileges "$SOURCE_DIRECT_URL"
psql "$RESTORE_DB_URL" -Atqc "select current_database(), current_setting('server_version');"
pg_restore --no-owner --no-privileges --exit-on-error --dbname "$RESTORE_DB_URL" /tmp/campusos-drill.dump
```

Warnings:

- The target must be empty. Do not use `--clean`.
- Do not set `RESTORE_DB_URL` to the production direct endpoint.
- Do not run `pnpm db:migrate` against production or assume a logical dump includes all provider-side settings.
- Delete the temporary dump after the drill or store it according to the approved data-handling policy.

### Step 5 — Verify schema and migration state against the restored target

Run read-only checks only:

```bash
pnpm --filter @campusos/db exec drizzle-kit check
psql "$RESTORE_DB_URL" -Atqc "select count(*) from information_schema.tables where table_schema='public' and table_type='BASE TABLE';"
psql "$RESTORE_DB_URL" -Atqc "select table_schema, table_name from information_schema.tables where table_name ilike '%migration%' order by 1,2;"
```

Expected:

- `drizzle-kit check` reports no journal inconsistency.
- `public` base-table count is 20 for the current schema. Update the expected count when schema migrations legitimately add or remove tables.
- Any Drizzle migration ledger table found in the restored target contains the applied migration set consistent with `db/migrations/meta/_journal.json`: `0000_opposite_nebula`, `0001_cooing_shockwave`, `0002_breezy_the_enforcers`, `0003_illegal_morbius`.

If the ledger and code disagree, stop. Do not edit applied migrations. Investigate with the application owner and plan a forward fix after review.

### Step 6 — Verify application connectivity

Point a non-production deployment or local runtime at `RESTORE_DB_URL`. Never point production at the drill database until an approved cutover.

```bash
curl -fsS "$STAGING_BASE_URL/health"
curl -fsS "$STAGING_BASE_URL/health/db"
```

If detailed diagnostics are enabled and the token is available only through a secret variable:

```bash
curl -fsS -H "Authorization: Bearer $HEALTH_DIAGNOSTICS_TOKEN" "$STAGING_BASE_URL/health/db/details"
```

A missing token causing 404 is expected because detailed diagnostics are disabled when the token is unset. Do not print the token.

Also verify manually:

- One provisioned student login.
- One faculty login.
- One admin login.
- A role-restricted page returns only authorized data.
- One low-risk privileged mutation in the non-production environment.

### Step 7 — Run data-integrity checks

Capture the same read-only baseline queries from the source before the incident or from the verified restore point, then compare restored results. Counts alone do not prove semantic correctness; a data steward must sign off.

```sql
select
  (select count(*) from "user") as users,
  (select count(*) from "account") as accounts,
  (select count(*) from "session") as sessions,
  (select count(*) from "student") as students,
  (select count(*) from "faculty") as faculty,
  (select count(*) from "course") as courses,
  (select count(*) from "subject") as subjects,
  (select count(*) from "subject_offering") as subject_offerings,
  (select count(*) from "faculty_subject") as faculty_subjects,
  (select count(*) from "timetable_entry") as timetable_entries,
  (select count(*) from "exam_entry") as exam_entries,
  (select count(*) from "result") as results,
  (select count(*) from "circular") as circulars,
  (select count(*) from "note") as notes,
  (select count(*) from "assignment") as assignments,
  (select count(*) from "submission") as submissions,
  (select count(*) from "fee_record") as fee_records,
  (select count(*) from "audit_event") as audit_events,
  (select count(*) from "rate_limit_counter") as rate_limit_counters;

select 'session.user' as check_name, count(*) as violations
from session s left join "user" u on u.id = s.user_id
where u.id is null
union all
select 'account.user', count(*)
from account a left join "user" u on u.id = a.user_id
where u.id is null
union all
select 'submission.assignment', count(*)
from submission s left join assignment a on a.id = s.assignment_id
where a.id is null
union all
select 'submission.student', count(*)
from submission s left join student st on st.id = s.student_id
where st.id is null
union all
select 'result.student', count(*)
from result r left join student st on st.id = r.student_id
where st.id is null
union all
select 'fee_record.student', count(*)
from fee_record f left join student st on st.id = f.student_id
where st.id is null;

select count(*) as duplicate_submissions
from (
  select assignment_id, student_id
  from submission
  group by assignment_id, student_id
  having count(*) > 1
) d;

select count(*) as invalid_results
from result
where marks_obtained < 0 or marks_obtained > max_marks or max_marks <= 0;

select count(*) as invalid_fees
from fee_record
where amount_due < 0 or amount_paid < 0 or amount_paid > amount_due;

select count(*) as invalid_submissions
from submission
where status <> 'not_submitted' and content is null;

select status, count(*) as submissions_by_status
from submission
group by status
order by status;

select action, count(*) as audit_events_by_action
from audit_event
group by action
order by action;
```

Expected invariant checks:

- All `violations` counts are 0.
- `duplicate_submissions` is 0.
- `invalid_results`, `invalid_fees`, and `invalid_submissions` are 0.
- Core entity and audit counts match the approved baseline for the chosen restore point.
- Status/action distributions are plausible and explained by the data steward.

Do not log or export row contents containing personal data unless explicitly authorized. Prefer counts and sampled non-sensitive identifiers.

### Step 8 — Controlled recovery and production cutover considerations

A real recovery does not restore over the production database. It restores to an isolated target, verifies it, and only then considers a controlled cutover.

Before cutover:

1. Preserve the current production database state for forensics, if safely possible.
2. Freeze writes or enter an approved maintenance window if data divergence would be unsafe.
3. Confirm the isolated restored database passed Steps 5–7.
4. Obtain explicit incident-commander and data-steward approval.
5. Record the exact data-loss window implied by the restore point.
6. Update deployment configuration through the approved secret-management process to point the application at the isolated restored target.
7. Re-run `/health`, `/health/db`, login, authorization, and privileged-mutation smoke tests.
8. Monitor logs, database readiness, and user reports.
9. Retain the original database and restored target until the approved rollback window closes.

If the restored target cannot safely replace production, keep production unchanged and escalate.

### Step 9 — Recovery failure and escalation

Stop immediately if any of the following occurs:

- Backup evidence is missing or ambiguous.
- Restore target identity cannot be confirmed as isolated.
- Restore reports errors.
- Schema/migration verification fails.
- Integrity checks fail or conflict with the approved baseline.
- Application smoke tests fail.
- The data-loss window is unacceptable.

Escalation path:

1. Incident commander halts cutover and records the failure.
2. Neon administrator captures provider logs and contacts provider support if the restore failed.
3. Application owner determines whether the issue is schema, data, or deployment configuration.
4. Data steward evaluates whether an earlier restore point is acceptable.
5. Security/compliance owner reviews secret handling if credentials were involved.
6. Incident commander chooses: retry from an earlier point, reconstruct from trusted sources, or abort recovery.

Never improvise by dropping tables, truncating production, editing migration history, or running production migrations.

## Recovery scenarios

### Failed migration

1. Capture the failing migration tag, provider logs, and application logs.
2. Stop further deploy/migration attempts.
3. Do not edit an applied migration file.
4. Restore a copy into an isolated target from before the migration attempt.
5. Compare the Drizzle migration ledger with `db/migrations/meta/_journal.json`.
6. Determine whether any statement committed before failure.
7. After review, add a new forward migration through `pnpm db:generate`; do not rewrite history.
8. Rehearse the forward migration on the isolated target before any approved production action.

No repository procedure currently exists for this scenario; the steps above are proposed and require approval.

### Accidental destructive operation

1. Freeze the operator/app process that caused the damage if safe.
2. Record the approximate incident timestamp with timezone.
3. Verify a restore point immediately before that timestamp.
4. Restore into an isolated target.
5. Run schema and integrity checks.
6. Compare affected records against the verified baseline.
7. Proceed to controlled cutover only with incident-commander and data-steward approval.

No repository procedure currently exists for this scenario; the steps above are proposed and require approval.

## Restore drill record template

Record one entry per drill:

- Date/time and timezone:
- Incident commander:
- Neon administrator:
- Application owner:
- Data steward:
- Provider evidence reference:
- Backup type used: automated snapshot / PITR / verified dump
- Selected restore point:
- Source project/branch identity:
- Isolated target identity:
- Commands executed:
- Schema check result:
- Migration ledger result:
- Connectivity check result:
- Integrity check result:
- Data-loss window:
- Drill result: PASS / FAIL / ABORTED
- Evidence location:
- Follow-up actions:

A drill is a PASS only if every verification step succeeded and the record is signed by the responsible roles.

## Outstanding risks

| Risk | Impact | Mitigation |
|---|---|---|
| No evidence backups exist | Total data loss after deletion/corruption | Obtain provider evidence or configure backups |
| PITR not confirmed/enabled | RPO cannot meet 15 minutes | Enable/confirm PITR or revise RPO |
| Retention undefined | Undetected corruption may exceed recovery window | Define and approve retention |
| No named owners | Slow or uncoordinated recovery | Assign named roles and on-call path |
| No executed restore drill | Procedure may fail under pressure | Execute and record isolated restore drill |
| Backup may share primary failure domain | Project/account/region failure could remove backups | Verify independence or add separate export |
| No migration/destructive-operation recovery procedure | Ad hoc recovery increases risk | Approve the proposed procedures and rehearse them |
| Secrets could be exposed during recovery | Credential compromise | Use secret manager and environment variables only |

## Acceptance criteria

DB-03 is operationally accepted only when all of the following are true:

1. Provider evidence confirms production backup automation, frequency, and retention.
2. PITR is confirmed enabled or the RPO proposal is revised to match actual recovery capability.
3. Named recovery owners and escalation path are approved.
4. RTO/RPO and retention targets are explicitly approved.
5. Backup independence from the primary failure domain is documented or the residual risk is accepted.
6. An isolated restore drill has been executed and verified using this runbook.
7. Schema, migration ledger, application connectivity, and data-integrity checks passed in the drill record.
8. No production restore, migration, truncate, or drop occurred.
9. No secrets were exposed.
10. This document is reviewed and kept current after schema/deployment changes.

Rows in the provider-side evidence table and the operator evidence checklist may be marked `Verified` only after all five evidence fields above are present and approved. Until these criteria are met, the final status is **RUNBOOK COMPLETE — RESTORE NOT YET VERIFIED**.
