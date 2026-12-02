# CampusOS — Software Requirements Specification

**Document status:** Current implementation contract
**Product:** CampusOS
**Repository:** `gitcasino/campusos`
**Last synchronized:** 2026-11-30
**License:** Proprietary / All Rights Reserved

## 1. Purpose

CampusOS is a deployable college management system for three authenticated
roles: administrators, faculty, and students. The product includes role-aware
dashboards, profile management, academic records, scheduling,
learning materials, submissions and grading, fees, circulars, reports, an audit
trail, global search, and an optional database-grounded AI assistant.

The system uses real persistent PostgreSQL data, enforces authorization on the
server, exposes a versioned REST API, and scopes every read and write to the
signed-in user's role and records. Admin and faculty surfaces are first-class
parts of the current product; they are not future work.

This document describes the system as implemented. Code is authoritative when
an implementation detail is more specific than this document.

## 2. Scope

### 2.1 In scope

- Email/password authentication and database-backed sessions
- Admin, faculty, and student roles
- Role-specific dashboards and navigation
- Manually provisioned accounts with role/profile pairing; no public self-registration
- Student and faculty record management
- Programs, subjects, subject offerings, and faculty-subject assignments
- Class timetable and examination scheduling
- Results, notes, assignments, submissions, grading, circulars, and fees
- Institutional reports and the audit trail
- Role-scoped global search
- Profile editing, password changes, and session revocation
- Optional read-only AI assistant grounded in authorized CampusOS data
- Responsive web UI for desktop, tablet, and mobile

### 2.2 Out of scope

- Online payment processing or a payment gateway
- Biometric or automated attendance
- Email, SMS, or push notification delivery
- Parent or alumni portals
- Native mobile applications
- Online examinations or proctoring
- Binary file upload or object storage
- Public forgot-password flow or OAuth login
- Multi-college tenancy
- Real-time WebSockets
- Custom RBAC beyond the three built-in roles
- Mandatory paid AI inference

## 3. Users and authorization

### 3.1 Roles

| Role | Primary capabilities |
|---|---|
| `admin` | Manage institutional data, fees, reports, session revocation, and audit history |
| `faculty` | View directories; manage notes, assignments, results, and grading for assigned subjects |
| `student` | View own academic records, submit assignments, view own fees/results, manage own profile/sessions |

Roles are stored on the `user` row. Public signup is disabled at the Better
Auth provider level; role is never accepted from a public request. The developer
provisions identity, Better Auth credential, and matching student/faculty
profile rows manually in PostgreSQL with consistent foreign keys and roles.

### 3.2 Enforcement

- Every domain route requires authentication.
- Privileged operations add server-side role checks.
- Faculty operations are scoped through faculty-subject assignments.
- Student reads are scoped to the student's own records and published content
  for their program and semester.
- Disabled accounts cannot log in and are rejected on authenticated requests.
- Frontend route guards and filtered navigation are usability aids only. The
  API remains authoritative.

## 4. Application surface

### 4.1 Routes

Public routes:

| Route | Purpose |
|---|---|
| `/login` | Sign in |

Authenticated routes:

| Route | Page | Access |
|---|---|---|
| `/` | Role-aware dashboard | all roles |
| `/assistant` | Campus Assistant | all roles |
| `/reports` | Institutional reports | admin |
| `/students` | Student directory and management | admin, faculty |
| `/faculty` | Faculty directory and management | admin, faculty |
| `/programs` | Program catalog | admin |
| `/subjects` | Subject catalog | admin |
| `/offerings` | Subject offerings | admin |
| `/assignments-faculty` | Faculty-subject assignments | admin |
| `/timetable` | Class timetable | all roles, role-aware controls |
| `/exams` | Exam schedule | all roles, role-aware controls |
| `/results` | Results | all roles, role-aware controls |
| `/notes` | Study notes | all roles, role-aware controls |
| `/assignments` | Assignments | all roles, role-aware controls |
| `/submissions` | Submissions and grading | all roles, role-aware controls |
| `/circulars` | Notices | all roles, role-aware controls |
| `/fees` | Fee ledger | admin, student |
| `/audit` | Audit trail | admin |
| `/settings` | Profile and security | all roles |

