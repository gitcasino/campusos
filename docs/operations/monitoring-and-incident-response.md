# Monitoring and incident response

CampusOS emits structured JSON logs from the API. This document describes the
signals that are available in code, how operators inspect them, which indicators
mean outage or degradation, and which alerts are worth configuring. It does
not describe a hosted monitoring stack: log drains, retention, dashboards, and
alert routing are external prerequisites.

## Available signals

### Request telemetry

Every request runs through `requestDeadline()` followed by
`requestTelemetry()` before authentication or database context is created. Each
request emits exactly one `request.completed` info record with:

| Field | Meaning |
| --- | --- |
| `requestId` | Server-generated UUID v4; also returned as `X-Request-Id`. |
| `method` | HTTP method. |
| `route` | Low-cardinality registered route template, or `unmatched`. Never a raw query string or dynamic ID. |
| `status` | Final HTTP status observed by telemetry, or `504` when the deadline/client-disconnect race wins. |
| `outcome` | `success`, `client_error`, `server_error`, `timeout`, `client_disconnect`, or `error`. |
| `durationMs` | Whole milliseconds from `requestStartedAtMs` to completion. |
| `deadlineMs` | Deadline assigned by `requestDeadlineMs(path)`. |
| `deadlineUtilization` | `durationMs / deadlineMs`, rounded to three decimals. |
| `errorCode` | Stable wire error code when one is available, such as `REQUEST_TIMEOUT`, `DATABASE_TIMEOUT`, `AI_PROVIDER_TIMEOUT`, or an `AppError` code. |
| `aborted` | Whether the request signal aborted before downstream work settled. |
| `activeRequests` | In-flight count at completion for this isolate, including this request. |
| `peakActiveRequests` | High-water mark for this isolate since process start. |

`activeRequests` and `peakActiveRequests` are per-isolate, not global. `peakActiveRequests`
is monotonic until the isolate is recycled. A deployed function may have many
isolates, so do not sum these values as a global concurrency guarantee.

### Enriched failure logs

| Event | Added context |
| --- | --- |
| `request.malformed_json` | `method`, `route`, `status: 400`, `errorCode: VALIDATION_FAILED`, `durationMs`, `deadlineMs`. |
| `request.timeout` | `method`, `route`, `status: 504`, `errorCode`, `errorKind`, `durationMs`, `deadlineMs`. |
| `app.error` | `method`, `route`, `status`, `errorCode`, `durationMs`, `deadlineMs`, sanitized error summary. |
| `app.unhandled_error` | `method`, `route`, `status: 500`, `durationMs`, `deadlineMs`, sanitized error summary and error code when present. |
| `health.db_failed` | `endpoint`, `probe`, `status: 503`, `durationMs`, `deadlineMs`, sanitized error summary. |
| `auth.config_invalid` | Request ID and sanitized error summary. |
| `rate_limit.cleanup_timeout` / `rate_limit.cleanup_failed` | Timeout kind/deadline or sanitized error summary. |

Hono's text logger is retained for human-readable request lines. All operator
alerts should use the structured events above.

### Health endpoints

| Endpoint | Contract | Cache header |
| --- | --- | --- |
| `GET /health` | Liveness: `{ "status": "ok" }` or `503`. | `Cache-Control: no-store` |
| `GET /health/db` | Readiness: `{ "status": "ok" }` or `{ "status": "degraded" }` with `503`. | `Cache-Control: no-store` |
| `GET /health/db/details` | Authorized diagnostics; `404` when disabled, `401` when token is invalid. | `Cache-Control: no-store` |

Response JSON contracts are unchanged. The details endpoint requires
`Authorization: Bearer <HEALTH_DIAGNOSTICS_TOKEN>`.

## Operator inspection

1. Use the returned `X-Request-Id` to correlate a client report with
   `request.completed` and any failure event from the same request. Inbound
   `X-Request-Id` headers are ignored.
2. Group `request.completed` by `route`, `status`, `outcome`, and `errorCode`
   before grouping by time. This avoids leaking user-specific path segments
   into dashboards.
