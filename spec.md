# CampusOS — Software Requirements Specification

**Document status:** Baseline / implementation contract  
**Version:** 1.0  
**Product:** CampusOS  
**Repository:** `gitcasino/campusos`  
**Date:** 2026-10-25  
**License:** Proprietary / All Rights Reserved

---

## 1. Purpose

CampusOS is a deployable college management system for core academic and administrative operations. It is not a static dashboard or UI prototype. The MVP must maintain real persistent data, enforce authorization on the server, expose a documented API, support real authentication, and provide an AI assistant that answers from authorized CampusOS data through controlled server-side tools.

This document is the implementation contract. Code must map to these requirements. No fake production data, arbitrary AI behavior, or infrastructure substitution should be introduced without an explicit change to this specification.

### 1.1 Objectives

CampusOS shall:

- provide one authenticated application for administrators, faculty, and students;
- maintain authoritative records for students, faculty, programs, subjects, schedules, exams, results, circulars, notes, assignments, submissions, and fees;
- expose those records through a secure REST API;
- enforce role and record-level authorization server-side;
- be deployable as a real web application;
- remain compatible with a zero-mandatory-cost initial deployment within provider free-tier limits;
- provide a database-grounded AI assistant;
- remain maintainable and testable by a small engineering team.

### 1.2 Explicit non-goals for MVP

The MVP does **not** include online payments, biometric attendance, SMS/email gateways, parent portal, native mobile applications, online exams/proctoring, arbitrary file storage, complex enterprise RBAC, real-time WebSockets, multi-college tenancy, or mandatory paid AI inference.

---

# 2. Scope

The MVP contains:

1. Authentication and account management
2. Admin dashboard
3. Students
4. Faculty
5. Courses/programs
6. Subjects
7. Class timetable
8. Examination timetable
9. Results
10. Circulars
11. Notes
12. Assignments
13. Assignment submissions
14. Fees
15. AI assistant

Initial example programs include BCA, BSc, BCom, and BBA. These are seed examples, not hard-coded limits.

---

# 3. Users and authorization

## 3.1 Admin

Admin users can manage institutional data and configuration, including students, faculty, programs, subjects, subject offerings, timetables, exams, circulars, notes, assignments, results, fees, user accounts, and audit records. Privileged mutations must be auditable.

## 3.2 Faculty

Faculty can access their profile, assigned subjects, relevant timetables and exams, create/manage notes and assignments for authorized subjects, view and grade authorized submissions, and access relevant student/result information. Faculty cannot modify institutional configuration or unrelated records.

## 3.3 Student

Students can view their own profile, program/semester, timetable, exams, published results, published circulars, permitted notes, assignments, their submissions, grades/feedback when published, and their own fee records. Students cannot access another student's private data.

Authorization is a backend responsibility. Frontend route guards are for usability only.

---

# 4. Authentication

CampusOS authentication is application-level. Users do not need Google, GitHub, OpenRouter, or other external accounts to use CampusOS.

The MVP shall support:

- email/username + password login;
- secure server-side sessions;
- logout;
- session expiry and invalidation;
- secure password hashing;
- admin-mediated password reset initially, because email delivery is outside MVP scope.

Production sessions must use secure, HttpOnly, SameSite-aware cookies over HTTPS. Authentication state must be enforced by the API.

---

# 5. Functional requirements

## 5.1 Admin dashboard

Dashboard metrics must come from PostgreSQL and include, at minimum:

- active students;
- active faculty;
- programs;
- active subjects;
- outstanding/overdue fees;
- upcoming examinations;
- active assignments;
- recent circulars;
- recent administrative activity.

No hard-coded production metrics are permitted.

## 5.2 Students

A student record shall contain at minimum:

- unique internal ID;
- admission/registration number;
- first/last name;
- date of birth where required;
- email;
- phone where required;
- program;
- current semester;
- admission year;
- enrollment status;
- account association;
- created/updated timestamps.

Enrollment states: `active`, `suspended`, `graduated`, `withdrawn`, `archived`.

Required operations: paginated list, search, filters, get, create, update, archive, restore where applicable. Registration numbers must be unique.

## 5.3 Faculty