Unknown paths redirect to `/`. Wrong-role URLs redirect to the dashboard.

### 4.2 Navigation

The sidebar filters entries by role and is organized into Main Menu, People,
Academics, Learning, and Operations, followed by a profile strip linking to
Settings and a logout action. The utility bar provides breadcrumbs, role-scoped
global search, and a circulars shortcut.

## 5. Functional requirements

### 5.1 Authentication

- Email/password login with Better Auth and PostgreSQL-backed sessions.
- Sessions last 7 days unless revoked or expired.
- Logout clears the session cookie.
- Public signup is disabled at Better Auth; only manually provisioned accounts
  can sign in.
- Identity, credential, and matching student/faculty profile rows are created
  manually in PostgreSQL with consistent roles and foreign keys.
- Users can change their own password and list/revoke their own sessions.
- Administrators can list and revoke sessions; there is no application-level
  account creation, role assignment, password reset, disable/enable, or deletion.
- Disabled accounts are rejected at login and on authenticated requests.
- There is no public password-reset flow.

### 5.2 Dashboards

`GET /api/v1/ops/dashboard` returns a role-specific payload.

- **Admin:** active students, active faculty, program count, active subjects,
  outstanding/overdue fee counts, outstanding fee amount, upcoming published
  exams, open assignments, total users, recent circulars, and recent audit
  events.
- **Faculty:** assigned subjects, today's classes, pending grading, draft
  results, upcoming assignments, and recent circulars.
- **Student:** own fee ledger totals and recent published results.

Dashboard values are computed from PostgreSQL. No production metrics are
hard-coded.

### 5.3 People and accounts

- Students contain registration number, name, date of birth, email, phone,
  program, semester, admission year, enrollment status, and linked account.
- Faculty contain staff ID, name, email, phone, department, employment status,
  and linked account.
- Student enrollment states: `active`, `suspended`, `graduated`, `withdrawn`,
  `archived`.
- Faculty employment states: `active`, `on_leave`, `terminated`, `retired`.
- Students are archived instead of hard-deleted.
- Student and faculty records are listable and searchable, with pagination and
  filters, and can be edited by administrators.
- Student and faculty profiles are provisioned manually in PostgreSQL together
  with their linked user and credential rows.

### 5.4 Programs, subjects, and offerings

- Programs have a unique code, name, description, duration in semesters, and
  active/archived state.
- Subjects have a unique code, name, description, and active/archived state.
- Subject offerings connect a program, subject, and semester, with
  required/elective status and optional credits.
- Faculty-subject assignments determine which subjects a faculty member may
  teach and manage.
- Catalog records are archived rather than deleted when referenced.

### 5.5 Timetable

Timetable entries contain program, semester, subject, faculty, weekday,
start/end time, room, academic term, and optional section.

Validation includes:

- End time must be later than start time.
- The subject must belong to the program/semester offering.
- The faculty member must be assigned to the subject.
- Overlapping cohort, faculty, or room bookings are rejected with
  `TIMETABLE_CONFLICT`.

Students see the published schedule for their program and semester. Faculty see
the schedule relevant to their assigned subjects. Administrators manage entries.

### 5.6 Examinations

Exam entries contain program, semester, subject, date, start/end time, venue,
academic term, and publication state (`draft`, `published`, `archived`).

- Conflicting exams for a cohort are rejected with `EXAM_CONFLICT`.
- Students see only published exams for their program and semester.
- Only administrators create, edit, publish, archive, or delete exam entries.

### 5.7 Results

Results contain student, subject, academic term, assessment type, marks
obtained, maximum marks, grade, publication state, and publication timestamp.

- Marks must be non-negative and cannot exceed maximum marks.
- Grades are computed centrally when not supplied.
- Draft and archived results are hidden from students.
- Students see only their own published results.
- Faculty and administrators can create and update results for authorized
  subjects; only administrators can delete results.
- Result mutations are audited.

### 5.8 Notes

Notes contain title, content, subject, author, program/semester scope, and
publication state.

- Notes are text content; they are not a file-storage system.
- Faculty and administrators manage notes for authorized subjects.
- Students see published notes for their program and semester.
- Publishing states: `draft`, `published`, `archived`.

