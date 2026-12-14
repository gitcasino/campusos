# CampusOS

[![License](https://img.shields.io/badge/license-evaluation--only-lightgrey)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=white)](https://vite.dev/)
[![Vercel](https://img.shields.io/badge/Vercel-000000?logo=vercel&logoColor=white)](https://vercel.com/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Neon](https://img.shields.io/badge/Neon-00E599?logo=neon&logoColor=black)](https://neon.tech)
[![pnpm](https://img.shields.io/badge/pnpm-F69220?logo=pnpm&logoColor=white)](https://pnpm.io/)

## About this project

CampusOS is a full-stack college management system that brings student, faculty, and administrative academic workflows into one application.
It provides role-specific dashboards and permissions, with PostgreSQL as the persistent data layer.
I designed and developed the application across its frontend, backend API, database schema, authentication, authorization, and testing.
My work includes API validation, database operations, role-based access control, audit logging, and deployment configuration.
The hardest engineering problem I tackled was maintaining data integrity across related database writes, especially when business records and audit events must remain consistent.
The backend uses Hono, TypeScript, and Zod, with server-side authorization and database-backed sessions.
The application is deployed on Vercel, with PostgreSQL hosted on Neon.
I used ChatGPT and OpenCode as development-assistance tools; technical decisions, integration, and project ownership remain mine.
Next, I would improve automated browser-level coverage and expand observability around API and database operations.

**Live application:** https://campusos67.vercel.app/

## Demo Credentials

Use these accounts to evaluate the three role-specific workflows in the live
application:

| Role | Email | Password |
| --- | --- | --- |
| Administrator | `admin@campusdemo.edu` | `CampusDemo#2026` |
| Faculty | `faculty@campusdemo.edu` | `CampusDemo#2026` |
| Student | `student@campusdemo.edu` | `CampusDemo#2026` |

These are evaluation accounts. Do not reuse their passwords for personal or
unrelated services.


## 1. Introduction

CampusOS is a full-stack college management system for administrators, faculty,
and students. Each role signs in to one application with a role-specific
dashboard, navigation, and permission boundary. Students work with their own
academic records and submissions; faculty manage teaching content and grading
for assigned subjects; administrators manage institutional data, reports, and
the audit trail.

Records are stored in PostgreSQL, authorization is enforced by the API, and
database/provider credentials remain server-side. Operational runbooks and
verification evidence are available in [docs/operations](./docs/operations).

## 2. Features

### Shared

- Email/password login, logout, seven-day database-backed sessions, password
  changes, and per-session revocation
- Role-aware dashboards for institutional metrics, teaching workload, and
  student records
- Role-scoped global search across students, faculty, programs, subjects,
  assignments, notes, and circulars
- Profile and settings pages for personal details, passwords, and active
  sessions
- Optional read-only Campus Assistant grounded in authorized application data
- Responsive desktop, tablet, and mobile layouts

### Students

- Manually provisioned account with a matching student profile; no public
  signup
- Personal timetable, published exams, results, notes, assignments,
  submissions, circulars, and fee ledger
- Text assignment submissions with server-enforced due handling, marks, and
  feedback
- Program, semester, registration number, and enrollment details

### Faculty

- Student and faculty directories
- Notes, assignments, and results limited to assigned subjects
- Submission review and grading for assigned subjects
- Today's classes, pending grading, draft results, and upcoming deadlines

### Administrators

- Student and faculty record management, including student archival
- Programs, subjects, subject offerings, and faculty-subject assignments
- Timetable and exam scheduling with conflict detection and publication states
- Circular publishing, fee-ledger management, institutional reports, and audit
  history
- Administrative session listing and revocation

## 3. Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, React Router |
| API | Hono, TypeScript, Zod |
| Local API runtime | Wrangler / Cloudflare Workers-compatible runtime |
| Production API | Vercel Functions |
| Database | PostgreSQL on Neon |
| ORM and driver | Drizzle ORM with the Neon serverless driver |
| Authentication | Better Auth with database-backed sessions |
| AI (optional) | OpenRouter with native tool calling |
| Unit/component tests | Vitest |
| Browser E2E | Playwright with Chromium |
| Tooling | pnpm workspaces |

## 4. Backend API Example

The course-creation endpoint demonstrates request validation, server-side
authorization, persistence, and audit logging.

**Endpoint:** `POST /api/v1/academic/courses`

**Access control:** Administrator-only. The API checks the authenticated
user's role on the server; frontend route restrictions are not an authorization
boundary.

**Example request**

The following illustrates the HTTP request body. It must be sent by an
authenticated administrator; the server validates the session and role.

```http
POST /api/v1/academic/courses
Content-Type: application/json

{
  "code": "BCA",
  "name": "Bachelor of Computer Applications",
  "description": "Undergraduate computer applications programme",
  "durationSemesters": 6,
  "isActive": true
}
```

**Validation rules**

- `code`: required string, 1–32 characters
- `name`: required string, 1–160 characters
- `description`: optional string, maximum 2,000 characters
- `durationSemesters`: required integer, between 1 and 20
- `isActive`: optional boolean

**Successful response:** HTTP `201 Created`

```json
{
  "course": {
    "id": "<generated-uuid>",
    "code": "BCA",
    "name": "Bachelor of Computer Applications",
    "description": "Undergraduate computer applications programme",
    "durationSemesters": 6,
    "isActive": true
  }
}
```

The identifier is generated by the application. Invalid request data is
rejected with HTTP `400`, and a non-administrator receives HTTP `403`. The
repository writes the course and its audit event together using an atomic
database batch.

## 5. Project Structure

```text
campusos/
├── apps/
│   ├── web/          # React + Vite frontend
│   ├── api/          # Hono API (Vercel Functions; local Wrangler runtime)
│   └── e2e/          # Playwright browser tests against a loopback stack
├── db/               # Drizzle schema, migrations, validation, and dev seed
├── docs/operations/  # Operational runbooks and verification evidence
├── scripts/          # Deployment build-parity validator
├── assets/           # CampusOS brand assets
├── .github/workflows # CI checks and security workflow
├── vercel.json       # Vercel services, routing, headers, and cron
├── LICENSE           # Evaluation licence
└── .env.example      # Environment template
```

## 6. Prerequisites

- Node.js 22.13.0 or newer, as pinned by the root `engines` field
- pnpm 9.0.0, as pinned by the root `packageManager` field
- Git
- A PostgreSQL database reachable through the Neon serverless driver (Neon is
  recommended)
- Chromium for local browser E2E execution

## 7. Quick Start

Clone the repository and install dependencies:

```bash
git clone https://github.com/gitcasino/campusos-submission.git
cd campusos-submission
pnpm install
```

Create the environment file and fill in the required values:

```bash
cp .env.example .env
```

Apply migrations, provision the initial identity and profile rows manually in
PostgreSQL, then seed development academic data:

```bash
pnpm db:migrate
pnpm db:seed
```

Start the API and web app in separate terminals:

```bash
pnpm dev:api
```

```bash
pnpm dev
```

Open `http://localhost:5173` and sign in with a manually provisioned account.
Vite proxies `/api` to the local API at `http://localhost:8787`.

## 8. Environment Configuration

Start from `.env.example`:

```bash
cp .env.example .env
```

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL/Neon connection string used by the running API |
| `DATABASE_URL_UNPOOLED` | No | Direct endpoint used by drizzle-kit when set; otherwise `DATABASE_URL` is used |
| `BETTER_AUTH_SECRET` | Yes | Session secret, at least 32 characters |
| `BETTER_AUTH_URL` | Yes | Public application URL; must be HTTPS in production |
| `CORS_ORIGIN` | Yes | Allowed frontend origin |
| `APP_ENV` | Yes | `development` or `production` |
| `CRON_SECRET` | Production | Bearer secret for the Vercel Cron rate-limit cleanup endpoint |
| `HEALTH_DIAGNOSTICS_TOKEN` | No | Bearer token enabling `/health/db/details`; unset disables detailed diagnostics |
| `OPENROUTER_API_KEY` | No | Enables the AI assistant |
| `OPENROUTER_MODEL` | No | OpenRouter model that supports native tool calling |

Never commit real secrets or connection strings. `.env` is git-ignored.

## 9. Database Setup

Apply migrations:

```bash
pnpm db:migrate
```

The current migration set is `0000` through `0003`. Do not edit applied
migrations. After a schema change, generate and apply a new migration:

```bash
pnpm db:generate
pnpm db:migrate
```

Seed deterministic academic development data:

```bash
pnpm db:seed
```

The seed does not create users, credentials, sessions, or student/faculty
profiles. Provision those manually in PostgreSQL first, using the deterministic
`uid()`, `profileStudentId()`, and `profileFacultyId()` helpers in
`db/scripts/seed.ts` so academic rows can reference the correct IDs. The seed
is idempotent and safe to re-run.

To rebuild the development dataset:

```bash
SEED_RESET=1 pnpm db:seed
```

`SEED_RESET=1` truncates seeded academic tables and development audit events
only; identity, credential, and profile tables are never truncated. All seeding
is refused when `APP_ENV`, `NODE_ENV`, or `VERCEL_ENV` is `production`. Never run
it against production data. There is no in-repository backup or restore script;
see [database backup and recovery](./docs/operations/database-backup-recovery.md).

Inspect the database with Drizzle Studio:

```bash
pnpm db:studio
```

## 10. Development

Run the frontend and API in separate terminals:

```bash
pnpm dev       # Vite at http://localhost:5173
pnpm dev:api   # Hono under Wrangler at http://localhost:8787
```

The API route groups are under `/api/v1`, with health probes at `/health`,
`/health/db`, and token-protected `/health/db/details`. Frontend route guards
are usability aids; the API remains authoritative.

## 11. Testing and Quality

Use Node 22.13.0 and pnpm 9 for all checks. For an isolated toolchain, invoke
them through:

```bash
npx -y -p node@22.13.0 -p pnpm@9.0.0 pnpm <command>
```

Run the repository gates:

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm --filter @campusos/api test:integration
pnpm db:validate:migrations:static
pnpm build:api
pnpm build:web
pnpm build:parity
pnpm test:e2e
```

Run `pnpm build:api` before `pnpm build:parity` so the validator can inspect the
real Worker artifact. `pnpm test` uses isolated parity fixtures and does not
require a local `.wrangler` directory.

Migration validation against a disposable local database requires
`CAMPUSOS_TEST_POSTGRES_URL`. Browser E2E always targets a loopback
Vite/Wrangler stack, truncates a disposable database, and never targets a
deployed URL. See [E2E safety](./docs/operations/e2e-testing.md).

CI runs the same gates on pushes to `main` and pull requests, plus a production
dependency audit and Gitleaks history scan. The `checks` and `security` job
names are part of the required integration contract.

## 12. Production / Deployment

Architecture:

```text
React + Vite
→ Vercel frontend service (SPA)
→ Vercel Functions + Hono (backend service)
→ Neon PostgreSQL
→ OpenRouter (optional)
```

- **Routing** — [`vercel.json`](./vercel.json) defines two Vercel services:
  `frontend` (`apps/web`) and `backend` (`apps/api`). `/api` and `/health`
  routes go to the backend; all other paths serve the frontend SPA.
- **API build** — Vercel's zero-config Hono detection compiles
  `apps/api/src/index.ts`. The local `pnpm build:api` script is a Wrangler
  dry-run, not the Vercel build command.
- **Database** — use the pooled Neon URL for the API and the direct/unpooled URL
  for migrations. Apply migrations `0000` through `0003` through the approved
  operator path. No CI job, application startup path, or repository script
  migrates production.
- **Environment** — set `DATABASE_URL`, `DATABASE_URL_UNPOOLED`,
  `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `CORS_ORIGIN`, `APP_ENV=production`,
  and `CRON_SECRET` in the deployment provider. Optionally set
  `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` to enable the assistant. The API
  rejects a non-HTTPS `BETTER_AUTH_URL` in production.
- **Rate limiting** — sensitive auth endpoints and the AI assistant use shared
  PostgreSQL counters. Client identity comes only from
  `X-Vercel-Forwarded-For` on Vercel or `CF-Connecting-IP` under local Wrangler.
  Missing trusted identity or an unavailable counter store fails closed with
  `RATE_LIMIT_UNAVAILABLE`.
- **Cleanup** — a daily Vercel Cron calls
  `/api/v1/internal/rate-limit-cleanup` with
  `Authorization: Bearer <CRON_SECRET>` and removes expired counters in bounded
  batches. The endpoint returns `404` when `CRON_SECRET` is unset.
- **Health** — `/health` is a liveness probe and `/health/db` is a readiness
  probe. `/health/db/details` requires
  `Authorization: Bearer <HEALTH_DIAGNOSTICS_TOKEN>` and is disabled when the
  token is unset. All three responses use `Cache-Control: no-store`.
- **Headers** — the Vercel frontend service enforces CSP, HSTS, framing, MIME,
  referrer, permissions, and cross-origin policies.
- **AI** — optional. Without an OpenRouter key the core application remains
  functional and the assistant returns a controlled `AI_UNAVAILABLE` state.
- **Runbooks** — see [deployment and rollback](./docs/operations/deployment-and-rollback.md),
  [migration validation](./docs/operations/database-migrations.md),
  [deployment build parity](./docs/operations/deployment-build-parity.md),
  [monitoring and incident response](./docs/operations/monitoring-and-incident-response.md),
  and [production readiness status](./docs/operations/production-readiness-status.md).

Every API response carries a server-generated `X-Request-Id` (UUID v4); inbound
values are ignored. Include that value in support reports. Structured request
logs never include query strings, headers, cookies, tokens, bodies, user IDs, or
database URLs. Log drains, alert rules, alert delivery, Neon backup/PITR,
isolated restore drills, and hosted smoke/browser QA are external provider
prerequisites and are not claimed as verified by this repository.

## 13. AI Tool Disclosure

The following AI tools were used during development:

| Tool | Purpose |
| --- | --- |
| ChatGPT (OpenAI) | Technical planning, architecture discussions, debugging assistance, code review, and documentation refinement |
| OpenCode | AI-assisted implementation workflows, code changes, and development assistance |
| Other AI tools | None |

The project was developed and integrated by the repository owner. AI tools
were used as development assistance; responsibility for technical decisions,
integration, testing, and the submitted work remains with the developer.

## 14. License

CampusOS is proprietary software, © 2026 Rahul Krishna R. All rights reserved.
This public repository is provided for evaluation under the terms in
[LICENSE](./LICENSE). Third-party dependencies and assets remain subject to
their respective licences.
