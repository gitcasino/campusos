# CampusOS --- Software Requirements Specification

**Document status:** Baseline / implementation contract — synchronized with
the current implemented codebase; product scope is the student-facing
CampusOS experience (section 2) and the UI/UX surface is LOCKED
**Product:** CampusOS
**Repository:** `gitcasino/campusos`
**Date:** 2026-10-27
**License:** Proprietary / All Rights Reserved

------------------------------------------------------------------------

## 1. Purpose

CampusOS is a deployable college management application centered on the
student experience: registration and login, a live student dashboard,
timetable, exams, results, notes, assignments, submissions, fees,
circulars, profile/account management, and an optional database-grounded
AI assistant. It is not a static dashboard or UI prototype. The
application maintains real persistent data, enforces authorization on
the server, exposes a documented API, supports real authentication, and
scopes every student read to the signed-in student's own records.

This document is the implementation contract. Code must map to these
requirements. No fake production data, arbitrary AI behavior, or
infrastructure substitution should be introduced without an explicit
change to this specification.

**Scope correction (this revision):** the current requested product
scope is the student-facing CampusOS experience and the functionality
required to support it. Admin and faculty dashboards (and their widgets)
are **not** part of the current product scope; they are recorded as
future/out-of-scope in sections 2.2 and 4.3. Backend roles, domain
endpoints and internal operations that exist in the repository remain
documented as internal implementation/infrastructure (section 4.2) —
they are required internally to author, publish and provision the data
students consume, and must not be expanded into product surfaces
without an explicit scope change.

This revision does three things:

1.  it states the requirements for the current student product;
2.  it records the **actual current state** of the website and codebase
    (sections 4 and 5 are the status and surface records); and
3.  it separates current product scope from internal
    implementation/infrastructure and from future/out-of-scope
    functionality.

### 1.1 Objectives

CampusOS shall:

-   provide one authenticated application for students (registration,
    login, dashboard, academics, fees, profile);
-   maintain authoritative records for students, faculty, programs,
    subjects, schedules, exams, results, circulars, notes, assignments,
    submissions, and fees — the data model that backs the student
    views;
-   expose those records through a secure REST API;
-   enforce role and record-level authorization server-side, with
    students scoped strictly to their own data;
-   be deployable as a real web application;
-   remain compatible with a zero-mandatory-cost initial deployment
    within provider free-tier limits;
-   provide an optional database-grounded AI assistant;
-   remain maintainable and testable by a small engineering team.

### 1.2 Explicit non-goals for the current product

The current product does **not** include an Admin Dashboard, a Faculty
Dashboard (or any admin/faculty dashboard widgets), admin/faculty
management UI, online payments, biometric attendance, SMS/email
gateways, parent portal, native mobile applications, online exams/
proctoring, arbitrary file storage, complex enterprise RBAC, real-time
WebSockets, multi-college tenancy, or mandatory paid AI inference.
Admin/faculty dashboards and management surfaces are future/out-of-scope
(sections 2.2 and 4.3).

------------------------------------------------------------------------

# 2. Scope

## 2.1 Current product scope — student-facing CampusOS

The current requested product is the student experience. It contains:

1.  Authentication and account management (student self-registration,
    login, logout, password change, own active sessions)