### 5.9 Assignments and submissions

Assignments contain title, description, subject, author, program/semester
scope, issue date, due date, maximum marks, and publication state.

- Due dates cannot precede issue dates.
- Only published assignments are visible to students.
- Students see assignments for their own program and semester.
- Faculty see assignments for assigned subjects.
- Students can create or update their own textual submission until the
  server-enforced cutoff; late submissions are marked `late`.
- Submission statuses: `not_submitted`, `submitted`, `late`, `graded`,
  `returned`.
- Faculty and administrators can review and grade submissions for authorized
  assignments.
- Students see only their own submissions, marks, and feedback.

### 5.10 Circulars

Circulars contain title, body, author, publication state, publish time, and an
optional expiry.

- States: `draft`, `published`, `archived`.
- Only administrators author, publish, archive, or delete circulars.
- All authenticated roles can read currently valid published circulars.
- Expired circulars stop appearing automatically.

### 5.11 Fees

The fee module is a ledger, not a payment gateway. Fee records contain student,
fee type, academic term, amount due, amount paid, due date, status, and optional
payment reference.

- Statuses: `unpaid`, `partially_paid`, `paid`, `overdue`.
- Paid amount cannot exceed amount due.
- Overdue is derived from the due date and outstanding balance.
- Students see only their own fee records.
- Faculty cannot access fee records.
- Administrators create, edit, record payments, and delete fee records.
- Fee mutations are audited.

### 5.12 Reports and audit

- `GET /api/v1/ops/dashboard/reports` is admin-only and returns active students
  per program, fee totals by status, and published-result counts by subject.
- `GET /api/v1/ops/audit` is admin-only and returns the chronological audit
  trail.
- Audit events include actor, action, resource type/id, request ID, safe
  metadata, and timestamp.
- Audit writes are append-only. Failure to write an audit event is logged and
  does not roll back a successful business action.
- Passwords, session secrets, API keys, and sensitive record contents are never
  written to audit metadata.

### 5.13 Search

`GET /api/v1/ops/search` powers the global search box with debounced,
role-scoped results. Searchable result types include students, faculty,
programs, subjects, assignments, notes, and circulars. Students only receive
results for content they are authorized to see.

### 5.14 Profile and settings

Users can view and update their first name, last name, phone, date of birth, and
bio. Account email and role are not self-editable. Settings also support
password changes and active-session revocation. The Language and Timezone
selects are presentational only; their values are not persisted.

### 5.15 Campus Assistant

The assistant is optional and read-only. It uses a fixed tool registry; the
model never receives SQL execution capability. It can answer only from data the
signed-in user is authorized to access.

Current tools:

| Tool | Scope |
|---|---|
| `search_students` | admin, faculty |
| `get_student_fee_status` | admin |
| `get_my_fee_status` | student |
| `get_my_timetable` | student |
| `get_my_exam_schedule` | student |
| `get_my_results` | student |
| `get_my_feeds` | all roles |
| `get_my_assignments` | all roles |
| `list_unpaid_fees` | admin |
| `search_courses` | all roles |
| `search_assignments` | all roles |
| `get_my_submission_status` | student |

Tool execution is bounded to a small number of model/tool rounds. Tool results
are minimized; for example, fee answers do not expose phone numbers or dates of
birth. AI failure never disables core CampusOS functionality.

## 6. API

### 6.1 Base path

The REST API is versioned under `/api/v1`.

| Group | Responsibilities |
|---|---|
| `/api/v1/auth` | login, logout, current user, password change, own sessions, admin session management |
| `/api/v1/internal` | authenticated cron cleanup for expired rate-limit counters |
| `/api/v1/people` | own profile, students, students/me, faculty |
| `/api/v1/academic` | courses, subjects, subject offerings, faculty subjects |
| `/api/v1/schedule` | timetable and exams |
| `/api/v1/learning` | results, notes, assignments, submissions, grading |
| `/api/v1/ops` | circulars, fees, audit, dashboards, reports, search |
| `/api/v1/ai` | assistant |
| `/health` | liveness |
| `/health/db` | database readiness |
| `/health/db/details` | token-protected database diagnostics |

