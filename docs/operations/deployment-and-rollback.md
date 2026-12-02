# Deployment and rollback runbook (OPS-01)

## Scope and status

This runbook covers the CampusOS release path: repository checks, manual Neon
migrations, the Vercel application deployment, health/smoke verification, and
controlled rollback. It is based only on repository evidence.

No deployment, production migration, provider dashboard change, or restore was
performed while writing this document. Vercel project settings, Neon branch
state, named owners, and provider support paths are external prerequisites and
are **NOT VERIFIED** here.

Do not substitute invented URLs, project names, branch names, account names,
credentials, or intervals for missing provider facts. Values shown as
`<...>` are placeholders that must be supplied through the deployment provider
or a secret manager at execution time.

## External prerequisites

| Prerequisite | Owner (must be named externally) | Evidence required before release |
|---|---|---|
| Vercel project and services configuration | Deployment owner | Dashboard shows `apps/web` and `apps/api` services and the deployed alias |
| Vercel deployment history / previous known-good deployment | Deployment owner | Deployment ID and timestamp recorded outside the repository |
| Required CI checks on the release commit | Repository owner | `checks` and `security` jobs are green in `.github/workflows/ci.yml` |
| Neon direct/unpooled and pooled endpoints | Neon administrator | Endpoints available through secret manager; no values in tickets or logs |
| Neon backup/PITR evidence | Neon administrator | See `docs/operations/database-backup-recovery.md`; status remains unverified until provider evidence is captured |
| Maintenance window and approval | Incident commander / release owner | Written approval, participants, and start/end times |
| Named recovery roles | Incident commander | Roles in `docs/operations/database-backup-recovery.md` mapped to people |
| Provider escalation path | Neon/Vercel administrator | Support plan and contact route confirmed |
| Browser verification target | Application owner | Loopback runtime only; never a deployed URL |
| Hosted smoke target and test accounts | Application owner | Approved deployed URL/alias and explicitly designated admin, faculty, and student test accounts |

## Safety invariants

1. CI and application startup never migrate production.
2. Only one operator or job applies a migration to a given database.
3. Applied migrations, snapshots, and trusted hashes are immutable.
4. A restore never overwrites production; see DB-03.
5. Browser E2E always targets a loopback Vite/Wrangler stack, never a deployed service.
6. Connection strings and secrets are injected from a secret manager and are never printed.
7. Rollback is deliberate and recorded; there is no automatic down-migration.
8. Stop and escalate when evidence is ambiguous rather than guessing.

## 1. Prechecks

On the exact commit proposed for release:

```bash
git status --short
git rev-parse HEAD
git diff --check
pnpm typecheck
pnpm lint
pnpm test
pnpm db:validate:migrations:static
pnpm build:api
pnpm build:web
pnpm build:parity
```

`pnpm test` uses isolated parity fixtures and does not require a local
`.wrangler` directory. `pnpm build:parity` must run after `pnpm build:api`
because it validates the real, git-ignored Worker artifact produced by that
build.

The CI `checks` job must pass typecheck, lint, tests, PostgreSQL integration
tests, disposable migration validation, both builds, parity validation, and
browser E2E. The CI `security` job must pass the production dependency audit
and Gitleaks scan. Do not proceed when any required check is failing, skipped,
or from a different commit.

Record the commit SHA, CI run URL, and operator. Do not use a dirty working tree
for a release.

## Hosted verification status (2026-11-30)

At `2026-11-30T08:05:53Z`, branch `main` at HEAD
`2bc76f5423d2391f5ad32eae6528b4ee60df9c65` had hosted `checks` and `security`
check runs completed with `success`. This is historical evidence for that commit;
later repository changes require fresh checks and deployment evidence. The
GitHub commit status context `Vercel`
was also `success` at `2026-11-30T07:41:08Z`, with deployment ID
`8TFQEjLNpjHdkYAta2cBfGvFnrXG`. No deployment was performed during this
verification.

Hosted smoke tests and deployed browser QA remain **BLOCKED**: no approved
production URL/alias, hosted test account, or designated test fixture was
available in this environment. The local `.env` is development-scoped and was
not used as a production target. Steps 7 and 8 must be executed by an
authorized operator against the approved deployed origin before hosted behavior
is considered verified.

## 2. Environment configuration

