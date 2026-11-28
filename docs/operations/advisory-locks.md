# Advisory lock key strategy (DB-07)

DB-07 replaces coarse advisory locks with deterministic, namespaced two-integer locks where the write affects one logical row or one business key. Lock acquisition remains in the same atomic batch as the write, after the `statement_timeout` and `lock_timeout` control statements and before any mutation.

## Lock shape

All locks use `pg_advisory_xact_lock(namespace, key32)`:

| Namespace | Value | Scope | Purpose |
| --- | --- | --- | --- |
| Global | `0x43616d70` (`Camp`) | Cross-row invariants | Serializes operations whose correctness depends on more than one row |
| Resource | `0x5265734f` (`ResO`) | Single row or business key | Serializes conflicting writes to the same logical resource |

Keys are produced by `advisoryKey(...parts)`. Parts are joined with a NUL separator and hashed with FNV-1a into a signed int4, so the same logical key always maps to the same `key32` without DB-side `hashtext`, collation, or locale behavior. Multi-key writes acquire sorted, deduplicated resource keys after the global lock. Sorting removes the opportunity for two batches to deadlock while acquiring the same lock set in different orders.

## Narrow scopes

| Operation | Resource key |
| --- | --- |
| Circular update, delete, archive | `circular:${id}` |
| Fee create | `fee:${studentId}:${feeType}:${academicTerm}` |
| Fee update, delete | `fee-id:${id}` |
| Note create, update | `note:${courseId}:${subjectId}:${semester}`, `note-id:${id}` |
| Note delete, archive | `note-id:${id}` |
| Assignment create, update | `assignment:${courseId}:${subjectId}:${semester}`, `assignment-id:${id}` |
| Assignment delete, archive | `assignment-id:${id}` |
| Submission upsert, update | `assignment-id:${assignmentId}`, `submission:${assignmentId}:${studentId}`; fallback `submission-id:${id}` when a row is unknown |
| Result create | `result:${studentId}:${subjectId}:${assessmentType}` |
| Result update, delete, archive | `result-id:${id}` |

The OFFERING global lock is still acquired before result, note, assignment, and submission resource locks. It preserves the offering-deletion dependency check and keeps the previously established ordering between the offering scan and the dependent write.

## Kept global scopes

| Scope | Reason |
| --- | --- |
| `OFFERING` | Offering delete scans notes, assignments, submissions, timetable entries, exam entries, and results before mutating; dependent writes must still observe a consistent offering state |
| `FACULTY_SUBJECT` | Cross-row faculty/subject reassignment dependency remains global |
| `TIMETABLE` | Conflict detection spans multiple timetable rows for the same offering and week |
| `EXAM_LIFECYCLE` | Published-exam conflicts span exam entries and contributing faculty subjects |

Legacy key constants remain exported for callers that still reference them, but note, assignment, circular, and result writes no longer use those constants as lock keys.

## Correctness and collisions

Advisory locks are a serialization optimization, not the uniqueness or authorization mechanism. The database unique constraints, conditional DML guards, SEC-01 audit guards, and SEC-03 visibility predicates are unchanged and remain authoritative. A hash collision can only cause unrelated writes to serialize; it cannot allow both conflicting writes to commit or create an audit row for a rejected write.

No lock is acquired after a write. Every batch places its timeout controls first, then the global lock when one is required, then sorted resource locks, then the business write, read-back, and guarded mandatory audit insert.

## Rollout and observability

This is a code-only change: no migration, schema change, or backfill is required. Roll out the API first and watch for `55P03` (`lock_timeout`) and `57014` (`statement_timeout`) errors, `pg_locks` advisory waits by class id, request ids on failed writes, and the existing duplicate-conflict error codes (`DUPLICATE_FEE`, `DUPLICATE_RESULT`). Because collision behavior is conservative, a noisy key can be given a more specific prefix without changing data. Rollback is a code revert of the lock helpers and repository call sites; no database state needs to be unwound.

Verification uses `apps/api/integration/postgres/advisory-lock-keys.integration.ts`, which asserts same-key blocking, different-key independence, sorted multi-key acquisition, fee/result DB-04 behavior, and SEC-01 audit rollback for result and circular writes.