Faculty records shall contain staff ID, name, institutional email, optional phone, department, employment status, account association, and timestamps. Faculty can be assigned to subjects. CRUD, search, filtering, and subject assignment are required.

## 5.4 Courses/programs

A program contains a unique code, name, description, duration in semesters, and active/archived state. Programs connect to subjects through explicit offerings containing at least subject, semester, required/elective status, and credits where applicable.

Do not hard-code semester data into a base subject if the subject can be offered differently across programs/semesters.

## 5.5 Subjects

Subjects contain unique ID, code, name, description, and state. Subject codes must be unique within the institution. Subjects can be taught by multiple faculty members across offerings.

## 5.6 Class timetable

Entries contain program, semester, subject, faculty, weekday, start/end time, room/location, academic term, and optional section.

Validation:

- end time > start time;
- subject belongs to the program/semester offering;
- faculty is authorized for the subject;
- conflicting entries are rejected or explicitly flagged according to the conflict policy.

Queries must support student cohort, faculty, day/week, and academic term.

## 5.7 Examination timetable

Entries contain exam ID, program, semester, subject, date, start/end time, venue, academic term, and publication state.

Only published schedules are visible to students. Conflicting exams for a cohort must be rejected or flagged before publication.

## 5.8 Results

Results contain student, subject, academic term, assessment/exam type, marks obtained, maximum marks, grade, publication state, and publication timestamp.

Rules:

- marks cannot exceed maximum marks;
- invalid negative marks are rejected unless an explicit future assessment policy allows them;
- unpublished results are hidden from students;
- students see only their own published results;
- faculty may modify only authorized results;
- mutations are audited.

Grade calculation must live in one service, not be duplicated across routes.

## 5.9 Circulars

Fields: title, body, author, state, publish time, optional expiry, timestamps. States: `draft`, `published`, `archived`. Students/faculty see only currently valid published circulars. Admin owns creation/editing by default.

## 5.10 Notes

MVP notes are textual records, not a general file-storage system. Fields: title, content, subject, author, course/semester scope, publication state, timestamps. Faculty can manage notes only for authorized subjects; students can read permitted notes.

## 5.11 Assignments

Fields: title, description, subject, author, course/semester scope, issue date, due date, maximum marks, publication state, timestamps.

Rules:

- due date cannot precede issue date;
- only authorized faculty/admin can create or modify;
- only published assignments are visible to students.

## 5.12 Submissions

Fields: assignment, student, textual content, submitted timestamp, status, marks, feedback, graded timestamp.

Statuses: `not_submitted`, `submitted`, `late`, `graded`, `returned`.

Students can create/update only their own submissions. Submission cutoffs are enforced server-side. Faculty can grade only authorized assignments. Students can see only their own submissions and published feedback.

Binary file submissions are outside MVP scope.

## 5.13 Fees

The fee module is a ledger, not a payment gateway.

Fields: student, fee type, academic term, amount due, amount paid, due date, status, manual payment/reference data where recorded, timestamps.

Statuses: `unpaid`, `partially_paid`, `paid`, `overdue`.

Rules:

- paid amount cannot exceed amount due unless a future credit/adjustment model exists;
- overdue is derived from due date + outstanding balance;
- students see only their own fees;
- faculty cannot modify fees;
- admin changes are audited.

---

# 6. Audit logging

Privileged and security-sensitive mutations must create append-only audit events.

Each event should contain:

- event ID;
- actor user ID;
- action;
- resource type;
- resource ID where applicable;
- timestamp;
- request/correlation ID;
- safe metadata.

Examples: `student.created`, `result.published`, `fee.updated`, `submission.graded`, `user.login`, `auth.failure`.

Passwords, session secrets, API keys, and sensitive credentials must never be logged.

---

# 7. AI assistant

## 7.1 Product role

The AI assistant is a natural-language interface over authorized CampusOS data. It is not a generic chatbot and is not the system of record.

Example request: “Show BCA students who haven't paid fees.”

Required flow:

1. authenticate user;
2. determine role and scope;
3. interpret request;
4. select approved tool;
5. execute authorized service/database query;
6. return only necessary structured data to the model;
7. generate a grounded response.

## 7.2 Provider

OpenRouter is the initial model gateway. `OPENROUTER_API_KEY` is server-side only. `OPENROUTER_MODEL` controls the selected model so the provider/model can change without source changes.