Set these in the deployment provider or secret manager, never in the
repository. No concrete values are asserted here.

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Pooled Neon URL used by the running API |
| `DATABASE_URL_UNPOOLED` | Direct Neon URL used by drizzle-kit migrations |
| `BETTER_AUTH_SECRET` | Session secret; production requires at least 32 characters |
| `BETTER_AUTH_URL` | Public application URL; production requires HTTPS |
| `CORS_ORIGIN` | Allowed frontend origin |
| `APP_ENV` | Runtime environment marker |
| `CRON_SECRET` | Bearer secret for the rate-limit cleanup cron |
| `HEALTH_DIAGNOSTICS_TOKEN` | Optional bearer token for `/health/db/details` |
| `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` | Optional AI assistant configuration |

Vercel supplies provider markers such as `VERCEL=1` and `VERCEL_ENV`. The
migration gate deliberately refuses `APP_ENV`, `NODE_ENV`, `VERCEL_ENV`, or
`CI_ENV` set to `production`, and refuses `VERCEL=1`, so migration validation is
never run inside a production runtime. Do not unset provider markers to make a
gate pass; run validation in a local/CI environment instead.

`CAMPUSOS_TEST_POSTGRES_URL` and `CAMPUSOS_E2E_ADMIN_URL` are for disposable
local databases only. The browser E2E `baseURL` is hard-coded to
`http://localhost:5173`; there is no deployed-URL override.
See `docs/operations/e2e-testing.md`.

## 3. Migration validation

Validate migration history without a database connection:

```bash
pnpm db:validate:migrations:static
```

Validate the full migration set on a disposable local PostgreSQL instance:

```bash
CAMPUSOS_TEST_POSTGRES_URL=<loopback-campusos-test-database-url> \
  pnpm db:validate:migrations
```

The gate verifies journal order and timestamps, snapshot chain continuity,
trusted SHA-256 hashes, current migrations `0000_opposite_nebula`,
`0001_cooing_shockwave`, `0002_breezy_the_enforcers`, and
`0003_illegal_morbius`, a clean apply from empty, and ledger consistency.
Failure output redacts connection strings. Never point this command at
`DATABASE_URL` or any production endpoint.

## 4. Expand/contract classification

Classify every release before migration:

- The current four migrations are additive or infrastructure additions and are
  intended to be backward-compatible. `0003` adds unique and exclusion
  constraints and can reject writes that earlier code accepted; treat it as a
  behavior change even though it does not drop columns.
- A destructive or narrowing change requires expand/contract: add new objects
  and dual-read/dual-write support first, deploy and verify, backfill if
  needed, then contract in a later reviewed migration.
- Never rewrite an applied migration to change its classification. Add a new
  forward migration through `pnpm db:generate`.
- See `docs/operations/database-migrations.md` and
  `docs/operations/migration-rollback-and-schema-drift.md`.

## 5. Manual migration

If and only if the release includes a new reviewed migration:

1. Confirm the maintenance window and that no other migration is running.
2. Confirm disposable validation passed for this exact commit.
3. Inject the direct/unpooled endpoint through the secret manager and apply once:

   ```bash
   pnpm db:migrate
   ```

   The workspace drizzle-kit config uses `DATABASE_URL_UNPOOLED` when set and
   otherwise falls back to `DATABASE_URL`; do not rely on the fallback for
   production.
4. Record the applied migration tag, timestamp, operator, and command output
   without connection strings.
5. Verify the migration ledger against `db/migrations/meta/_journal.json` and
   `db/migrations/meta/trusted-hashes.json` with a read-only query. Stop on
   missing, duplicate, or unexpected entries.
6. Never re-run a migration blindly after a failure. Capture logs, inspect the
   ledger, and follow DB-03 recovery guidance.

No repository script, CI job, or application startup path performs this step.

## 6. Application deployment

1. For a migration release, complete Step 5 and its verification first.
2. Deploy the exact verified commit through the approved Vercel process. This
   repository intentionally contains no deploy step, no deploy command that
   requires secrets, and no Vercel CLI prerequisite.
3. Record the provider deployment ID, target alias/project, timestamp, and
   operator outside the repository. Do not record secret values.
4. Keep the previous known-good deployment available until Step 8 passes.

The local `pnpm build:api` script is a Wrangler dry-run, not the Vercel build.
`pnpm build:parity` validates repository configuration, the Worker dry-run
artifact, and Vercel output only if real output is present. See
`docs/operations/deployment-build-parity.md`.

## 7. Health verification