### 6.2 Conventions

- JSON request and response bodies.
- Zod validation for bodies, path parameters, query parameters, and AI tool
  arguments where applicable.
- Consistent error envelope:
  `{"error":{"code","message","requestId","details?"}}`.
- Stable codes include `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`,
  `VALIDATION_FAILED`, `TIMETABLE_CONFLICT`, `EXAM_CONFLICT`, `INVALID_MARKS`,
  `PAID_EXCEEDS_DUE`, `DUE_BEFORE_ISSUE`, and `INTERNAL_SERVER_ERROR`.
- Lists support pagination with `page` and `pageSize` (default 20, maximum
  100), optional `q`, and resource-specific filters.
- Every request receives a request ID. Server logs are structured JSON.
- CORS is restricted to the configured frontend origin and allows credentials.
- State-changing requests require a same-deployment `Origin` or no browser
  origin, and reject cross-site `Sec-Fetch-Site`.

## 7. Data model and database

Production database: PostgreSQL on Neon. Access uses Drizzle ORM and the Neon
serverless driver.

### 7.1 Tables

```text
user, session, account, verification      -- Better Auth
course, subject
student, faculty
subject_offering, faculty_subject
timetable_entry, exam_entry
result, circular, note, assignment, submission
fee_record, audit_event, rate_limit_counter
```

Conventions:

- UUID primary keys.
- Singular snake_case table names.
- `created_at` and `updated_at` timestamps on domain tables.
- Unique constraints for user email, student registration number, faculty staff
  ID, program code, and subject code.
- Unique composite constraints for program/subject/semester offerings and
  faculty/subject assignments.
- Foreign keys use deliberate cascade or restrict behavior.
- Publication, enrollment, employment, submission, fee, and assessment states
  use PostgreSQL enums.
- Money and marks use decimal text with service-level numeric validation.
- Derived values such as grades and overdue fee status are not redundantly
  stored beyond required state fields.

### 7.2 Migrations

Migrations are version-controlled:

```text
0000_opposite_nebula.sql
0001_cooing_shockwave.sql
0002_breezy_the_enforcers.sql
0003_illegal_morbius.sql
```

`0001` adds profile/account fields (`bio`, `phone`, `disabled_at`). `0002` adds
the shared rate-limit counter infrastructure. `0003` adds the `btree_gist`
extension, uniqueness for result and fee business keys, and database-enforced
non-overlap constraints for faculty, room, cohort timetables, and published
exams. Applied migrations are never edited; schema changes generate new
migrations through `pnpm db:generate`.

### 7.3 Development seed

`pnpm db:seed` creates a deterministic, internally consistent academic
development dataset: programs and subjects, offerings, faculty assignments,
timetable entries, exams, results, notes, assignments, submissions, fees,
circulars, and development audit events. User, credential, and student/faculty
profile rows must be provisioned manually before seeding; academic rows
reference their deterministic IDs.

- The seed never creates accounts, credentials, sessions, or profiles.
- Re-running the seed is safe and idempotent.
- `SEED_RESET=1 pnpm db:seed` truncates seeded academic tables and development
  audit events only; identity, credential, and profile tables are never
  truncated.
- Seeding is refused when `APP_ENV`, `NODE_ENV`, or `VERCEL_ENV` is `production`.
- Seed data is never required in production and is never presented as real
  institutional data.

## 8. Frontend

Frontend stack: React 19, TypeScript, Vite, and React Router.

### 8.1 Architecture

- Single frontend application in `apps/web`.
- API access is centralized in `apps/web/src/api/client.ts` with typed DTOs in
  `apps/web/src/api/types.ts`.
- Authentication state is provided by `useAuth`.
- Shared UI components cover page headers, cards, tables, pagination, filters,
  modals, forms, status badges, loading, empty, and error states.
- The frontend never receives PostgreSQL, Better Auth, or OpenRouter secrets.

### 8.2 Design system

The visual source of truth is `apps/web/src/styles/app.css`, imported through
`apps/web/src/index.css`.