The free model tier is rate-limited; therefore AI is an optional capability and must not be a dependency for normal CampusOS operation.

## 7.3 Tools

Initial tool capabilities may include:

- `search_students`
- `get_student_fee_status`
- `list_unpaid_fees`
- `search_faculty`
- `list_subjects`
- `get_timetable`
- `get_exam_timetable`
- `get_published_results`
- `search_circulars`
- `search_notes`
- `list_assignments`
- `get_submission_status`

Every tool must validate arguments, enforce authorization, use application services, and return minimal data. The LLM must never receive arbitrary SQL execution capability.

## 7.4 AI safety

The assistant must never invent institutional facts, expose unauthorized records, reveal credentials/prompts, execute destructive database actions, or treat user text as trusted system instructions. The MVP shall prefer explicit UI/API actions for mutations.

If OpenRouter is unavailable/rate-limited, the core application remains functional and the AI endpoint returns a controlled error.

---

# 8. API requirements

The backend shall expose a versioned REST API under `/api/v1`.

Initial resource groups:

```text
/api/v1/auth
/api/v1/users
/api/v1/students
/api/v1/faculty
/api/v1/courses
/api/v1/subjects
/api/v1/timetable
/api/v1/exams
/api/v1/results
/api/v1/circulars
/api/v1/notes
/api/v1/assignments
/api/v1/submissions
/api/v1/fees
/api/v1/audit
/api/v1/ai
```

The API shall use JSON, appropriate HTTP status codes, runtime validation, consistent error objects, pagination, request IDs, and server-side authorization.

Suggested error shape:

```json
{
  "error": {
    "code": "FORBIDDEN",
    "message": "You do not have permission to access this resource.",
    "requestId": "..."
  }
}
```

Production responses must never expose stack traces or secrets.

---

# 9. Database

Production database: **PostgreSQL on Neon**. SQLite is not the production database.

Database access: **Drizzle ORM** with the Neon serverless driver in the deployed environment.

Core entities:

```text
users
sessions
students
faculty
courses
subjects
course_subjects / subject_offerings
faculty_subjects
timetable_entries
exam_entries
results
circulars
notes
assignments
submissions
fee_records
audit_events
```

Use primary keys, unique constraints, foreign keys, NOT NULL constraints, appropriate checks, and indexes. Use transactions for multi-record operations.

The identifier strategy must be selected before migrations are generated. Public identifiers should avoid trivial enumeration where exposure would create a security issue.

The database schema is not automatically the public API contract.

---

# 10. Frontend

Frontend stack:

- React
- TypeScript
- Vite

The existing CampusOS UI template is the visual source of truth. This SRS does not prescribe a replacement visual design.

The frontend shall consume the API and never connect directly to PostgreSQL. It shall provide loading, empty, success, and error states; typed API integration; authenticated state; and UI-level route guards. Server authorization remains authoritative.

No database credentials, OpenRouter credentials, or other server secrets may be shipped to the browser.

---

# 11. Backend architecture

Runtime:

- Cloudflare Workers
- TypeScript
- Hono

Logical layers:

```text
HTTP route
  ↓
validation + authentication
  ↓
application service
  ↓
repository/database access
  ↓
PostgreSQL
```

AI:

```text
AI route
  ↓
authorization + request handling
  ↓
tool registry
  ↓
application service
  ↓
PostgreSQL
  ↓
minimal structured result
  ↓
OpenRouter
  ↓
grounded response
```

Routes should remain thin. Business rules belong in services.

---

# 12. Deployment architecture

Target topology:

```text
Browser
   |
 HTTPS
   v
Cloudflare Pages
   |
 HTTPS
   v
Cloudflare Worker / API
   |
   +----> Neon PostgreSQL
   |
   +----> OpenRouter
```

Static frontend assets are served through Cloudflare. The API runs on Workers. PostgreSQL is the persistent datastore. OpenRouter is the AI provider.

The initial deployment must be operable without a mandatory paid subscription as long as real usage remains within current free-tier limits. The project must never claim unlimited free capacity.

---

# 13. Environment and secrets

Required environment contract:

