# Audit event integrity

SEC-01 defines the CampusOS audit-event contract for security-sensitive and academic operations. It intentionally supersedes the earlier "audit is best-effort and never rolls back business success" behavior in `spec.md` and `apps/api/src/db/batch.ts`.

## Guarantees

| Operation class | Persistence path | Failure behavior |
| --- | --- | --- |
| Academic records, grading, submissions, fees, circulars, timetable/exam changes, profile and student/faculty updates | Mandatory `audit_event` insert in the same `db.batch()` as the business mutation | Audit failure rolls back the business write; business failure or a rejected conditional write leaves no audit row |
| Provider-driven auth events (login, logout, password change, session revoke, auth denial) | `writeBestEffortAudit` after provider success/failure | Provider flow still completes; failure emits structured `audit.write_failed` log with action and request id only |
| Anonymous authentication denials | Structured warning log only | No `audit_event` row because there is no authenticated actor and no authoritative user row to reference |

A failed audit insert must never be silently dropped. Mandatory events throw through the same batch boundary as the business write. Best-effort auth events are explicitly logged and returned as `false`; they are not mixed into provider transactions because Better Auth owns those transactions and CampusOS cannot append to them atomically.

## Implementation

- `apps/api/src/lib/audit.ts` owns event preparation, sanitization, deterministic id generation, the throwing writer, and the best-effort writer.
- `prepareAuditEvent` validates action/resource labels, rejects control characters, drops sensitive metadata keys, redacts email-like values, caps strings/arrays/objects, and caps serialized metadata at 4096 characters.
- Metadata keys matching password, secret, token, cookie, authorization, bearer, credential, private, API key, email, phone, address, DOB, SSN, payload, body, or raw are discarded. `role` and `outcome` are added explicitly.
- Deterministic event ids are derived from request id, actor, action, resource type, resource id, outcome, and sanitized metadata. `auditInsertStatement` uses `on conflict ("id") do nothing`, so a retried request does not duplicate its audit event.
- Repository writes append `auditInsertStatement` to the existing `runAtomicBatch` call. Guards use the transaction-local `xmin` (`pg_current_xact_id()::xid`) so an audit row is only inserted when that transaction actually inserted or updated the target row. Deletes use a `not exists` guard.
- No outbox, queue, or worker was added. Every mandatory event has an existing transactional write boundary, so a direct guarded insert is sufficient and avoids an eventually-consistent second system.
- Auth events cannot share a CampusOS database transaction with Better Auth. They remain best-effort by explicit design and are monitored through structured logs.

## Coverage

Mandatory transactional events cover:

- `course.*`, `subject.*`, `offering.*`, `faculty_subject.*`.
- `student.updated`, `student.archived`, `faculty.updated`, `profile.updated`.
- `result.*`, `note.*`, `assignment.*`, `submission.*`, including grading and return.
- `timetable_entry.*`, `exam_entry.*`.
- `circular.*`, `fee.*`.

Best-effort security events cover login success/failure, logout, password change success/failure, admin session revocation, own session revocation, and role-based authorization denial. Passwords, session tokens, cookies, emails, raw payloads, and raw error objects are never passed into audit metadata.

## Verification

Run:

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm --filter @campusos/api test:integration
pnpm build:api
pnpm build:web
pnpm build:parity
```

Integration tests use a disposable local PostgreSQL cluster created by `apps/api/integration/postgres/setup.ts`. They verify:

- audit failure rolls back the business write,
- rejected business writes leave no audit,
- retries with the same request id do not duplicate events,
- sensitive metadata is redacted before persistence,
- conditional update guards match the actual transaction's write.

No production database, production migration, deployment, repository commit, or push is part of this work.