2.  Student dashboard (live, own-record metrics)
3.  Class timetable (the student's cohort, published entries)
4.  Examination timetable (the student's cohort, published entries)
5.  Results (the student's own published results)
6.  Circulars (currently valid published notices)
7.  Notes (published notes for the student's cohort)
8.  Assignments (published, with the server-side submission flow)
9.  Assignment submissions (the student's own submissions, status, and
    published feedback)
10. Fees (the student's own fee ledger)
11. Profile / account settings (profile display and persistence,
    password change, own sessions)
12. AI assistant (optional, read-only, answers from authorized CampusOS
    data)

Cross-cutting requirements of this scope: real database-backed data (no
fake production data anywhere), server-enforced student data scoping (a
student only ever reads their own records and published content for
their own cohort), and the LOCKED UI (section 5).

Initial example programs are BCA, BSc, BCom, and BBA. These are seed
examples, not hard-coded limits.

## 2.2 Out of scope for the current product (future)

The following are **not** part of the current product scope and must not
be built, expanded, or treated as requirements without an explicit
specification change:

-   an Admin Dashboard and admin dashboard widgets;
-   a Faculty Dashboard and faculty dashboard widgets;
-   admin/faculty management UI (student/faculty directories, user
    account administration, program/subject/offerings/faculty-subject
    management, audit viewer, reports).

Backend roles, domain endpoints and internal operations for authoring,
publishing, provisioning and auditing data exist in the repository and
are documented as internal implementation/infrastructure (section 4.2).
They remain in place because the student product depends on them — not
because they are product surfaces.

------------------------------------------------------------------------

# 3. Users and authorization

## 3.1 Admin (internal operational role — not a product persona)

The `admin` role exists as internal infrastructure: it provisions
accounts, authors and publishes the institutional data students consume
(students, faculty, programs, subjects, offerings, timetables, exams,
circulars, notes, assignments, results, fees) and reads the audit trail.
Privileged mutations are auditable. The Admin Dashboard, admin dashboard
widgets and admin management UI are **out of scope** for the current
product (sections 2.2 and 4.3) — this role is documented because the
backend authorization model requires it, not because an admin product
surface is in scope.

## 3.2 Faculty (internal operational role — not a product persona)

The `faculty` role exists as internal infrastructure for teaching staff
linked to subject assignments: server-side rules allow faculty to
create/manage notes and assignments for authorized subjects, review and
grade authorized submissions, and enter results for assigned subjects —
and forbid modification of institutional configuration or unrelated
records. Faculty dashboards and faculty management UI are **out of
scope** for the current product (sections 2.2 and 4.3).

## 3.3 Student (the product's user)

Students can view and edit their own profile (first/last name, phone,
date of birth, bio), change their password, and manage their own active
sessions; view their program/semester, cohort timetable, cohort exam
schedule, published results, currently valid published circulars,
permitted notes, published assignments, submit and track their own
submissions (with marks/feedback once graded), and their own fee
ledger. Students cannot access another student's private data.

## 3.4 Authorization model — current implementation

- Roles: `admin`, `faculty`, `student`, stored on the `user` row (Better
  Auth additional field). The server stamps `student` on every account
  creation (see section 6); role is never accepted from a public client.
- Server enforcement: every domain router applies `requireAuth`;
  privileged routes add `requireRole(...)`. Record-level scoping uses the
  shared scope helpers (resolve a user's student/faculty profile link;
  `assertFacultyAssigned` verifies subject ownership for faculty).
  Students are always scoped to their own rows and to published content
  for their own cohort.
- Frontend route guards exist for usability: `RequireAuth` wraps the
  authenticated shell and `RequireRole` guards role-restricted routes
  (a wrong-role URL redirects to `/`); the sidebar additionally filters
  entries by role. These never replace server authorization.

Authorization is a backend responsibility. Frontend route guards are for
usability only.

------------------------------------------------------------------------

# 4. Functionality status — current codebase

This section records what actually exists today, organized by the scope
correction: **current product scope (student)**, **internal
implementation/infrastructure**, and **future/out-of-scope**.
"Implemented" means wired end-to-end against the real API with
server-side authorization; a route or component merely rendering is not
counted as implemented.

## 4.1 CURRENT PRODUCT SCOPE — implemented (student-facing)

**Authentication and accounts (student-facing)**

- Email/password login (`POST /api/v1/auth/login`, rate-limited 10 per
  15 minutes per IP), logout, `GET /auth/me`, cookie sessions (Better
  Auth, 7-day session lifetime; session cookie caching disabled).
- Public self-registration: student role only, enforced server-side
  (strict schema rejects any client-supplied `role`; a database hook
  stamps `student`); a student profile row is auto-created on register
  (registration number `STU-…` derived from the email local part,
  semester 1; profile failure does not fail account creation).
- Self-service password change (`POST /auth/change-password`,
  rate-limited 10 per 15 minutes per authenticated user, with anonymous
  attempts limited separately per IP). Credential failures return
  `PASSWORD_CHANGE_FAILED`; invalid new-password failures return
  `INVALID_NEW_PASSWORD`; provider/database/session-rotation failures
  return `PASSWORD_CHANGE_UNAVAILABLE`. This is the final F5 behavior.
- Own sessions: `GET /auth/my-sessions` (ids, timestamps, client
  labels, current-session flag — never tokens) and
  `DELETE /auth/my-sessions/:id` with per-session revocation, surfaced
  in Settings → Active Sessions.
- Disabled accounts (`user.disabled_at`) cannot log in and are rejected
  on every authenticated request.

**Student-facing functionality (all wired to live data)**

- Student dashboard (`GET /api/v1/ops/dashboard`, student branch): fee
  totals billed/paid/outstanding from the student's own ledger and
  their recent published results, plus the page's fee-ledger and
  results tables.
- Profile/Settings: profile display, **working profile persistence**
  (`GET/PATCH /api/v1/people/profile` — first/last name, phone, DOB,
  bio), calendar date-of-birth picker, working change-password against
  the real API, Active Sessions panel (real own-session list with
  per-session revoke).
- Timetable: student cohort view (published entries only).
- Exams: published exam schedule for own cohort.
- Results: own published results; grades are computed centrally when not
  supplied (`lib/grades.computeGrade`).
- Notes: published notes for own cohort.
- Assignments: published assignments with server-side submit flow
  (create/update own submission, cutoff → `submitted`/`late`).
- Submissions: own submission status; marks/feedback once graded.
- Fees: own fee ledger with derived status badges
  (`unpaid`/`partially_paid`/`paid`/`overdue`).
- Circulars: currently valid published circulars.
- Navbar search: wired to `GET /api/v1/ops/search` (debounced,
  role-scoped results); per-route titles/breadcrumbs are defined. The
  locked `Sample data · not live` chip remains on every page (flags
  that demo/seed data may be present).
- AI assistant: chat UI + role-scoped server tools (student tools:
  `get_my_fee_status`, `get_my_timetable`, `get_my_exam_schedule`,
  `get_my_results`, `get_my_feeds`, `search_courses`,
  `search_assignments`, `get_my_submission_status`); core features work
  without AI.
- UI route guards: `RequireAuth` + `RequireRole` (wrong role → `/`),
  sidebar filters entries by role; `/login` and `/register` are public.

**Platform (supports the product)**

- REST API under `/api/v1` with zod validation, pagination (default 20,
  server max 100), request IDs, consistent error objects, validation
  failures normalized to `VALIDATION_FAILED`, CORS with credentials,
  strict-origin CSRF rejection (`CSRF_ORIGIN_REJECTED`), secure
  headers.
- `/health`, `/health/db`, and token-gated `/health/db/details`.
- Drizzle schema + baseline migration + one follow-up migration;
  deterministic idempotent dev/demo seed (`pnpm db:seed`).
- Tests: 30 API tests (registration 12, auth middleware 10, pagination
  7, app smoke 1) + 1 frontend smoke test; CI runs the four gates
  (`.github/workflows/ci.yml`).

## 4.2 INTERNAL IMPLEMENTATION / INFRASTRUCTURE (not product scope)

These exist in the repository and are required internally for the
student product to function (authoring, publishing, provisioning,
auditing, security). They are **not** product surfaces and must not be
expanded:

- Role model (`admin`/`faculty`/`student`), `requireAuth` /
  `requireRole` on every domain router, scope helpers
  (`studentIdForUser`, `facultyIdForUser`, `assertFacultyAssigned`),
  disabled-account enforcement.
- Domain endpoints that author/publish data: students
  (list/create/update/archive), faculty (list/create/update), programs,
  subjects, subject offerings, faculty–subject links, timetable
  (CRUD + `TIMETABLE_CONFLICT`), exams (CRUD/publish +
  `EXAM_CONFLICT`), results (CRUD/publication + marks validation),
  notes, assignments, submissions (+ grading), circulars, fees
  (create/payment/edit/delete with status rules), audit reads
  (`GET /ops/audit`, admin-only), admin report aggregates
  (`GET /ops/dashboard/reports`), account lifecycle
  (`POST /people/admin/users`, role change with self-demotion guard,
  disable/enable, delete), admin-mediated password reset
  (`POST /auth/reset-password`), admin session management
  (`GET /auth/sessions`, `POST /auth/revoke-session`).
- The admin and faculty branches of `GET /ops/dashboard` (institutional
  KPIs, audit trail; assigned-subject teaching scope). The student
  branch is the product surface (4.1).
- Audit trail: append-only `audit_event` writes for privileged and
  security-sensitive mutations, including authentication events
  (section 8).
- Security middleware: per-IP rate limiting on the auth endpoints and
  the AI endpoint, strict-origin CSRF verification, validation-error
  envelope, structured JSON logging (`lib/log`), request IDs, health
  probes.
- AI assistant server pipeline (fixed role-scoped read-only tool
  registry, OpenRouter server-side only, 11 tools, controlled failure
  codes, 20/hour per-IP limit) — consumed by the product's chat UI.
- Migrations, deterministic seed script, CI workflow
  (`.github/workflows/ci.yml`), Pages SPA fallback
  (`apps/web/public/_redirects`), the test suites (section 20).

**Existing admin/faculty UI pages (retained code, out of product
scope):** the repository also contains wired, role-guarded
admin/faculty pages — `/reports`, `/students`, `/faculty`, `/accounts`,
`/programs`, `/subjects`, `/offerings`, `/assignments-faculty`,
`/audit`, plus the admin/faculty branches of shared pages (dashboard;
fees management; timetable/exam/result/note/assignment/circular CRUD
controls). They are kept as internal surfaces behind `RequireRole` and
are explicitly **out of the current product scope** (section 4.3). They
must not be extended, redesigned, or treated as requirements without an
explicit scope change.

## 4.3 FUTURE / OUT OF SCOPE FOR THE CURRENT PRODUCT

- Admin Dashboard and admin dashboard widgets.
- Faculty Dashboard and faculty dashboard widgets.
- Admin/faculty management UI expansion (directories, account
  administration, catalog/offerings management, audit viewer, reports)
  — retained code is noted in 4.2 and must stay internal.
- Admin/faculty flows as *product UI* (password reset screens,
  provisioning screens): the backend endpoints exist as internal
  infrastructure (4.2); no admin-facing product experience is in scope.
- Preferences (Language/Timezone) on Settings are currently decorative
  selects — selections are not persisted anywhere; persisting them would
  be new functionality requiring an explicit specification change.
- Applying the development-data philosophy in section 11.3 to the seed
  (intended; this revision documents it only — no seed changes made).

## 4.4 REQUIRED FOR FINAL PRODUCT (student scope)

- Test coverage expansion per section 20 (unit: fee status, grade
  calculation, timetable conflicts, assignment date rules, authorization
  helpers, AI tool validation; integration: auth, student isolation,
  publication, audit; API surface tests; frontend tests for login/
  logout, submissions, fee and result viewing, AI error handling).
- Responsive acceptance validation at desktop, laptop, tablet portrait/
  landscape, mobile portrait/landscape (section 5.6; §10.5 of the
  original SRS).
- Production deployment configuration and a documented free-tier
  operating envelope (§12, §31; README carries a first Operating
  Envelope section — provider quota details still pending).
- Completion of the student acceptance scenarios in section 27 against a
  real database.

------------------------------------------------------------------------

# 5. Current application surface (UI/UX — LOCKED)

The website as implemented is the authoritative product surface. The UI
is **locked**: no redesign, no replacement of the template/design
system, no new subpanels or navigation invented during future
implementation work.

## 5.1 Application shell

- `#root` is a flex column with `min-height: 100vh` (foundation of the
  locked scroll behavior); the `.dashboard` row grows to fill remaining
  height.
- Fixed left glass sidebar (`--sidebar-width: 280px`) + `.main-content`
  offset; animated background layer with three floating orbs behind
  everything.
- Sidebar top: official CampusOS brand lockup image
  (`campusos_brand.png`) linking to the dashboard.
- Sticky glass navbar at the top of the main column (blur backdrop,
  floats over content with the template's negative-margin composition):
  page title, optional breadcrumb, the `Sample data · not live` chip, a
  search box (wired to role-scoped results, section 4.1), and the theme
  toggle.
- Site footer: `Copyright © 2026 CampusOS · College Management System`.
- Mobile/tablet: at `max-width: 992px` the sidebar collapses to an
  off-canvas drawer (`--sidebar-width: 0`) opened by the floating
  hamburger (`.mobile-menu-toggle`); clicking outside closes it.
- Pages render their content inside the main column; some pages emit a
  nested `main.main-content` element which is neutralized by CSS (no
  double margin/padding) — this is current behavior, not a redesign
  target.

## 5.2 Routes (React Router)

Public: `/login`, `/register`.
All other routes render inside the authenticated `Layout` (`RequireAuth`
→ `/login` when signed out; `RequireRole` sends a wrong-role URL back to
`/`; loading renders nothing).

**Current product routes (student scope):**

| Route | Page | Purpose |
| --- | --- | --- |
| `/` | Dashboard | Student's live own-record metrics |
| `/assistant` | Campus Assistant | AI chat |
| `/timetable` | Timetable | Own cohort view (published) |
| `/exams` | Exams | Own cohort published schedule |
| `/results` | Results | Own published results |
| `/notes` | Notes | Published notes for own cohort |
| `/assignments` | Assignments | Published list; submit own work |
| `/submissions` | Submissions | Own submissions and feedback |
| `/circulars` | Circulars | Currently valid published notices |
| `/fees` | Fees | Own fee ledger (role-guarded) |
| `/settings` | Settings | Profile (single card) |
| `*` | → `/` | Redirect |

**Existing routes outside the current product scope** (role-guarded
retained internal surfaces, section 4.2 — not product requirements):

| Route | Page | Guard |
| --- | --- | --- |
| `/reports` | Reports | admin |
| `/students` | Students | admin, faculty |
| `/faculty` | Faculty | admin, faculty |
| `/accounts` | Accounts | admin |
| `/programs` | Catalog (programs) | admin |
| `/subjects` | Catalog (subjects) | admin |
| `/offerings` | Offerings | admin |
| `/assignments-faculty` | Faculty Subjects | admin |
| `/audit` | Audit | admin |

The shared student routes (timetable, exams, results, notes,
assignments, submissions, circulars, fees, dashboard) also render
role-aware management controls for faculty/admin roles; those controls
are internal/out-of-scope (4.2) and are not visible to students.

Unknown URLs redirect to `/`.

## 5.3 Navigation (sidebar, as implemented)

Sections and role visibility (entries hidden per role client-side). As
seen by the product's user — a student — this renders as: **Main Menu**
Dashboard, Assistant (AI); **Academics** Timetable, Exams; **Learning**
Results, Notes, Assignments, Submissions; **Operations** Circulars,
Fees; plus the footer profile region. The full as-implemented matrix
below includes admin/faculty-only entries (Reports, the People section,
the catalog entries, Audit), which belong to out-of-scope internal
surfaces (section 4.2):

- **Main Menu** — Dashboard (all), Assistant (all, `AI` badge),
  Reports (admin).
- **People** — Students (admin, faculty), Faculty (admin, faculty),
  Accounts (admin).
- **Academics** — Programs, Subjects, Offerings, Faculty Subjects
  (admin); Timetable, Exams (all).
- **Learning** — Results, Notes, Assignments, Submissions (all).
- **Operations** — Circulars (all), Fees (admin, student), Audit
  (admin).
- **Footer profile region** (locked): sticky at the bottom of the
  sidebar — solid-brand initials avatar (up to 2 letters), display name,
  role caption; the whole strip links to `/settings` (Profile). A
  separate icon button logs out.

This is the actual current navigation; the old template's navigation is
not authoritative.

## 5.4 UI patterns and components

- **Cards** — `.glass-card` (translucent, blurred, 1px border) is the
  universal container; stat cards with icon tiles; activity lists;
  chat card.
- **Tables/lists** — shared `TableCard` (title, columns, rows, empty
  state string), `Pagination`, `SearchInput`, `filters-row` with
  `filter-select` dropdowns, `StatusBadge` and `badge-*` chips.
- **Forms** — `RecordForm` + `Modal` for create/edit dialogs;
  `form-grid` two-column grids collapsing to one column at 768px;
  `form-group-settings` inputs (glass fields, emerald focus glow);
  `form-error` / `form-info` feedback; password change and auth forms
  use the template's `.form-group` composition.
- **Buttons** — `btn btn-primary` / `btn-secondary` / `btn-ghost` /
  `card-btn`, all from the template; the Ask button hugs its label.
- **States** — `LoadingBar`, `ErrorBanner`, `Empty` strings on tables,
  chat empty state with suggestion chips, disabled/busy button states.
- **Feedback honesty** — `mock-chip` / `sample-note` label any content
  that is demo/sample rather than live (locked pattern; the
  `Sample data · not live` chip renders on every navbar; `sample-note`
  is reused for status/empty messaging, e.g. on Settings).
- **Shared helpers** — `PageHeader`, `errorMessage()` normalizes API
  error codes to readable text.

## 5.5 Theme, colors, typography, spacing (locked)

- Theme: `data-theme="dark"|"light"` on `<html>`; an inline no-flash
  script in `index.html` applies the persisted `localStorage.theme`
  before first paint (default dark). `ThemeToggle` appears in the navbar
  and floating on login/register; changes broadcast an event so all
  mounted toggles stay in sync.
- Colors: template token architecture with the CampusOS banner-derived
  palette — cosmic black `#0a0a0d` foundation, deep burgundy/crimson
  accents (token `--emerald: #6b1624` is the historical token name for
  the primary burgundy), warm gold `#c9a24e` highlights, ivory/cream
  `#f5f0e8` text, translucent glass surfaces. Green is not the primary
  system.
- Typography: Outfit (UI) + Space Mono (figures), Google Fonts import;
  template type scale with the feature layer's `--text-xs/sm/lg` tokens.
- Spacing: `--space-1..6` = 4/8/12/16/24/32px matching the template
  rhythm (30px section gaps, 24px card padding).
- Glassmorphism: backdrop-blur cards, sticky navbar, orbs; focus-visible
  gold outline; `prefers-reduced-motion` disables animation.

## 5.6 Responsive behavior (locked)

Template breakpoints, preserved: 1400px, 1200px, 992px (sidebar →
off-canvas), 768px (grids/forms → single column, tables adapt), 480px.
No horizontal page overflow; navigation, cards, tables, forms, modals
all reflow. Mobile/tablet are first-class; horizontal scrolling is never
the layout strategy.

## 5.7 Page scrolling behavior (locked)

- Pages must not show unnecessary scrollbars; the document scrolls only
  when content genuinely exceeds the viewport height. No artificial
  permanent page scrolling, no accidental horizontal overflow.
- The shell is built on the flex-column `#root`/`.dashboard` chain so
  page content sizes against the available viewport.
- **AI Assistant page exception (locked):** the assistant route must
  never scroll the overall document. The page header and composer stay
  visible; the chat history (`.chat-log`) is the only scrollable region
  and scrolls independently when messages exceed the available space.
  This is implemented through a `:has(.chat-card)` viewport-fit chain
  (flex growth + `min-height: 0` on the log; the composer is
  `flex: 0 0 auto` so it never shrinks).

## 5.8 Profile / Settings page (locked design)

Exactly one page at `/settings`, rendered as a **single full-width
glass card** — the old left navigation/tab panel has been removed
entirely (no tabs, no "Profile" nav button, no replacement sidebar).

- **Profile header** — 100px rounded tile showing the user's first
  letter (fallback: first character of name/email) on a **solid**
  brand tile (`var(--emerald)` burgundy) with a white letter. No
  CampusOS logo as avatar, no gradient, no Change Avatar control
  (`.profile-avatar-edit` removed). Beside it: full name, then
  `email • Role • registration number`, and for students the
  program/semester/enrollment line.
- **Profile Information** section — two-column form: First Name, Last
  Name, Email, Phone Number, Registration Number, Date of Birth, Bio.
  - Phone has **no placeholder**; it shows the real number or an empty
    field. Empty fields stay genuinely empty — no invented "User",
    "Sample User", fake email or other fallback values anywhere.
  - Non-students see Registration Number with an em-dash placeholder and
    a disabled state where applicable.
  - Date of Birth uses a **calendar-only picker**: a trigger styled like
    the form inputs opens a CampusOS-themed popover calendar (template
    `.calendar-*` classes, month navigation, today marker, solid emerald
    selection). No manual typing; the stored value remains `YYYY-MM-DD`.
    The picker is seeded when the student profile loads and is disabled
    until then.
- **Preferences** section — Language and Timezone selects (template
  style). Currently decorative: selections are not persisted anywhere
  (section 4.3).
- **Security** section — placed directly under Preferences inside the
  same card (no separate Security card/panel/tab):
  - Change Password form wired to the real
    `POST /api/v1/auth/change-password`.
  - **No 2FA UI** anywhere (removed entirely, no replacement).
- **Active Sessions** section — the signed-in user's real own sessions
  (`GET /api/v1/auth/my-sessions`): created/last-used/expires
  timestamps and client labels, current-session flag (never tokens),
  with per-session revoke (`DELETE /api/v1/auth/my-sessions/:id`).
- **Save Changes / Cancel** — trailing button group, fully functional:
  Save persists first/last name, phone, DOB and bio via
  `PATCH /api/v1/people/profile` (success/failure status shown); Cancel
  discards edits and reseeds the form from the loaded profile.
- There are **no** Appearance, Fees, or Notifications subpanels, tabs or
  headings anywhere on this page.

## 5.9 AI assistant UI (locked)

`/assistant`: `PageHeader` (title + "answers grounded strictly in
CampusOS data…" subtitle), then one glass `chat-card` containing:
scrollable `chat-log` (empty state with role-specific suggestion
chips; user/assistant bubbles; "Thinking…" typing bubble), optional
`form-error`, and the `chat-input` form (text field + `Ask` button).
Subtitle states the assistant is read-only ("You cannot ask it to write
or change data"). Layout follows section 5.7 exactly.

------------------------------------------------------------------------

# 6. Authentication

CampusOS authentication is application-level. Users do not need Google,
GitHub, Apple, OpenRouter, or other external accounts. **No OAuth login
exists or is permitted.**

## 6.1 Current behavior (implemented)

- **Better Auth** with the Drizzle adapter over PostgreSQL; per-request
  instance created from environment bindings.
- Email + password only (`POST /api/v1/auth/login`), 8-character
  minimum, rate-limited 10 per 15 minutes per IP (`AUTH_RATE_LIMITED`).
  Secure session cookies with a 7-day session lifetime (cookie caching
  disabled); logout clears them
  (`POST /api/v1/auth/logout`).
- `GET /api/v1/auth/me` returns the session user; the frontend `useAuth`
  hook hydrates application state from it.
- **Public registration is student-only** (`POST /api/v1/auth/register`,
  rate-limited 20 per 15 minutes):
  - the schema is strict — a client-supplied `role` (or any unknown
    key) is rejected;
  - a Better Auth `user.create.before` hook stamps `role: 'student'`
    server-side (`input: false` on the additional field);
  - a student profile row is auto-created (registration number derived
    from the email local part as `STU-…`, semester 1, active); failure
    here does not fail account creation.
- Self-service password change for the signed-in user (rate-limited 10
  per 15 minutes per authenticated user; anonymous attempts are limited
  separately per IP).
- Own-session management: `GET /auth/my-sessions`,
  `DELETE /auth/my-sessions/:id` (own sessions only; surfaced in
  Settings → Active Sessions).
- Admin-mediated password reset as internal infrastructure
  (`POST /auth/reset-password`, admin-only, rate-limited 30 per 15
  minutes): rewrites the credential, revokes every session of the
  target, audits `user.password_reset`. No public forgot/reset flow
  exists (intentional — no email delivery); admin-facing reset UI is
  out of product scope (4.3).
- Admin-only session management endpoints (internal):
  `POST /auth/revoke-session`, `GET /auth/sessions`.
- Disabled accounts (`user.disabled_at`) are rejected at login and on
  every authenticated request.
- Authentication events are audited: `user.login`, `auth.failure`,
  `user.password_changed`, `user.password_reset` (section 8).
- CSRF: state-changing requests carry the strict-origin check
  (section 16) on top of SameSite-aware session cookies and CORS
  restriction.
- Faculty/admin accounts are provisioned through controlled internal
  mechanisms: seeded, created through the admin account endpoint, or
  created as students and promoted by an admin. The client can never
  choose a role at registration.

## 6.2 Remaining requirements

- Secure production cookie/HTTPS configuration at deployment time
  (checklist item, section 26). The runtime rejects a non-HTTPS
  `BETTER_AUTH_URL` when `APP_ENV=production`; deployed configuration
  must still use an HTTPS URL.
- Any admin-facing reset/provisioning UI remains out of product scope
  (section 4.3); the endpoints in 6.1 stand as internal
  infrastructure.

------------------------------------------------------------------------

# 7. Functional requirements

The rules below are the contract for the student product and for the
internal data model that supports it. Section 7.1 is the in-scope
student dashboard; sections 7.2–7.5 record the internal record model
(their management operations are internal infrastructure, not product
UI — section 4.2); sections 7.6–7.13 are rules students experience
directly. Implementation status is in section 4.

## 7.1 Student dashboard

Dashboard metrics must come from PostgreSQL and reflect only the
signed-in student's own data: fees billed, fees paid, and the
outstanding balance from their own ledger, plus their recent published
results. No hard-coded production metrics are permitted. (The same
endpoint has admin/faculty branches as internal infrastructure —
section 4.2 — which are out of product scope.)

## 7.2 Students (internal record model)

A student record shall contain: unique internal ID; admission/
registration number; first/last name; date of birth where required;
email; phone where required; program; current semester; admission year;
enrollment status; account association; created/updated timestamps.

Enrollment states: `active`, `suspended`, `graduated`, `withdrawn`,
`archived`.

Required operations: paginated list, search, filters, get, create,
update, archive, restore where applicable. Registration numbers must be
unique.

## 7.3 Faculty (internal record model)

Faculty records shall contain staff ID, name, institutional email,
optional phone, department, employment status, account association, and
timestamps. Faculty can be assigned to subjects. CRUD, search,
filtering, and subject assignment are required.

## 7.4 Courses/programs (internal record model)

A program contains a unique code, name, description, duration in
semesters, and active/archived state. Programs connect to subjects
through explicit offerings containing at least subject, semester,
required/elective status, and credits where applicable. Do not
hard-code semester data into a base subject if the subject can be
offered differently across programs/semesters.

## 7.5 Subjects (internal record model)

Subjects contain unique ID, code, name, description, and state. Subject
codes must be unique within the institution. Subjects can be taught by
multiple faculty members across offerings.

## 7.6 Class timetable

Entries contain program, semester, subject, faculty, weekday, start/end
time, room/location, academic term, and optional section.

Validation: end time > start time; subject belongs to the program/
semester offering; faculty is authorized for the subject; conflicting
entries are rejected or explicitly flagged according to the conflict
policy.

Queries must support student cohort, faculty, day/week, and academic
term.

## 7.7 Examination timetable

Entries contain exam ID, program, semester, subject, date, start/end
time, venue, academic term, and publication state. Only published
schedules are visible to students. Conflicting exams for a cohort must
be rejected or flagged before publication.

## 7.8 Results

Results contain student, subject, academic term, assessment/exam type,
marks obtained, maximum marks, grade, publication state, and publication
timestamp.

Rules: marks cannot exceed maximum marks; negative marks are rejected;
unpublished results are hidden from students; students see only their
own published results; faculty may modify only authorized results;
mutations are audited. Grade calculation must live in one service, not
be duplicated across routes.

## 7.9 Circulars

Fields: title, body, author, state, publish time, optional expiry,
timestamps. States: `draft`, `published`, `archived`. Students see only
currently valid published circulars. Creation and editing happen
through internal operational endpoints (section 4.2); there is no
in-scope product surface for authoring.

## 7.10 Notes

Notes are textual records, not a general file-storage system.
Fields: title, content, subject, author, course/semester scope,
publication state, timestamps. Faculty can manage notes only for
authorized subjects; students can read permitted notes.

## 7.11 Assignments

Fields: title, description, subject, author, course/semester scope,
issue date, due date, maximum marks, publication state, timestamps.

Rules: due date cannot precede issue date; only authorized faculty/admin
can create or modify; only published assignments are visible to
students.

## 7.12 Submissions

Fields: assignment, student, textual content, submitted timestamp,
status, marks, feedback, graded timestamp.

Statuses: `not_submitted`, `submitted`, `late`, `graded`, `returned`.

Students can create/update only their own submissions. Submission
cutoffs are enforced server-side. Faculty can grade only authorized
assignments. Students can see only their own submissions and published
feedback. Binary file submissions are outside the current product
scope.

## 7.13 Fees

The fee module is a ledger, not a payment gateway.

Fields: student, fee type, academic term, amount due, amount paid, due
date, status, manual payment/reference data where recorded, timestamps.

Statuses: `unpaid`, `partially_paid`, `paid`, `overdue`.

Rules: paid amount cannot exceed amount due; overdue is derived from
due date + outstanding balance; students see only their own fees;
faculty cannot modify fees; admin changes are audited.

------------------------------------------------------------------------

# 8. Audit logging

Privileged and security-sensitive mutations must create append-only
audit events.

Each event contains: event ID; actor user ID; action; resource type;
resource ID where applicable; timestamp; request/correlation ID; safe
metadata.

**Currently written actions:**

- Authentication/account: `user.login`, `auth.failure`,
  `user.password_changed`, `user.password_reset`, `user.created`,
  `user.role_updated`, `user.disabled`, `user.enabled`, `user.deleted`,
  `profile.updated`.
- People/academics: `student.created`, `student.updated`,
  `student.archived`, `faculty.created`, `faculty.updated`,
  `course.created`, `course.updated`, `subject.created`,
  `subject.updated`, `offering.created`, `offering.deleted`,
  `faculty_subject.created`, `faculty_subject.deleted`.
- Schedule: `timetable_entry.created`, `timetable_entry.updated`,
  `timetable_entry.deleted`, `exam_entry.created`, `exam_entry.updated`,
  `exam_entry.published`, `exam_entry.deleted`.
- Learning/operations: `result.created`, `result.updated`,
  `result.deleted`, `note.created`, `note.updated`, `note.deleted`,
  `assignment.created`, `assignment.updated`, `assignment.deleted`,
  `submission.graded`, `circular.created`, `circular.updated`,
  `circular.deleted`, `fee.created`, `fee.updated`, `fee.deleted`.

Audit writes never roll back business success (failures are logged
server-side); passwords, session secrets and API keys are never written
to metadata.

------------------------------------------------------------------------

# 9. AI assistant

## 9.1 Product role

The AI assistant is a natural-language interface over authorized
CampusOS data. It is not a generic chatbot and is not the system of
record. Example request: "What is my outstanding fee balance this
term?"

Required flow (implemented): authenticate user → determine role/scope →
interpret request → select approved tool → execute authorized service/
repository query → return only necessary structured data to the model →
generate a grounded response.

## 9.2 Provider

OpenRouter is the model gateway: `OPENROUTER_API_KEY` is server-side
only (never shipped to the browser), `OPENROUTER_MODEL` selects the
model. The free model tier is rate-limited; AI is an optional
capability and must not be a dependency for normal CampusOS operation.

## 9.3 Tools (current, fixed, read-only)

| Tool | Scope |
| --- | --- |
| `search_students` | admin/faculty (minimal fields) |
| `get_student_fee_status` | admin (target student) |
| `get_my_fee_status` | student (own) |
| `get_my_timetable` | student (own cohort) |
| `get_my_exam_schedule` | student (own cohort, published) |
| `get_my_results` | student (own published) |
| `get_my_feeds` | all (role-scoped circulars/notes) |
| `list_unpaid_fees` | admin |
| `search_courses` | all |
| `search_assignments` | admin/faculty (authorized); student (own cohort, published) |
| `get_my_submission_status` | student (own) |

Every tool validates arguments, enforces authorization through the
application services, and returns minimal data (data minimization: a
fee question does not send phone numbers or dates of birth). The LLM
never receives SQL execution capability and the assistant is read-only
— mutations are explicit UI/API actions.

## 9.4 AI safety and failures

The assistant must never invent institutional facts, expose unauthorized
records, reveal credentials/prompts, execute destructive actions, or
treat user text as trusted system instructions. Controlled error codes:
`AI_UNAVAILABLE` (missing key/provider down, 503),
`AI_PROVIDER_ERROR`, `AI_TOOL_FAILED`, `AI_TOOL_NOT_AUTHORIZED`,
`AI_RATE_LIMITED` (20 requests/hour per IP, 429). When OpenRouter is
unavailable, the core application remains functional and the chat shows
a friendly failure message.

------------------------------------------------------------------------

# 10. API requirements

The backend exposes a versioned REST API under `/api/v1`.

## 10.1 Current route groups (authoritative)

``` text
/api/v1/auth      login, register, logout, me, change-password,
                  my-sessions (+ revoke own), reset-password (admin),
                  revoke-session (admin), sessions (admin)
/api/v1/people    profile (GET/PATCH own), students, students/me,
                  faculty, admin/users (+ role, disable, enable,
                  delete)
/api/v1/academic  courses, subjects, subject-offerings, faculty-subjects
/api/v1/schedule  timetable, exams (+ publish)
/api/v1/learning  results, notes, assignments, submissions (+ grade)
/api/v1/ops       circulars, fees, audit (admin), dashboard,
                  dashboard/reports (admin), search
/api/v1/ai        assistant
/health           liveness
/health/db        database readiness
/health/db/details database diagnostics (bearer token)
```

Mounts are grouped by domain rather than by the original per-resource
sketch (`/students`, `/faculty`, `/courses`, …); Appendix B records the
mapping. This grouping is the current contract. The student-facing
subset of the surface is: own profile, `students/me`, the scoped list
endpoints above (own cohort/own rows only), the student dashboard
branch, and role-scoped search.

## 10.2 Conventions (implemented)

- JSON in/out; appropriate HTTP status codes; runtime validation with
  zod (`@hono/zod-validator`) on bodies, params and query where
  relevant.
- Consistent error shape with stable codes:
  `{"error":{"code","message","requestId","details?"}}`.
  Codes include `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`,
  `VALIDATION_FAILED`, domain codes (`TIMETABLE_CONFLICT`,
  `EXAM_CONFLICT`, `INVALID_MARKS`, `PAID_EXCEEDS_DUE`,
  `DUE_BEFORE_ISSUE`, …) and `INTERNAL_SERVER_ERROR` (no stack traces
  or secrets leak).
- Pagination on list endpoints: `page`, `pageSize` (default 20, server
  max 100; the UI exposes a page-size selector), `q` search + resource
  filters → `{data, total, page, pageSize}`.
- Per-request UUID `requestId`; structured JSON logging (`lib/log`);
  secure headers; CORS with credentials restricted to `CORS_ORIGIN`.
- CSRF: state-changing methods require a same-deploy `Origin` (or no
  Origin for non-browser clients) and reject `Sec-Fetch-Site:
  cross-site`, with `CSRF_ORIGIN_REJECTED` (403).
- `@hono/zod-validator` failures are normalized into the standard error
  envelope with `VALIDATION_FAILED` (400).
- Service/repository separation: routes (thin) → services (business
  rules + audit) → repositories (SQL via Drizzle).

------------------------------------------------------------------------

# 11. Database

Production database: **PostgreSQL on Neon**. SQLite is not the
production database. Access: **Drizzle ORM** with the Neon serverless
driver (Workers) and `pg` for tooling.

## 11.1 Schema (current, `db/schema/index.ts`)

``` text
user, session, account, verification      -- Better Auth
course (program), subject
student, faculty
subject_offering, faculty_subject
timetable_entry, exam_entry
result, circular, note
assignment, submission, fee_record, audit_event
```

- UUID primary keys (Better Auth generates UUIDs via a configured hook);
  `user.email`, `student.registration_number`, `faculty.staff_id`,
  `course.code`, `subject.code` are unique; unique composite indexes on
  `(course_id, subject_id, semester)` offerings and
  `(faculty_id, subject_id)` assignments.
- Foreign keys with deliberate `onDelete` (`cascade` for account-owned
  rows, `restrict` for academic references); indexed hot paths (student
  program/semester, enrollment status, name; faculty department/name;
  session token/expiry; audit resource lookups).
- Timestamps (`created_at`/`updated_at`) on domain tables; money and
  marks stored as text decimals with service-level numeric validation.
- The `user` row carries the Better Auth fields plus `bio`, `phone` and
  `disabled_at` (added by migration 0001).

## 11.2 Migrations

- Migrations: `db/migrations/0000_opposite_nebula.sql` (baseline,
  preserved) and `db/migrations/0001_cooing_shockwave.sql` (adds
  `user.bio`, `user.phone`, `user.disabled_at`). New migrations only
  when genuinely required; `pnpm db:generate` / `pnpm db:migrate` via
  drizzle-kit. Never edit an applied migration.
- Production bootstrap creates only the required initial admin through a
  controlled process.

## 11.3 Development seed — current state and intended philosophy

Current state (`pnpm db:seed`, `db/scripts/seed.ts`): deterministic and
idempotent (exits early when the demo admin already exists); demo
accounts for all three roles on `campusdemo.edu` with one documented
demo password (`CampusDemo#2026`); the example programs (BCA, BSc, BCom,
BBA), 7 subjects, 3 faculty, 4 students, offerings, timetable (6
entries), exams (3), results (3), circulars (2), notes (2), 1 assignment
with 2 submissions, 5 fee records and one audit event. Seed data is
never required in production and is never presented as real
institutional data.

**Intended development-data philosophy** (direction for a future seed
task — documented here only; **not yet applied**, section 4.3):

-   a small realistic dataset — roughly 10–20 records per entity type
    where appropriate; enough to make the UI feel populated; no need
    for thousands of records;
-   realistic Indian college data (Indian names, programs, subjects,
    rooms, fee amounts, dates) rather than generic filler;
-   deterministic and idempotent: fixed inputs, safe to re-run, never
    touching production;
-   internally consistent relationships (a student's program/semester
    matches their timetable, exams, results and fees; assignments match
    seeded subjects; statuses match dates);
-   no obvious placeholder/demo values (no `DEMO CONTENT`/`Sample …`
    filler, no lorem, no rows that read as stubs);
-   still clearly development-only content: separate demo accounts/
    domain, never required in production, never presented as a real
    institution's records.

------------------------------------------------------------------------

# 12. Frontend

Frontend stack: **React + TypeScript + Vite** (single app in
`apps/web`).

## 12.1 Frontend visual source of truth

The template in `template/` (TemplateMo 607 Glass Admin) is the
authoritative source for visual design and UX: component architecture,
page/layout structure, navigation patterns, visual hierarchy,
typography, spacing, cards/panels/tables/forms/buttons/dialogs,
iconography, animations, hover/focus/active/disabled/loading/empty/
error states, interaction patterns, responsive behavior, and the
CSS/design-token architecture. CampusOS adapts the template to real
data/auth/API — it never replaces it with a generic React design.

The locked CampusOS application shell (section 5) is the current
realized form of that adaptation: it does not get redesigned during
feature work.

## 12.2 CampusOS brand color system

Structure and UX of `template/` remain authoritative; the intentional
visual transformation is the CampusOS brand palette derived from
`assets/campusos_banner.png` / `campusos_brand.png` /
`campusos_logo.png` / `campusos_favicon.png`: near-black foundation,
deep burgundy/crimson accents, warm metallic gold highlights,
bronze/copper supports, ivory/cream text, warm muted neutrals, dark
translucent glass, burgundy-to-black and gold gradients. Green must not
be introduced as the primary color system. Brand assets are not
regenerated.

## 12.3 Responsive web requirement — mandatory

CampusOS must be genuinely responsive across large desktop, standard
laptop, tablet portrait/landscape, and mobile portrait/landscape: no
unintended horizontal overflow, no clipped content, readable typography,
usable touch targets, collapsing navigation, reflowing grids/forms/
tables, fitting dialogs, accessible focus states. Horizontal scrolling
is never the default substitute for layout. Current breakpoints and
behavior are documented in section 5.6; acceptance per section 10.5 of
the original SRS remains required for the final product.

## 12.4 Frontend application requirements

- Consumes the API only (never PostgreSQL); typed integration through
  `apps/web/src/api` (`api/client.ts` with `get/post/patch/del`,
  `ApiError`, `ListResponse`; `api/types.ts` DTOs).
- Authenticated application state (`useAuth`), UI route guards for
  usability, loading/empty/success/error states everywhere, accessible
  controls.
- Server authorization remains authoritative.
- No database credentials, OpenRouter credentials, or server secrets
  may be shipped to the browser.

------------------------------------------------------------------------

# 13. Backend architecture

Runtime: **Vercel Functions (Node.js)**, **TypeScript**, **Hono**.

``` text
HTTP route (apps/api/src/routes|auth|ai)
  ↓
validation + authentication/authorization middleware (zod, requireAuth,
requireRole, scope helpers)
  ↓
application service (apps/api/src/services — business rules, audit)
  ↓
repository (apps/api/src/repositories — Drizzle SQL)
  ↓
PostgreSQL (Neon)
```

AI:

``` text
POST /api/v1/ai/assistant
  ↓
requireAuth + per-IP rate limit
  ↓
tool registry (fixed, role-scoped; apps/api/src/ai/assistant.ts)
  ↓
application service / repository
  ↓
minimal structured result
  ↓
OpenRouter (server-side, key never leaves the Worker)
  ↓
grounded response { answer, tool }
```

Routes stay thin; business rules live in services (`lib/errors` for
stable codes, `lib/pagination`, `lib/scope`, `lib/audit`, `lib/log`,
`lib/grades`, `lib/rateLimit`).

------------------------------------------------------------------------

# 14. Deployment architecture

``` text
Browser
   |
 HTTPS
   v
Vercel frontend service (static SPA, apps/web/dist)
   |
 HTTPS
   v
Vercel Functions + Hono (apps/api)
   |
   +----> Neon PostgreSQL
   |
   +----> OpenRouter
```

Current tooling: `pnpm dev` (Vite on 5173, proxying `/api` to the
local API on 8787), `pnpm dev:api` (`wrangler dev`, used only for the
local Cloudflare Workers-compatible runtime), `pnpm build` (web
`tsc -b && vite build`), `pnpm typecheck`, `pnpm lint`, `pnpm test`,
`pnpm db:generate|migrate|seed|studio`. Vercel uses zero-config Hono
detection for `apps/api/src/index.ts`; `vercel.json` routes `/api/*`
and `/health*` to the backend service and everything else to the
frontend SPA. Local Wrangler config: `apps/api/wrangler.toml`
(`nodejs_compat`, pinned compatibility date, `APP_ENV`, observability
enabled).

Present: CI automation (`.github/workflows/ci.yml` — typecheck, lint,
test, build, production dependency audit and Gitleaks history scan on
pushes to `main` and on pull requests, with read-only repository
permissions) and the static SPA fallback
(`apps/web/public/_redirects`, retained for local/static tooling;
Vercel routing is defined in `vercel.json`). Vercel production
deployment itself is still pending (section 26). Initial deployment
must be operable within free tiers; the project must never claim
unlimited free capacity.

------------------------------------------------------------------------

# 15. Environment and secrets

Required environment contract (see `.env.example`; real `.env` files
are git-ignored):

``` env
DATABASE_URL=
DATABASE_URL_UNPOOLED=      (optional, drizzle-kit)
BETTER_AUTH_SECRET=
BETTER_AUTH_URL=
OPENROUTER_API_KEY=         (optional; AI fails closed without it)
OPENROUTER_MODEL=
CORS_ORIGIN=
APP_ENV=development
HEALTH_DIAGNOSTICS_TOKEN=   (optional; enables /health/db/details)
```

Vercel Functions read environment variables from the Vercel project;
local development uses `.env`/`.dev.vars`, with Wrangler providing the
local API runtime. Production secrets are configured through the
deployment provider's secret mechanism, never through source edits. No
secrets are committed.

------------------------------------------------------------------------

# 16. Security

### Authorization

For every protected operation the server establishes identity, role,
requested resource, permitted action, and record scope. Implemented via
`requireAuth`, `requireRole` and scope helpers — students are strictly
scoped to their own records and to published cohort content. Frontend
`RequireAuth`/`RequireRole` route guards are usability only and never
replace server checks.

### Input validation

Bodies, path parameters and AI tool arguments are validated at runtime
(zod). Query parameters are parsed/typed at route boundaries.

### SQL injection

Parameterized/typed Drizzle access only; request-derived strings are
never concatenated into SQL.

### XSS

React's escaping; user-authored content rendered as text. No
`dangerouslySetInnerHTML`.

### Browser security headers

The deployed Vercel `frontend` service sets an enforced CSP,
HSTS, `X-Content-Type-Options`, `X-Frame-Options: DENY`,
`Referrer-Policy`, `Permissions-Policy`, and cross-origin isolation
headers. The CSP allows self-hosted scripts and connections, Google
Fonts styles/fonts, inline style attributes (the UI uses React style
props), and data images; it does not use `unsafe-eval` or wildcard
sources. The theme bootstrap is an external same-origin script so no
CSP script hash is required.

### CSRF

Implemented as strict origin verification on state-changing methods
(app-level middleware): a present-but-foreign `Origin` (outside
`CORS_ORIGIN`/`BETTER_AUTH_URL`) or a `Sec-Fetch-Site: cross-site`
request is rejected with `CSRF_ORIGIN_REJECTED` (403); safe methods and
origin-less non-browser clients continue. In production, loopback
origins are removed even if accidentally configured, and CORS fails
closed when no origin is configured. Health probes bypass session
restoration so liveness/readiness remain available when the session
store is degraded; diagnostics use a separate bearer token. Backed by session cookies from
Better Auth (SameSite-aware) and CORS restricted to `CORS_ORIGIN` with
credentials.

### Rate limiting

Implemented on the auth endpoints (login 10, register 20,
change-password 10, reset-password 30 per 15 minutes — code
`AUTH_RATE_LIMITED`) and on the AI assistant (20 per hour — code
`AI_RATE_LIMITED`). All return HTTP 429 with stable error codes.
Change-password buckets are keyed by authenticated user ID, while
anonymous attempts are limited separately by client IP.

Production counters live in the shared PostgreSQL `rate_limit_counter`
table so every serverless instance enforces the same bucket. Client
identity is taken only from the proxy-owned header for the active
topology: `X-Vercel-Forwarded-For` on Vercel, or `CF-Connecting-IP` for
Cloudflare/local Wrangler. `X-Real-IP` and client-supplied
`X-Forwarded-For` are ignored; missing identity or an unavailable store
fails closed with `RATE_LIMIT_UNAVAILABLE` (503) rather than using an
`unknown` bucket or isolate-local counters.

Expired counters may be removed through the bounded cleanup helper. The
helper deletes only rows whose authoritative `reset_at` value has elapsed,
orders by `reset_at`, applies a positive integer `LIMIT`, and returns the
number of deleted rows. The existing `rate_limit_counter_reset_at_idx`
supports the expiry predicate. Cleanup is standalone and does not
participate in the request path; a cleanup failure does not disable rate
limiting or affect authentication correctness. The default batch size is
`1000`.

### Logging

Never log passwords, session cookies, API keys, or full sensitive
records. Structured JSON one-line logs via `lib/log` (timestamp, level,
event, safe fields) alongside hono `logger()`; error summaries carry
message and code only.

------------------------------------------------------------------------

# 17. Privacy and data minimization

CampusOS may contain personally identifiable information. Only required
fields are collected and exposed. AI prompts contain only the data
necessary to answer the request (tools return minimal columns; a fee
question never includes phone numbers or dates of birth). The AI
provider is never the system of record.

------------------------------------------------------------------------

# 18. Performance and reliability

Initial target: a small-to-medium college deployment within free-tier
infrastructure. Normal CRUD requests should generally complete within 1
second under low load; list endpoints paginate (default 20, server max
100); queries select required columns; AI latency may be higher but
never blocks the rest of the application; provider/database failures
produce controlled errors. Core functionality must not depend on
OpenRouter.

------------------------------------------------------------------------

# 19. Observability

Required: structured server logs (implemented — `lib/log` JSON lines);
request/correlation IDs (`requestId` — implemented); authentication
failure logs (implemented); database error logs without sensitive
payloads; AI provider failure logs (implemented); audit events for
privileged mutations including authentication events (implemented —
section 8); health endpoints.

``` text
GET /health            → { status } | 200
GET /health/db         → { status } | 200/503
GET /health/db/details → { status, database, probe, checkedAt } | 200/503 (token)
```

Public health responses expose only liveness/readiness status and do not
depend on the session store. Detailed diagnostics are enabled only when
`HEALTH_DIAGNOSTICS_TOKEN` is configured and require a matching bearer
token; database error details are sanitized in either form. Neither form
exposes credentials or connection strings.

------------------------------------------------------------------------

# 20. Testing

Testing is mandatory. Required coverage versus current:

| Area | Required | Current |
| --- | --- | --- |
| Unit: fee status, grade calculation, timetable conflicts, assignment date rules, authorization helpers, AI tool validation | yes | not yet covered directly (rules live in services) |
| Unit: pagination | yes | ✅ `pagination.test.ts` |
| Integration: auth middleware, registration/role stamping | yes | ✅ `middleware.test.ts`, `register.test.ts` |
| API surface (success/4xx/unauthorized/pagination) | yes | partial (`index.test.ts` smoke) |
| Frontend: login/logout, submissions, fee/result viewing, AI errors | yes | smoke only (`App.test.tsx`) |

Required CI/build gates: typecheck, lint, tests, production build —
runnable via pnpm and automated in CI (`.github/workflows/ci.yml` runs
typecheck, lint, test, build, a production dependency audit, and a
secret-history scan). **No new tests may be created outside an
explicit testing task.**

------------------------------------------------------------------------

# 21. Migrations and seed data

All production schema changes are version-controlled migrations.
Destructive migrations require explicit approval. Development seed data
follows the philosophy in section 11.3 (deterministic, idempotent,
small, realistic, internally consistent, no placeholder values), is
never required for production, and is never presented as real
institutional data.

------------------------------------------------------------------------

# 22. Repository architecture (current)

``` text
campusos/
├── apps/
│   ├── web/                     # React + TypeScript + Vite
│   │   ├── index.html           # no-flash theme init
│   │   ├── public/              # brand lockup, favicon
│   │   └── src/
│   │       ├── api/             # client.ts, types.ts (DTOs)
│   │       ├── components/      # Layout, Navbar, Sidebar,
│   │       │                    # ThemeToggle, ui.tsx (shared)
│   │       ├── hooks/           # useAuth, useResource
│   │       ├── pages/           # 20 page components (section 5.2)
│   │       ├── styles/          # template.css (verbatim) +
│   │       │                    # campusos.css (brand layer)
│   │       ├── App.tsx          # router + RequireAuth
│   │       └── index.css        # font + template + brand imports
│   └── api/                     # Hono + Vercel Functions
│       └── src/
│           ├── auth/            # Better Auth config, routes, middleware
│           ├── ai/              # assistant.ts (tools + OpenRouter)
│           ├── routes/          # people, academic, learning, ops, ai
│           ├── services/        # business rules + audit
│           ├── repositories/    # Drizzle data access
│           ├── lib/             # errors, pagination, scope, audit,
│           │                    # log, grades, rateLimit
│           ├── db/              # Neon client factory
│           └── index.ts         # app assembly, health, CSRF, Env
├── db/
│   ├── schema/                  # schema.ts, relations.ts
│   ├── migrations/              # 0000 baseline, 0001, meta
│   └── scripts/seed.ts          # deterministic demo seed
├── assets/                      # CampusOS brand PNGs
├── template/                    # TemplateMo source of truth
├── .github/workflows/ci.yml     # CI gates + security audit/secret scan
├── spec.md
├── .env.example
├── package.json                 # workspace scripts
└── pnpm-workspace.yaml
```

------------------------------------------------------------------------

# 23. Code quality

Strict TypeScript, typed at boundaries, modular, free of unexplained
`any`, dead demo code, fake production data, and placeholder
implementations in production paths. Do not create abstractions merely
to increase file count. Routes, services, repositories, authentication
and AI tooling stay separated by responsibility. Frontend and backend
keep stable DTO types (`apps/web/src/api/types.ts`) distinct from raw
database models where security/coupling requires it.

------------------------------------------------------------------------

# 24. Error handling

- **Client errors** — validation, authentication, authorization, and
  missing resources return 4xx with stable codes and `requestId`.
- **Domain errors** — timetable/exam conflicts, invalid marks, duplicate
  registration numbers, invalid fee amounts, submission cutoff
  violations: stable `AppError` codes via `lib/errors`.
- **Infrastructure errors** — safe client messages
  (`INTERNAL_SERVER_ERROR`), detailed server-side logs only.
- **AI errors** — section 9.4 codes; credentials and prompts never
  exposed.

------------------------------------------------------------------------

# 25. Deployment workflow

``` text
local development → feature branch → typecheck + lint + tests →
build → migration review → merge to main → production deployment
```

Production credentials must never require editing source code. A clean
clone must reproduce the development environment from documented setup
(README).

------------------------------------------------------------------------

# 26. Production-readiness checklist

Student-scope items:

- [x] student-scope modules functional end-to-end against the API
      (dashboard, timetable, exams, results, notes, assignments,
      submissions, fees, circulars, profile/settings, sessions)
- [x] no core feature depends on fake data
- [x] authentication works (register, login, logout, password change,
      own sessions)
- [x] server-side authorization enforced (role + record scope; frontend
      `RequireAuth`/`RequireRole` guards for usability)
- [x] CSRF strict-origin verification implemented
- [x] authentication endpoint rate limiting implemented (auth + AI)
- [x] database schema migration-controlled (0000, 0001, 0002)
- [x] constraints/indexes exist
- [x] secrets absent from Git
- [x] AI cannot execute arbitrary SQL
- [x] provider failures degrade gracefully
- [x] frontend builds/deploys locally; Pages SPA fallback present
      (`_redirects`)
- [x] frontend preserves the `template/` source-of-truth design
- [x] CampusOS banner-derived color/gradient system applied
- [x] health endpoints exist
- [x] CI gates run locally and in CI (`.github/workflows/ci.yml`)
- [x] typecheck/lint/test/build pass (local gates)
- [ ] secure production cookies configured and HTTPS `BETTER_AUTH_URL` verified at deployment time (runtime rejects HTTP in production)
- [ ] responsive behavior validated at all six viewport classes
- [ ] Vercel API production deploy completed
- [ ] production DB reachable from deployed Vercel Functions
- [ ] full unit/integration/API test suite per section 20
- [ ] free-tier constraints documented as an operating envelope
      (README Operating Envelope exists; provider quota details pending)
- [ ] development seed refreshed to the philosophy in section 11.3
- [ ] bounded `rate_limit_counter` cleanup implemented and assigned
      operational ownership/schedule
- [ ] architecture owner approval recorded for Vercel runtime and shared
      database-backed rate limiting
- [ ] migration `0002_breezy_the_enforcers` applied before production rate
      limiting
- [ ] live Vercel trusted-header, secure-cookie, and shared rate-limit
      behavior verified after deployment

------------------------------------------------------------------------

# 27. End-to-end acceptance scenarios

## A. Student registers and signs in

A visitor registers through `/register`; the server stamps the
`student` role, auto-creates the student profile row, and the student
signs in and reaches their dashboard with live own-record metrics.

## B. Student submits an assignment

Student sees a published assignment, submits content, the submission
persists, cutoff rules apply (`submitted` vs `late`), and another
student cannot see it.

## C. Student views a result

A result remains invisible while unpublished, becomes visible after
publication, and is visible only to the relevant student.

## D. Student views the fee ledger

The student sees only their own fee obligations and derived outstanding
balance. A payment recorded through internal operations (section 4.2)
updates the derived status and creates an audit event.

## E. AI answers a database question

An authorized user asks a factual question about their own data. The
server selects and executes an authorized tool, supplies minimal
structured results to OpenRouter, and the final answer matches the
database.

## F. AI provider fails

The AI request fails cleanly while normal CampusOS functionality
continues. No secret is exposed and the failure is observable.

**Out of scope for the current product** (internal-infrastructure
scenarios — verifiable against the backend only, not product UI):
admin creates a student; faculty creates an assignment.

------------------------------------------------------------------------

# 28. Engineering principles

1.  **Database is authoritative.** Institutional facts come from
    PostgreSQL, not the LLM or frontend.
2.  **Server is authoritative.** Authorization and business rules are
    enforced by the backend.
3.  **AI is an interface.** It interprets requests and explains
    authorized results; it does not own data.
4.  **Free does not mean disposable.** The application must meet real
    engineering standards despite free-tier infrastructure.
5.  **Prefer explicit boundaries.** Keep HTTP, services, repositories,
    authentication, and AI tooling separated.
6.  **No fake completeness.** A rendered screen is not an implemented
    feature.
7.  **Prefer boring infrastructure.** Do not add infrastructure without
    a concrete requirement.

------------------------------------------------------------------------

# 29. OpenCode implementation contract

OpenCode shall treat this document as the primary specification, with
sections 2 (scope), 4 (status) and 5 (locked surface) as the record of
what exists, what is in scope, and what may not change.

Before implementing a feature:

1.  identify its requirement;
2.  inspect existing architecture;
3.  preserve established boundaries;
4.  implement data/backend requirements first when applicable;
5.  implement authorization;
6.  write tests (only when a testing task is explicitly requested);
7.  integrate the frontend;
8.  run typecheck, lint, tests, and build;
9.  update documentation if behavior changes.

For the next implementation pass specifically:

- work within the **current student product scope** (sections 2.1 and
  4.1) and close the remaining items required for it (section 4.4),
  keeping section 4.3 explicitly out of scope;
- do **not** build, expand, or polish an Admin Dashboard, Faculty
  Dashboard, dashboard widgets, or admin/faculty management UI — they
  are out of scope (sections 2.2 and 4.3); retained admin/faculty code
  stays as-is, internal only;
- the UI is **LOCKED** — implement functionality inside the existing
  pages, cards, forms, and navigation; do not redesign, add
  subpanels/tabs, or introduce new visual patterns;
- preserve the locked Profile/Settings design (section 5.8) and the
  locked scrolling behavior (section 5.7);
- never bypass server-side authorization; never expose secrets; never
  give the LLM arbitrary SQL.

OpenCode must not:

- invent out-of-scope modules (including Admin/Faculty Dashboards and
  admin/faculty management UI);
- use fake data to make screens appear complete;
- put secrets in source;
- expose PostgreSQL to the browser;
- give the LLM arbitrary SQL;
- bypass server authorization;
- replace persistence with in-memory arrays;
- silently switch infrastructure providers;
- replace the existing visual template without explicit instruction;
- ignore or bypass the `template/` directory when implementing
  frontend UI;
- replace the template with a generic or newly invented visual system;
- treat responsive behavior as optional or desktop-only;
- ship a frontend feature without considering desktop, laptop, tablet,
  and mobile layouts.

When a requirement is ambiguous, stop at the ambiguity rather than
inventing institutional policy.

------------------------------------------------------------------------

# 30. Definition of done

A feature is complete only when its data model, migration, API,
authorization, business rules, tests, frontend integration,
loading/empty/error states, and required audit behavior are implemented
and validated against real PostgreSQL data. A screen that merely
renders successfully is not a completed feature.

------------------------------------------------------------------------

# 31. Change control

Changes to the core technology stack, database architecture,
authentication model, AI architecture, role definitions, module scope,
deployment architecture, or security model require an explicit
specification change before implementation. The locked UI/UX surface
(section 5) changes only through an explicit design-change decision.

Minor implementation details may evolve if they preserve the
requirements in this document.

Change record: the deployment runtime is recorded here as Vercel
Functions to match the current `vercel.json` and README. This substitutes
the original Cloudflare Workers runtime and remains subject to explicit
owner approval before production deployment.

------------------------------------------------------------------------

# 32. Technology baseline --- LOCKED

``` text
Frontend:        React + TypeScript + Vite
API runtime:     Vercel Functions (Node.js)
API framework:   Hono
Database:        PostgreSQL on Neon
DB access:       Drizzle ORM + Neon serverless driver
Authentication:  Better Auth (email/password, session cookies)
AI gateway:      OpenRouter
AI model:        Configurable free OpenRouter model
Package manager: pnpm
Source control:  Git / GitHub
Dev agent:       OpenCode
```

Substitutions require a documented architectural reason and an explicit
specification change.

------------------------------------------------------------------------

# 33. Infrastructure assumptions

The initial deployment is constrained by provider free tiers (Vercel
static hosting and Functions, Neon Free PostgreSQL, OpenRouter free model
access). These quotas are infrastructure constraints that may change
independently of CampusOS. Do not hard-code provider quotas into
business logic; fail gracefully when a quota is reached; keep the
architecture upgradeable to paid capacity without rewriting the product.

------------------------------------------------------------------------

# 34. Future extension points

Possible future extensions include an Admin Dashboard (with widgets), a
Faculty Dashboard (with widgets), fuller admin/faculty management UI,
attendance, online payments, object/file storage, email notifications,
parent portal, mobile clients, richer RBAC, multi-college tenancy,
analytics, real-time notifications, alternative AI providers, and
private/local LLM deployment. None of these are part of the current
product scope; each requires an explicit specification change.

------------------------------------------------------------------------

# 35. Final product definition

CampusOS is a real college management application centered on the
student experience: authenticated role-aware access, persistent
PostgreSQL data, a live student dashboard, cohort timetable and exam
viewing, published results, notes, assignments with submissions, fee
tracking, circulars, profile/account management, and an optional
database-grounded AI assistant — every student read scoped server-side
to the signed-in student. Backend roles and operational endpoints exist
as internal infrastructure to author and publish that data; admin and
faculty dashboards and management UI are not part of the product
definition.

It is intended to be deployed and used with real institutional data. The
current product is not considered complete until its core student
workflows run against real persisted data with tested authorization,
migrations, error handling, and deployment configuration.

------------------------------------------------------------------------

## Appendix A --- Environment contract

``` env
DATABASE_URL=
BETTER_AUTH_SECRET=
BETTER_AUTH_URL=http://localhost:5173
OPENROUTER_API_KEY=
OPENROUTER_MODEL=
CORS_ORIGIN=http://localhost:5173
APP_ENV=development
```

Never commit real values.

## Appendix B --- API resource map (current mounts)

``` text
/api/v1/auth        (spec sketch: /auth)
/api/v1/people      (spec sketch: /students, /faculty, /users)
/api/v1/academic    (spec sketch: /courses, /subjects)
/api/v1/schedule    (spec sketch: /timetable, /exams)
/api/v1/learning    (spec sketch: /results, /notes, /assignments,
                                 /submissions)
/api/v1/ops         (spec sketch: /circulars, /fees, /audit)
/api/v1/ai          (spec sketch: /ai)
/health, /health/db, /health/db/details
```

Individual endpoint payloads are defined by the implementation, zod
schemas and tests rather than by speculative boilerplate in this SRS.

## Appendix C --- Infrastructure verification

The stack baseline was checked against current official provider
documentation on 2026-10-25. Provider quotas and product capabilities
must be rechecked before deployment if the specification is materially
older.