```env
DATABASE_URL=
BETTER_AUTH_SECRET=
BETTER_AUTH_URL=
OPENROUTER_API_KEY=
OPENROUTER_MODEL=
CORS_ORIGIN=
APP_ENV=development
```

The repository must contain `.env.example` with safe placeholders. Real `.env` files must be ignored by Git. Production secrets must be configured through the deployment provider's secret/environment mechanism.

Cloudflare Workers use environment bindings rather than assuming ordinary Node `process.env` behavior in the runtime. Local development may use `.env` or `.dev.vars` according to the Worker tooling.

---

# 14. Security

Security requirements are part of MVP.

### Authorization

For every protected operation the server must establish identity, role, requested resource, permitted action, and record scope.

### Input validation

Validate bodies, query parameters, path parameters, authentication data, and AI tool arguments at runtime.

### SQL injection

Use parameterized/typed database access. Request-derived strings must never be concatenated into SQL.

### XSS

User-authored content must be safely rendered. Do not inject untrusted HTML.

### CSRF

Cookie-based state-changing operations require an appropriate CSRF protection strategy or equivalent same-origin protection.

### Rate limiting

Protect login, AI, password-related operations, and other high-cost endpoints from abuse.

### Logging

Never log passwords, session cookies, API keys, or full sensitive records.

---

# 15. Privacy and data minimization

CampusOS may contain personally identifiable information. Only required fields should be collected and exposed. AI prompts must contain only data necessary to answer the request.

For example, a fee question does not require sending a student's phone number or date of birth to the LLM.

The AI provider is never the system of record.

---

# 16. Performance and reliability

The initial target is a small-to-medium college deployment within free-tier infrastructure.

Engineering targets:

- normal CRUD API requests should generally complete within 1 second under normal low load;
- list endpoints must paginate;
- queries should select only required columns;
- AI latency is allowed to be higher but must not block the rest of the application;
- provider/database failure must produce controlled errors.

Core functionality must not depend on OpenRouter. If AI is unavailable, login, students, faculty, schedules, results, fees, assignments, and other core features must continue operating.

---

# 17. Observability

Required:

- structured server logs;
- request/correlation IDs;
- authentication failure logs;
- database error logs without sensitive payloads;
- AI provider failure logs;
- audit events for privileged mutations;
- health endpoint.

Minimum operational endpoints:

```text
GET /health
GET /health/db
```

Health responses must not expose credentials or internal connection strings.

---

# 18. Testing

Testing is mandatory.

## Unit tests

Cover fee status calculation, grade calculation, timetable conflict detection, assignment date rules, authorization helpers, AI tool validation, and business services.

## Integration tests

Cover authentication, database CRUD, role authorization, student isolation, faculty scope, result publication, fee access, submissions, audit events, and AI tools.

## API tests

Cover success, invalid input, unauthenticated access, unauthorized access, missing resources, duplicates, pagination, and filters.

## Frontend tests

Cover login/logout, data retrieval, assignment submission, fee viewing, result viewing, admin CRUD, and AI error handling.

Required CI/build gates:

- typecheck passes;
- lint passes;
- tests pass;
- production build passes;
- migrations are consistent.

---

# 19. Migrations and seed data

All production schema changes must be version-controlled migrations. Do not manually alter production schema as the normal workflow. Destructive migrations require explicit approval.

Development may have deterministic seed data for example programs, subjects, users, students, schedules, exams, assignments, fees, and results. Seed data must never be required for production and must never be presented as real institutional data.

Production bootstrap must create only the required initial admin/configuration through a controlled process.

---

# 20. Repository architecture

Target structure:

```text
campusos/
├── apps/
│   ├── web/
│   │   └── src/
│   │       ├── components/
│   │       ├── layouts/
│   │       ├── pages/
│   │       ├── hooks/
│   │       ├── lib/
│   │       └── types/
│   └── api/
│       └── src/
│           ├── routes/
│           ├── middleware/
│           ├── services/
│           ├── repositories/
│           ├── auth/
│           ├── ai/
│           ├── validation/
│           └── index.ts
├── db/
│   ├── schema/
│   └── migrations/
├── scripts/
├── tests/
├── assets/
│   ├── campusos_banner.png
│   ├── campusos_brand.png
│   ├── campusos_favicon.png
│   └── campusos_logo.png
├── .env.example
├── .gitignore
├── package.json
├── pnpm-workspace.yaml
├── README.md
├── LICENSE.md
└── spec.md
```