3. Inspect `deadlineUtilization` near `1` to distinguish slow work from hard
   deadline wins. `outcome: timeout` with `errorCode: REQUEST_TIMEOUT` means
   the request deadline won; `DATABASE_TIMEOUT` and `AI_PROVIDER_TIMEOUT` name
   the bounded downstream boundary.
4. Inspect `aborted: true` with `outcome: client_disconnect` when clients stop
   waiting. Server-side work may still be unwinding even though the request is
   no longer deliverable.
5. Compare `activeRequests` and `peakActiveRequests` within an isolate against
   its recent baseline when `5xx` or timeout rates rise.
6. For database degradation, inspect `health.db_failed` grouped by `probe`,
   then check the provider's Neon dashboards. Use `/health/db/details` only
   from an authorized operator context; never paste the token into tickets.
7. Confirm the provider has delivered the log lines before declaring "no logs":
   the application has no in-repo log drain.

## Outage and degradation indicators

- **Liveness outage** — `/health` returns non-200, or no `request.completed`
  records are arriving at all for a deployed service.
- **Readiness outage** — `/health/db` returns `503` and `health.db_failed`
  records are emitted for `/health/db` or `/health/db/details`.
- **Request deadline degradation** — `outcome: timeout` or `errorCode:
  REQUEST_TIMEOUT` rises; `deadlineUtilization` clusters near or above `1`.
- **Database degradation** — `errorCode: DATABASE_TIMEOUT`, `health.db_failed`,
  or `503` responses rise together.
- **Provider degradation** — `errorCode: AI_PROVIDER_TIMEOUT` rises while
  ordinary request outcomes remain healthy.
- **Application errors** — `outcome: server_error`, `app.error`, or
  `app.unhandled_error` rise; `errorCode: AUTH_CONFIGURATION_INVALID` indicates
  configuration failure rather than transient traffic.
- **Isolate saturation** — sustained `activeRequests` far above the observed
  baseline, especially with rising `peakActiveRequests`, timeout rate, or
  `deadlineUtilization`.

## Alerts and thresholds

| Alert | Threshold | Justification |
| --- | --- | --- |
| Liveness failure | 2 consecutive failed checks in 2 minutes | `/health` performs no database work and has a 5-second deadline; repeated failure is not noise from a slow dependency. |
| Readiness degraded | More than 5% of `/health/db` checks fail over 5 minutes, minimum 20 checks | A single 5-second probe can fail during a deploy or brief Neon failover; a sustained rate indicates real readiness loss. |
| Request error rate | More than 1% `outcome: server_error` over 10 minutes, minimum 100 requests | Catches material application failure without paging on a handful of isolated requests. |
| Request timeout rate | More than 1% `outcome: timeout` over 10 minutes, minimum 100 requests | Deadlines are 30 seconds for ordinary requests; sustained timeouts mean work is no longer completing within the intended bound. |
| Deadline pressure | P95 `deadlineUtilization` above 0.8 for 10 minutes, minimum 100 requests | Warns before requests start returning 504; 0.8 leaves one fifth of the budget for tail latency. |
| Database failures | Any `health.db_failed` burst of at least 3 in 5 minutes, or more than 1% `DATABASE_TIMEOUT` over 10 minutes | Database failures are shared across users; a small burst is actionable while single transient errors are tolerated by the request contract. |
| AI provider timeouts | More than 2% `AI_PROVIDER_TIMEOUT` over 15 minutes, minimum 30 AI requests | The provider call is bounded at 20 seconds inside a 120-second request deadline; a low rate is expected with third-party latency. |
| Cleanup failure | Any `rate_limit.cleanup_failed`, or 2 `rate_limit.cleanup_timeout` events in one day | Cleanup is a daily bounded cron; each failure is meaningful and should not be normalized. |

Set initial thresholds from these values, then tune them after one week of
baseline data. Keep minimum-request counts so low-traffic periods do not page.
Alerts must be delivered through the external provider alerting system; there
is no in-repo notification channel.

## Incident investigation procedure

