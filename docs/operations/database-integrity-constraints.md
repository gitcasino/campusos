# Database Integrity Constraints

## VERIFIED

- Schema audit covered all 20 current tables and migrations `0000`-`0003`; no historical migration was rewritten.
- Business-rule evidence came from `spec.md`, route validation, services, repositories, and PostgreSQL integration tests.
- Unique business keys verified from application code:
  - `result`: `(student_id, subject_id, assessment_type)`.
  - `fee_record`: `(student_id, fee_type, academic_term)`.
- Conflict invariants verified from `apps/api/src/repositories/schedule.ts` and `apps/api/src/services/schedule.ts`:
  - Timetable entries cannot overlap by faculty, room, or cohort section for the same weekday and academic term.
  - Published exam entries cannot overlap for the same course, semester, date, and academic term.
- Neon supports `btree_gist` on PostgreSQL 16 per `https://neon.com/docs/extensions/pg-extensions`.
- Representative seeded data on disposable PostgreSQL 16 had zero violations for all six candidate checks.
- Migration `0003_illegal_morbius.sql` applies cleanly to an empty disposable database and passes the migration gate.

## CANDIDATES

- Implemented:
  - Unique result business key.
  - Unique fee business key.
  - Faculty, room, cohort-null, cohort-named, and published-exam exclusion constraints.
- Explicitly deferred:
  - `payment_reference` uniqueness: no application or specification rule requires global uniqueness; manual reference data can repeat.
  - Submission cohort, due-date, and max-mark rules: these depend on related assignment state and remain service-level checks; no safe single-table database constraint reproduces them.
  - Circular, note, and assignment publication uniqueness: no demonstrated business rule requires one published record per scope.
  - Faculty/subject uniqueness: already enforced by the existing `faculty_subject_unique_idx` index.
- No constraint was added solely to increase the number of constraints.

## IMPLEMENTED

- Forward-only migration: `db/migrations/0003_illegal_morbius.sql`.
- Extension: `CREATE EXTENSION IF NOT EXISTS btree_gist`.
- Unique constraints:
  - `result_student_subject_assessment_unique` on `(student_id, subject_id, assessment_type)`.
  - `fee_student_type_term_unique` on `(student_id, fee_type, academic_term)`.
- Exclusion constraints:
  - `timetable_faculty_no_overlap` on faculty, weekday, academic term, and half-open time range.
  - `timetable_room_no_overlap` on room, weekday, academic term, and half-open time range.
  - `timetable_cohort_null_no_overlap` on course, semester, weekday, academic term, and half-open time range where `section IS NULL`.
  - `timetable_cohort_section_no_overlap` on course, semester, weekday, academic term, section, and half-open time range where `section IS NOT NULL`.
  - `exam_published_no_overlap` on course, semester, exam date, academic term, and half-open timestamp range where `publication_state = 'published'`.
- Time ranges use the half-open `[)` bounds already implemented by the repository conflict queries, so an entry ending at 10:00 does not conflict with one starting at 10:00.
- Null timetable sections conflict only with null sections; named sections conflict only with the same section name.
- Migration preflight checks abort on duplicates or overlaps before constraints are created. The migration does not delete, rewrite, or deduplicate data.
- Drizzle schema definitions were added for the two unique constraints. Drizzle does not model PostgreSQL exclusion constraints, so those remain SQL-only in the forward migration.
- Unique and exclusion constraint creation takes table locks. Apply this migration during a maintenance window on populated production tables.

## EXISTING DATA

- Production data was not inspected and must not be inspected from this workstream.
- A disposable PostgreSQL 16 database was migrated, populated with generated identities, and seeded with `pnpm db:seed`.
- Detection query results on that representative dataset:
  - duplicate results: `0`.
  - duplicate fees: `0`.
  - duplicate payment references: `0`.
  - faculty timetable overlaps: `0`.
  - room timetable overlaps: `0`.
  - cohort timetable overlaps: `0`.
  - published exam overlaps: `0`.
- Production compatibility is enforced by migration-time preflight checks that fail closed with a count when a violation exists.

## CONCURRENCY

- Integration tests use separate PostgreSQL sessions to bypass service-level guards and write directly through Drizzle.
- Duplicate result inserts from two sessions produce one success and one `23505` unique violation.
- Overlapping faculty timetable inserts from two sessions produce one success and one failed transaction with either `23P01` exclusion violation or `40P01` deadlock detection.
- Published exam overlap is tested both by direct insert and by updating a draft to `published`; both are rejected with `23P01`.
- The application's existing advisory locks and atomic repository rechecks remain in place.

## TEST RESULTS

- Targeted `database-integrity.integration.ts`: `9 passed`.
- Full PostgreSQL integration suite: `10 files passed`, `44 tests passed`.
- Unit tests: web `12 passed`, API `1371 passed`, E2E `8 passed`.
- Migration gate: `migration journal OK: 4 entries`.
- Disposable migration validation: `4 migrations, 4 ledger rows, 20 tables`.
- `pnpm typecheck`, `pnpm lint`, `pnpm build:api`, `pnpm build:web`, and `pnpm build:parity` passed.
- Browser E2E suite: `4 passed`.
- Build parity reports `Vercel build output not present; Vercel build unverified`.

## NOT VERIFIED

- Actual production data compatibility: production was never queried; preflight is the fail-closed safeguard.
- GitHub Actions workflow execution on GitHub.
- Vercel deployment parity: the local parity gate validates repository and Worker build configuration, not a Vercel deployment.
- Provider-specific migration execution outside the verified Neon `btree_gist` documentation.
- Submission cohort, due-date, and max-mark race gaps remain service-level and were not converted to database constraints.

## FAILED

- Initial Phase 2 migration/seed/detection command timed out after migration; the work was restarted on a fresh disposable cluster and completed.
- Initial integration assertions did not unwrap Drizzle's `cause` chain; the test helper was corrected and the suite now passes.
- No unresolved DB-04 test failures remain.

## GIT STATUS

- No commit, push, or deployment was performed.
- DB-04 changes are in repository history; current audit changes are reported in the final response.
- Final `git status` and `git diff --check` results are reported in the final response.

## FINAL STATUS

- `DATABASE INTEGRITY CONSTRAINTS IMPLEMENTED AND VERIFIED`.