- Light mode only; `color-scheme: light`.
- No dark mode, theme toggle, theme bootstrap script, or Tailwind.
- No active gradients, glass effects, or decorative background layers.
- Primary accent: burgundy `#6b1624`.
- Secondary accent: deep slate blue `#2f506b`.
- Canvas: `#f3efe8`; primary surface: `#ffffff`.
- Text: `#17191c`, `#4e555d`, `#777f88`.
- Borders: `#e2ddd5`, `#cfc7ba`.
- Status colors: success `#1d6e46`, warning `#856000`, danger `#a12b3b`,
  info `#2f506b`.
- Typography: Outfit for UI, Space Mono for figures.
- Focus states are visible; reduced-motion preferences are respected.

### 8.3 Responsiveness and behavior

- Desktop uses a fixed sidebar; at `max-width: 1080px` navigation becomes an
  off-canvas drawer.
- Grids, forms, tables, dialogs, and metric cards reflow on narrower screens.
- Horizontal scrolling is not the layout strategy.
- Pages scroll only when content exceeds the viewport.
- The assistant page keeps its header and composer visible while the chat log
  scrolls independently.

## 9. Backend architecture

Runtime target: Vercel Functions (Node.js). Local development uses Wrangler for
a Cloudflare Workers-compatible runtime.

```text
HTTP route
  ↓
validation + authentication/authorization
  ↓
application service (business rules + audit)
  ↓
repository (Drizzle SQL)
  ↓
PostgreSQL (Neon)
```

- Routes stay thin.
- Services own business rules, authorization decisions, and audit writes.
- Repositories own typed Drizzle queries.
- Shared libraries cover errors, pagination, scope, audit, logging, grades, and
  rate limiting.
- AI requests follow the same layers and pass through the fixed tool registry
  before contacting OpenRouter.

## 10. Deployment and configuration

### 10.1 Architecture

```text
Browser
  → Vercel frontend service (React SPA)
  → Vercel Functions + Hono API
  → Neon PostgreSQL
  → OpenRouter (optional, server-side only)
```

`vercel.json` defines two Vercel services:

- `frontend` — `apps/web`, Vite, SPA rewrites, and security headers.
- `backend` — `apps/api`, detected as Hono.

`/api/*` and `/health*` route to the backend. All other paths serve the frontend
SPA.

### 10.2 Environment

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | Yes | Runtime PostgreSQL/Neon connection |
| `DATABASE_URL_UNPOOLED` | No | Direct endpoint for drizzle-kit migrations |
| `BETTER_AUTH_SECRET` | Yes | Session secret, 32+ characters |
| `BETTER_AUTH_URL` | Yes | Public application URL; HTTPS required in production |
| `CORS_ORIGIN` | Yes | Allowed frontend origin |
| `APP_ENV` | Yes | `development` or `production` |
| `CRON_SECRET` | Production | Bearer secret for the cleanup cron endpoint |
| `HEALTH_DIAGNOSTICS_TOKEN` | No | Enables token-protected detailed DB health |
| `OPENROUTER_API_KEY` | No | Enables the AI assistant |
| `OPENROUTER_MODEL` | No | Model identifier; must support native tool calling |

Secrets are supplied through the deployment provider or local ignored env
files, never through source code.

### 10.3 Cron and health

- Vercel Cron calls `/api/v1/internal/rate-limit-cleanup` daily at 03:00 UTC
  with `Authorization: Bearer <CRON_SECRET>`.
- Cleanup removes expired rate-limit counters in bounded batches. Failure does
  not affect rate limiting or authentication correctness.
- `/health` returns liveness.
- `/health/db` executes a minimal database query and returns readiness.
- `/health/db/details` requires the diagnostics bearer token and is disabled
  when the token is unset.
- Detailed diagnostics never expose credentials or connection strings.

## 11. Security and privacy

- All protected operations establish identity, role, requested resource, and
  record scope before accessing data.
- Students are scoped to their own records and published cohort content.
- Faculty are scoped through faculty-subject assignments.
- Disabled accounts are rejected at login and on every authenticated request.
- Inputs are validated at runtime with Zod.
- SQL uses parameterized, typed Drizzle queries; request strings are never
  concatenated into SQL.
- React escaping is used; user content is not rendered with
  `dangerouslySetInnerHTML`.