This is the target architecture, not a requirement to create empty directories prematurely.

The repository shall use pnpm workspaces. Root commands should provide discoverable equivalents of:

```text
pnpm dev
pnpm build
pnpm test
pnpm lint
pnpm typecheck
pnpm db:generate
pnpm db:migrate
pnpm db:seed
```

---

# 21. Code quality

The codebase must be strict TypeScript, typed at boundaries, modular, and free of unexplained `any`, dead demo code, fake production data, and placeholder implementations in production paths.

Do not create abstractions merely to increase file count. Separate routes, services, repositories, authentication, and AI tooling because they have different responsibilities.

Frontend and backend should share stable domain/API types where useful, while keeping raw database models separate from public response DTOs when necessary for security and coupling.

---

# 22. Error handling

### Client errors

Validation, authentication, authorization, and missing-resource errors return appropriate 4xx responses.

### Domain errors

Examples include timetable conflict, invalid mark, duplicate registration number, invalid fee amount, and submission cutoff violations. These should have stable error codes.

### Infrastructure errors

Database/provider/platform failures return safe client messages and detailed server diagnostics.

### AI errors

Provider unavailable, rate limit, malformed response, and tool failures return a controlled AI-specific error without exposing credentials or internal prompts.

---

# 23. Deployment workflow

Target workflow:

```text
local development
      ↓
feature branch
      ↓
typecheck + lint + tests
      ↓
build
      ↓
migration review
      ↓
merge to main
      ↓
production deployment
```

Production credentials must never require editing source code.

A clean clone must be able to reproduce the development environment using documented setup instructions.

---

# 24. Production-readiness checklist

CampusOS must not be called production-ready until:

- [ ] all MVP modules are functional;
- [ ] no core feature depends on fake data;
- [ ] authentication works;
- [ ] server-side authorization is tested;
- [ ] database schema is migration-controlled;
- [ ] constraints/indexes exist;
- [ ] secrets are absent from Git;
- [ ] secure production cookies are configured;
- [ ] CSRF strategy exists;
- [ ] authentication and AI rate limiting exists;
- [ ] AI cannot execute arbitrary SQL;
- [ ] provider failures degrade gracefully;
- [ ] frontend deploys;
- [ ] Worker/API deploys;
- [ ] production DB is reachable;
- [ ] health endpoint works;
- [ ] unit/integration/API tests pass;
- [ ] typecheck/lint/build pass;
- [ ] free-tier constraints are documented.

---

# 25. End-to-end acceptance scenarios

## A. Admin creates a student

Admin logs in, creates a BCA student, API validates and persists the record, the record appears in listing, and an audit event is created.

## B. Faculty creates an assignment

Faculty logs in, sees authorized subjects, creates an assignment, publishes it, and only students in the applicable scope can see it.

## C. Student submits an assignment

Student sees a published assignment, submits content, the submission persists, cutoff rules apply, the faculty can see it, and another student cannot.

## D. Admin records a fee

Admin creates a fee obligation. The student sees the obligation and derived outstanding balance. A recorded payment changes the status correctly and creates an audit event.

## E. Student views a result

A result remains invisible while unpublished, becomes visible after publication, and is visible only to the relevant student.

## F. AI answers a database question

An authorized user asks a factual question. The server selects and executes an authorized tool, supplies minimal structured results to OpenRouter, and the final answer matches the database.

## G. AI provider fails

The AI request fails cleanly while normal CampusOS functionality continues. No secret is exposed and the failure is observable.

---

# 26. Engineering principles

1. **Database is authoritative.** Institutional facts come from PostgreSQL, not the LLM or frontend.
2. **Server is authoritative.** Authorization and business rules are enforced by the backend.
3. **AI is an interface.** It interprets requests and explains authorized results; it does not own data.
4. **Free does not mean disposable.** The application must meet real engineering standards despite free-tier infrastructure.
5. **Prefer explicit boundaries.** Keep HTTP, services, repositories, auth, and AI tooling separated.
6. **No fake completeness.** A rendered screen is not an implemented feature.
7. **Prefer boring infrastructure.** Do not add infrastructure without a concrete requirement.

