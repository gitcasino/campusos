# Request and database timeouts

## Status

`APPLICATION DEADLINES ENFORCED — PLATFORM LIMIT UNVERIFIED`

CampusOS now has bounded request handling, cancellation propagation to supported downstream work, and server-side timeout enforcement for atomic PostgreSQL batches. Vercel function duration, Neon account-level limits, and OpenRouter-side limits were not available in repository evidence and remain operator checks.

## Timeout policy

| Scope | Limit | Source of truth | Behavior |
| --- | --- | --- | --- |
| Normal API request | 30,000 ms | `REQUEST_DEADLINES.defaultMs` | 504 `REQUEST_TIMEOUT` if the deadline wins the race. |
| Health endpoints | 5,000 ms | `REQUEST_DEADLINES.healthMs` | Fast failure for `/health`, `/health/db`, `/health/db/details`. |
| Rate-limit cleanup cron | 60,000 ms | `REQUEST_DEADLINES.rateLimitCleanupMs` | Bounds the cleanup loop; checks the abort signal between batches. |
| AI assistant request | 120,000 ms | `REQUEST_DEADLINES.aiAssistantMs` | Allows bounded tool loops without making the whole app slow. |
| Each OpenRouter call | 20,000 ms | `AI_PROVIDER_TIMEOUT_MS` | 504 `AI_PROVIDER_TIMEOUT`; provider details stay server-side. |
| Atomic DB statement | 10,000 ms | `DATABASE_DEADLINES.statementMs` | PostgreSQL SQLSTATE `57014` maps to 504 `DATABASE_TIMEOUT`. |
| Atomic DB lock wait | 5,000 ms | `DATABASE_DEADLINES.lockMs` | PostgreSQL SQLSTATE `55P03` maps to 504 `DATABASE_TIMEOUT`. |

Do not lower these values without load and latency evidence. The AI request deadline is deliberately longer than the per-provider timeout because an assistant turn can make several bounded tool/provider calls.

## Request deadlines

`requestDeadline()` runs before all other API middleware in `apps/api/src/index.ts`. It assigns a request ID, creates an `AbortController`, stores `requestSignal` and `requestDeadlineMs` in Hono context, starts the deadline timer, and races the remaining handler chain against that deadline. Client disconnect is relayed to the same controller.

The deadline is a response bound, not proof that every nested operation stopped. Cancellation is observable only where code passes the signal onward:

- `createDbClient(url, signal)` passes the request signal into Neon HTTP `fetchOptions.signal`.
- `createAuth(..., signal)` passes the same signal to the Better Auth Drizzle adapter.
- `runAssistant` passes the signal into every OpenRouter fetch.
- Cron cleanup checks the signal between batches.

The global error handler classifies timeout errors and returns HTTP 504 with a sanitized `error.code` and `requestId`. A client disconnect may finish without a deliverable response; its server-side work is still signalled.

`requestTelemetry()` is installed immediately after `requestDeadline()` so every request emits one `request.completed` record with `durationMs`, `deadlineMs`, `deadlineUtilization`, `outcome`, `errorCode`, `aborted`, and per-isolate concurrency counters. Timeout details are also emitted by `request.timeout`. See [Monitoring and incident response](./monitoring-and-incident-response.md) for signals, alert thresholds, and operator procedure. Log drains and alert delivery are external prerequisites.

## Database enforcement

Atomic writes go through `runAtomicBatch()` in `apps/api/src/db/batch.ts`. Neon HTTP has no interactive transactions; `db.batch()` sends one SQL-over-HTTP request that PostgreSQL executes as one non-interactive transaction. `runAtomicBatch()` prepends two transaction-local controls:

```sql
select set_config('statement_timeout', $1 || 'ms', true) ...
select set_config('lock_timeout', $2 || 'ms', true) ...
```

`true` means `SET LOCAL`: the settings apply only to that batch transaction and disappear at commit or rollback. They cannot leak to later statements on a pooled connection. A timed-out statement aborts the whole batch transaction, and Drizzle's batch path rolls it back.

Neon SQL-over-HTTP ignores connection-string startup parameters, so adding `statement_timeout` or `lock_timeout` to `DATABASE_URL` would be misleading. Individual reads outside `runAtomicBatch()` do not receive server-side GUCs; they remain bounded by the request deadline and can observe the request abort signal through the Neon fetch call.

## Error contract

| Condition | HTTP status | Code |
| --- | --- | --- |
| Request deadline or client disconnect wins the middleware race | 504 | `REQUEST_TIMEOUT` |
| OpenRouter call exceeds 20 seconds or observes request cancellation | 504 | `AI_PROVIDER_TIMEOUT` |
| PostgreSQL query cancellation or lock timeout | 504 | `DATABASE_TIMEOUT` |
| Other provider or application failures | 502/503 as before | unchanged |

Detailed diagnostics remain in server logs. Provider messages, API keys, connection strings, and raw database errors are not returned to clients.

## Platform checks

- `apps/api/wrangler.toml` has no Worker CPU or duration limits; Wrangler is local development only.
- Production is Vercel zero-config Hono, and `vercel.json` contains no function duration setting in repository evidence.
- Confirm the deployed Vercel function limit is at least the 120-second AI request deadline, or explicitly accept that the platform limit will win.
- Confirm provider-side request limits at Neon and OpenRouter; repository code cannot override an external account limit.

## Verification

Targeted checks:

```sh
npx -y -p node@22.13.0 -p pnpm@9.0.0 pnpm --filter api exec vitest run \
  src/lib/timeouts.test.ts src/middleware/deadline.test.ts src/db/deadline.test.ts
npx -y -p node@22.13.0 -p pnpm@9.0.0 pnpm --filter api exec vitest run src/routes/ai.integration.test.ts
npx -y -p node@22.13.0 -p pnpm@9.0.0 pnpm --filter api test:integration
```

The PostgreSQL integration suite uses a disposable local database only. It verifies statement timeout, advisory lock timeout, batch rollback after cancellation, and absence of `SET LOCAL` leakage across pooled sessions. It never reads `DATABASE_URL` and never connects to production.

When changing timeout policy, update the constants, unit tests, AI integration expectations, PostgreSQL integration tests, and this document together. Do not describe a timeout as cancellation unless the underlying fetch/query actually observes cancellation or PostgreSQL enforces the server-side limit.