- CSRF protection uses strict origin verification plus SameSite-aware session
  cookies and restricted CORS.
- Passwords, session values, API keys, and sensitive records are never logged.
- AI tool results follow data minimization; prompts contain only the data needed
  to answer the request.
- The AI provider is never the system of record.
- Rate limits:
  - login: 10 requests per 15 minutes per IP
  - password change: 10 per 15 minutes per authenticated user
  - AI assistant: 20 requests per hour per IP
- Production rate-limit counters are shared through PostgreSQL.
- Missing trusted client identity or an unavailable counter store fails closed
  with `RATE_LIMIT_UNAVAILABLE`.

### 11.1 Browser security headers

The deployed frontend service sets CSP, HSTS, `X-Content-Type-Options`,
`X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, and
cross-origin policies. The CSP allows same-origin scripts and connections,
Google Fonts, inline style attributes required by React style props, and data
images. It does not permit `unsafe-eval` or wildcard sources.

## 12. Observability, performance, and reliability

- Structured JSON server logs include timestamp, level, event, request ID, and
  safe contextual fields.
- Authentication failures, database errors, and AI provider failures are logged
  without sensitive payloads.
- Requests carry a correlation/request ID.
- Audit events cover privileged and security-sensitive mutations.
- Health probes expose only status; detailed diagnostics are token-protected.
- The performance target for normal CRUD requests is about one second under low
  load; this is a target, not a measured production guarantee.
- Queries select only required columns and list endpoints paginate.
- AI latency may be higher but never blocks the rest of the application.
- Core functionality must not depend on OpenRouter.

## 13. Testing and quality

- TypeScript is strict.
- API and web workspaces use Vitest; the E2E workspace uses Playwright with
  Chromium.
- Test coverage includes signup rejection, existing-account login, middleware,
  validation, pagination, security configuration, route
  authorization, services, repositories, scheduling conflicts, learning rules,
  audit logging, rate limiting, AI tools, cron cleanup, frontend
  smoke/security tests, PostgreSQL integration behavior, migration validation,
  deployment build parity, and disposable browser E2E flows.
- Required gates: typecheck, lint, tests, PostgreSQL integration tests,
  disposable migration validation, Worker and frontend builds, deployment build
  parity, and browser E2E.
- CI runs those gates plus a production dependency audit and a Gitleaks history
  scan on pushes to `main` and pull requests.
- Routes, services, repositories, and frontend API types remain separated by
  responsibility.
- Dead demo code, fake production data, unexplained `any`, and placeholder
  implementations are not acceptable in production paths.

## 14. Acceptance scenarios

1. **Provisioned student login** — the developer provisions a student account
   with its matching profile; the student signs in and the dashboard loads live
   own-record data.
2. **Student assignment flow** — a student sees a published assignment, submits
   text, receives `submitted` or `late`, and cannot see another student's work.
3. **Student result publication** — a draft result is hidden; after publication,
   only the relevant student sees it.
4. **Student fee ledger** — a student sees only their own fees; an admin payment
   update changes the derived status and writes an audit event.
5. **Faculty grading** — faculty see only assigned subjects and can grade an
   authorized submission.
6. **Administrator session management** — an admin lists another user's active
   sessions and revokes one by id.
7. **Administrator scheduling** — an admin creates timetable and exam entries;
   overlapping bookings are rejected before publication.
8. **Global search** — results differ by role and never expose unauthorized
   records.
9. **AI grounding** — an authorized user asks about data the server can access
   through an approved tool; the answer matches the database.
10. **AI failure** — a missing key or provider failure returns a controlled
    error while the rest of the application remains usable.

## 15. Engineering and change control

- PostgreSQL and the server are authoritative.
- The AI assistant is an interface, not a data owner.
- Prefer explicit boundaries over shared mutable logic.
- A rendered screen is not a completed feature; data, API, authorization,
  validation, UI states, and audit behavior must be wired end to end.
- Changes to the core stack, database architecture, authentication model, role
  definitions, deployment architecture, or security model require an explicit
  specification update.
- New features must preserve server-side authorization, secret handling, and
  responsive behavior.
- When a requirement is ambiguous, stop and clarify it rather than inventing
  institutional policy.