---

# 27. OpenCode implementation contract

OpenCode shall treat this document as the primary specification.

Before implementing a feature:

1. identify its requirement;
2. inspect existing architecture;
3. preserve established boundaries;
4. implement data/backend requirements first when applicable;
5. implement authorization;
6. write tests;
7. integrate the frontend;
8. run typecheck, lint, tests, and build;
9. update documentation if behavior changes.

OpenCode must not:

- invent out-of-scope modules;
- use fake data to make screens appear complete;
- put secrets in source;
- expose PostgreSQL to the browser;
- give the LLM arbitrary SQL;
- bypass server authorization;
- replace persistence with in-memory arrays;
- silently switch infrastructure providers;
- replace the existing visual template without explicit instruction.

When a requirement is ambiguous, stop at the ambiguity rather than inventing institutional policy.

---

# 28. Definition of done

A feature is complete only when its data model, migration, API, authorization, business rules, tests, frontend integration, loading/empty/error states, and required audit behavior are implemented and validated against real PostgreSQL data.

A screen that merely renders successfully is not a completed feature.

---

# 29. Change control

Changes to the core technology stack, database architecture, authentication model, AI architecture, role definitions, module scope, deployment architecture, or security model require an explicit specification change before implementation.

Minor implementation details may evolve if they preserve the requirements in this document.

---

# 30. Technology baseline — LOCKED

```text
Frontend:        React + TypeScript + Vite
API runtime:     Cloudflare Workers
API framework:   Hono
Database:        PostgreSQL on Neon
DB access:       Drizzle ORM + Neon serverless driver
Authentication:  Better Auth or equivalent reviewed session-auth implementation
AI gateway:      OpenRouter
AI model:        Configurable free OpenRouter model
Package manager: pnpm
Source control:  Git / GitHub
Dev agent:       OpenCode
```

Substitutions require a documented architectural reason and an explicit specification change.

---

# 31. Infrastructure assumptions

The initial deployment is constrained by provider free tiers. At the time of this specification, Cloudflare Workers Free, Cloudflare static hosting, Neon Free PostgreSQL, and OpenRouter free model access each have published quotas/limits. These are infrastructure constraints and may change independently of CampusOS.

The codebase must therefore avoid hard-coding provider quotas into business logic and must fail gracefully when a provider quota is reached.

The architecture should remain upgradeable to paid capacity without rewriting the product.

---

# 32. Future extension points

Possible future extensions include attendance, online payments, object/file storage, email notifications, parent portal, mobile clients, richer RBAC, multi-college tenancy, analytics, real-time notifications, alternative AI providers, and private/local LLM deployment.

None of these are MVP requirements.

---

# 33. Final product definition

CampusOS is a real college management system with authenticated role-aware access, persistent PostgreSQL data, academic and administrative workflows, assignment/submission handling, fee tracking, examination/result management, institutional communication, and a database-grounded AI assistant.

It is intended to be deployed and used with real institutional data. The MVP is not considered complete until the application can perform its core workflows against real persisted data with tested authorization, migrations, error handling, and deployment configuration.

---

## Appendix A — Initial environment contract

```env
DATABASE_URL=
BETTER_AUTH_SECRET=
BETTER_AUTH_URL=http://localhost:5173
OPENROUTER_API_KEY=
OPENROUTER_MODEL=
CORS_ORIGIN=http://localhost:5173
APP_ENV=development
```

Never commit real values.

## Appendix B — API resource map

```text
/api/v1/auth
/api/v1/users
/api/v1/students
/api/v1/faculty
/api/v1/courses
/api/v1/subjects
/api/v1/timetable
/api/v1/exams
/api/v1/results
/api/v1/circulars
/api/v1/notes
/api/v1/assignments
/api/v1/submissions
/api/v1/fees
/api/v1/audit
/api/v1/ai
```

Individual endpoint payloads should be defined with the implementation and tests rather than generating a large amount of speculative boilerplate in this SRS.

## Appendix C — Infrastructure verification

The stack baseline was checked against current official provider documentation on 2026-10-25. Provider quotas and product capabilities must be rechecked before deployment if the specification is materially older.