Use the deployment-supplied base URL placeholder; do not hard-code it here.

```bash
curl -fsS "$DEPLOYMENT_BASE_URL/health"
curl -fsS "$DEPLOYMENT_BASE_URL/health/db"
```

If diagnostics are enabled and the token is available only as a secret:

```bash
curl -fsS -H "Authorization: Bearer $HEALTH_DIAGNOSTICS_TOKEN" \
  "$DEPLOYMENT_BASE_URL/health/db/details"
```

Do not print the token. A missing token disabling detailed diagnostics is
expected behavior, not a failure of liveness or readiness.

`vercel.json` routes both `/health` and `/health/(.*)` to the backend service;
the parity gate checks both exact rewrites. Liveness and readiness alone do not
prove functional correctness; continue to Step 8.

## 8. Smoke checks

Perform and record:

- Student, faculty, and admin login through the real UI.
- One role-restricted page returning only authorized data.
- One low-risk privileged mutation and its audit event.
- One authenticated `/api/v1/...` request to confirm backend routing.
- Rate-limited request behavior with the provider-forwarded client identity.
- One SPA deep link served by the frontend route.
- Security headers and HTTPS redirects for the deployed origin.
- Optional cron cleanup only if the provider schedule is externally confirmed.

The Playwright suite is a separate local verification path and must never be
run against `$DEPLOYMENT_BASE_URL`.

## 9. Rollback criteria

Stop and escalate if any of the following is observed:

- `/health` or `/health/db` fails repeatedly after deployment.
- Login, authorization, routing, or a low-risk mutation fails.
- Migration ledger or trusted hash comparison disagrees with the release commit.
- Data-integrity invariants or accepted write behavior regress.
- Security headers, HTTPS enforcement, or rate-limit identity validation regress.
- The required data-loss window or recovery point is unacceptable.
- Evidence is missing, ambiguous, or from a different commit.

Record timestamps, observed responses, and deployment IDs without secrets.

## 10. Application rollback

1. Freeze further releases and preserve logs and the failed deployment ID.
2. Use the deployment provider's approved process to route traffic back to the
   previous known-good deployment. No repository command performs this.
3. Keep the current database unless Step 11 shows incompatibility.
4. Re-run Step 7 and Step 8 against the restored application version.
5. Record the rollback time, operator, and verification result.
6. If application rollback does not clear the failure, escalate to Step 12 and
   treat database compatibility separately.

Do not run a down migration or edit migration history as an application
rollback mechanism.

## 11. Database compatibility

An application rollback is safe only when the older code can operate against
the current schema and constraints:

- Additive changes are usually compatible; narrowing changes and new
  constraints may not be.
- If the older code violates a newly added constraint, either deploy a forward
  fix or use an approved isolated restore path. Never restore over production.
- If a migration is incomplete or the ledger is inconsistent, stop. Capture the
  failing tag and evidence, then follow
  `docs/operations/database-backup-recovery.md` and
  `docs/operations/migration-rollback-and-schema-drift.md`.
- Any production restore, cutover, or data repair requires explicit approval,
  a verified restore point, and a signed drill record from DB-03.

## 12. Escalation

| Situation | Action |
|---|---|
| CI or parity check fails | Stop release; repository owner investigates the exact commit |
| Migration fails or ledger disagrees | Stop further migration/deploy attempts; Neon administrator and application owner inspect evidence |
| Health/smoke failure after deploy | Application owner rolls back per Step 10; incident commander records decision |
| Database restore or data loss considered | Incident commander follows DB-03; no restore over production |
| Provider configuration or support needed | Deployment/Neon administrator uses the external support path |
| Secret exposure suspected | Security/compliance owner rotates through the secret manager and reviews logs |

Every escalation record must include the release commit, deployment IDs,
timestamps, named operators, observed evidence, decision, and follow-up owner.
Never paste URLs, tokens, or credentials into the record.

## Related gates and runbooks

- `.github/workflows/ci.yml`: `checks` and `security` jobs.
- `docs/operations/database-migrations.md`: migration model and ledger checks.
- `docs/operations/database-backup-recovery.md`: DB-03 backup/recovery evidence.
- `docs/operations/migration-rollback-and-schema-drift.md`: rollback classification.
- `docs/operations/deployment-build-parity.md`: OPS-03 repository parity limits.
- `docs/operations/e2e-testing.md`: local-only browser E2E safety.