1. Record the time window, affected routes, observed status codes, and one
   client `X-Request-Id` if available. Do not paste headers, cookies, tokens,
   or request bodies into shared channels.
2. Check `/health`, `/health/db`, and, if authorized, `/health/db/details`.
   Classify the incident as liveness, readiness, timeout, provider, or
   application-error before changing configuration.
3. Query `request.completed` for the window and group by `outcome`, `status`,
   `errorCode`, and `route`. Check `deadlineUtilization` and `aborted` to see
   whether work was slow, deadline-bound, or abandoned by the client.
4. Query the enriched failure event named in the signal table. Use `requestId`
   to correlate one request across events; use `probe` to separate readiness
   from diagnostics database failures.
5. Check provider-side status and dashboards for Vercel function duration,
   Neon latency/availability, and OpenRouter latency. Repository code cannot
   report account-level provider limits.
6. Mitigate with the narrowest safe action: rollback a deploy, correct an
   invalid production URL configuration, disable the optional AI assistant, or
   wait out a provider incident. Never place secrets in `DATABASE_URL` or token
   values in tickets or log queries.
7. Verify recovery by replaying health checks and confirming that the relevant
   `outcome`/`errorCode` rate returns to baseline. Record the final
   `requestId` examples and threshold observations in the incident notes.

## Redaction guarantees

- The logger strips control characters before JSON serialization, so one event
  stays on one line.
- Sensitive key names are redacted recursively, including password, secret,
  token, authorization, cookie, API/access/private key, credential, session,
  database URL, connection string, signature, OTP, and bearer fields.
- Sensitive string patterns are replaced in ordinary field values: bearer/basic
  credentials, JWT-shaped values, PostgreSQL/MySQL/MongoDB/Redis/AMQP URLs,
  credential assignments such as `password=...` or `token: ...`, and URLs with
  embedded username/password pairs.
- Strings are truncated to 512 characters and nested objects/arrays are depth
  and count limited. Unserializable values are reduced to safe placeholders.
- `errorSummary` emits only a sanitized message and optional code; it never
  emits a stack trace.
- `request.completed` is built from a fixed field list. It never reads query
  strings, headers, cookies, tokens, bodies, user IDs, or database URLs, and
  its `route` is a registered template rather than a raw path.

Redaction is defensive, not a license to log secrets. Do not add raw request,
response, provider, or error objects to log fields.

## External prerequisites

The repository contains log producers only. Before treating these signals as
operationally available, configure:

- a Vercel log drain and retention policy with access control;
- dashboards or queries for `request.completed`, `health.db_failed`,
  `request.timeout`, `app.error`, and `app.unhandled_error`;
- provider alert delivery (email, Slack, PagerDuty, or equivalent);
- external health-check probes for `/health` and `/health/db`;
- Neon and OpenRouter provider alerts/dashboards;
- a process for rotating and storing `HEALTH_DIAGNOSTICS_TOKEN` and
  `CRON_SECRET` outside the repository.

Without those external systems, logs exist only in the provider's transient
runtime output and no in-repo alert will fire.

## Verification status (2026-11-30)

At `2026-11-30T08:05:53Z`, repository inspection found no Sentry, Datadog,
Logtail, Better Stack, PagerDuty, Slack, Prometheus, or Grafana dependency and
no corresponding provider credential variable. `wrangler.toml` enables local
Wrangler observability only; it is not a Vercel log drain or alert destination.
No Vercel CLI/token was available to inspect a hosted log drain or alert rule.

Local tests and disposable Chromium E2E output confirm that structured JSON
events and `requestId` correlation are emitted by the application. Hosted log
delivery, dashboard queries, alert rules, routing, and a controlled harmless
alert delivery are **BLOCKED**, not passed. No provider setting or integration
was created, changed, or tested against production.

To unblock, an authorized operator must provide the configured provider name,
read access to log-drain status and retention, alert rules with destinations,
and approval for a harmless controlled test event. Record the delivery
destination, timestamp, request/event ID, and sanitized payload; do not paste
tokens, headers, cookies, raw logs, or personal data into the evidence record.
