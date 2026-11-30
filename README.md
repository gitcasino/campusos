# CampusOS

[![License](https://img.shields.io/badge/license-proprietary-lightgrey)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=white)](https://vite.dev/)
[![Vercel](https://img.shields.io/badge/Vercel-000000?logo=vercel&logoColor=white)](https://vercel.com/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Neon](https://img.shields.io/badge/Neon-00E599?logo=neon&logoColor=black)](https://neon.tech)
[![pnpm](https://img.shields.io/badge/pnpm-F69220?logo=pnpm&logoColor=white)](https://pnpm.io/)

## Introduction

CampusOS is a full-stack college management system for administrators, faculty,
and students. Each role signs in to a shared application with a role-specific
dashboard, navigation, and permissions. Students can manage their own academic
records and submissions; faculty can manage teaching content and grades for
assigned subjects; administrators can manage institutional data, reports, and
the audit trail.

All records are stored in PostgreSQL, authorization is enforced by the API, and
the frontend never receives database or provider credentials. The engineering
requirements and current system contract live in [spec.md](./spec.md).

## Features

### Shared

- **Authentication** — email/password login, logout, 7-day server-side
  sessions, password changes, and per-session revocation
- **Role-aware dashboards** — institutional metrics for admins, teaching scope
  and pending work for faculty, fees and results for students
- **Global search** — role-scoped results for students, faculty, programs,
  subjects, assignments, notes, and circulars
- **Profile and settings** — personal details, password, and active sessions
- **Campus Assistant** *(optional)* — read-only, role-scoped answers grounded in
  authorized CampusOS data
- **Responsive interface** — desktop, tablet, and mobile layouts

### Students

- Manually provisioned account with a matching student profile; no public signup
- Personal timetable, published exam schedule, results, notes, assignments,
  submissions, circulars, and fee ledger
- Assignment submission with server-enforced due dates, marks, and feedback
- Program, semester, registration number, and enrollment details

### Faculty

- Student and faculty directories
- Notes, assignments, and results limited to assigned subjects
- Submission review and grading for assigned subjects
- Today's classes, pending grading, draft results, and upcoming deadlines

### Administrators

- Student and faculty record management (edit and archive students)
- Programs, subjects, subject offerings, and faculty-subject assignments
- Timetable and exam scheduling with conflict detection and publication states
- Circular publishing, fee ledger management, institutional reports, and audit
  history
- All privileged changes are audited

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 18, TypeScript, Vite, React Router |
| API | Hono, TypeScript, Zod |
| Local API runtime | Wrangler / Cloudflare Workers |
| Production API | Vercel Functions |
| Database | PostgreSQL on Neon |
| ORM | Drizzle ORM + Neon serverless driver |
| Authentication | Better Auth with database-backed sessions |
| AI (optional) | OpenRouter with native tool calling |
| Testing | Vitest |
| Tooling | pnpm workspaces |

## Project Structure

```text
campusos/
├── apps/
│   ├── web/          # React + Vite frontend
│   └── api/          # Hono API (Vercel Functions / local Wrangler)
├── db/               # Drizzle schema, migrations, and development seed
├── assets/           # CampusOS brand assets
├── .github/          # CI and secret-scanning workflow
├── vercel.json       # Vercel services, routing, headers, and cron
├── spec.md           # Software requirements specification
├── LICENSE           # Proprietary license
└── .env.example      # Environment template
```

## Prerequisites

- **Node.js** 20 or newer
- **pnpm** 9 (pinned in `package.json`)
- **Git**
- A **PostgreSQL** database reachable over the Neon serverless driver
  (Neon recommended)

## Quick Start

Clone the repository and install dependencies:

```bash
git clone https://github.com/gitcasino/campusos.git
cd campusos
pnpm install
```

Create the environment file and fill in the required values:

```bash
cp .env.example .env
```

Prepare the database. Accounts, credentials, and matching student/faculty
profiles must be inserted manually into PostgreSQL before seeding academic demo
data:

```bash
pnpm db:migrate
pnpm db:seed
```

Start the API in one terminal and the web app in another:

```bash
pnpm dev:api
```

```bash
pnpm dev
```

Open http://localhost:5173 and sign in with a manually provisioned account.
Vite proxies `/api` to the local API at http://localhost:8787.

## Environment Configuration

Start from the template:

```bash
cp .env.example .env
```

| Variable | Required | Description |
|---|---|---|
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

Never commit real secrets. `.env` is git-ignored.

## Database Setup

Apply migrations:

```bash
pnpm db:migrate
```

Seed deterministic academic development data:

```bash
pnpm db:seed
```

The seed does not create users, credentials, or student/faculty profiles.
Provision those manually in PostgreSQL first, using the deterministic IDs
produced by the seed's `uid()`, `profileStudentId()`, and `profileFacultyId()`
helpers so academic rows can reference them. The seed is idempotent and safe to
re-run. To rebuild the academic dataset from scratch:

```bash
SEED_RESET=1 pnpm db:seed
```

**Warning:** `SEED_RESET=1` truncates seeded academic tables only; identity,
credential, and profile tables are never truncated. Both normal and reset
seeding are refused when `APP_ENV` or `NODE_ENV` is `production`. Never run it
against production data.

Inspect the database with Drizzle Studio:

```bash
pnpm db:studio
```

After changing the schema, generate and apply a migration:

```bash
pnpm db:generate
pnpm db:migrate
```

## Development

Run the frontend and API in separate terminals:

```bash
pnpm dev       # Vite at http://localhost:5173
pnpm dev:api   # Hono under Wrangler at http://localhost:8787
```

Quality checks:

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build:api
pnpm build:web
pnpm build:parity
```

The API and web app both use Vitest. Deployment-parity unit tests use isolated
fixtures, so `pnpm test` does not require a local `.wrangler` directory. Run
`pnpm build:api` before `pnpm build:parity` so the validator inspects the real
Worker artifact. CI runs those commands in the same order, followed by the
production dependency audit and Gitleaks history scan.

## Production / Deployment

Architecture:

```text
React + Vite
→ Vercel frontend service (SPA)
→ Vercel Functions + Hono (backend service)
→ Neon PostgreSQL
```

- **Routing** — [`vercel.json`](./vercel.json) defines two Vercel services:
  `frontend` (`apps/web`) and `backend` (`apps/api`). `/api/*` and `/health*`
  route to the backend; all other paths serve the frontend SPA.
- **API build** — Vercel's zero-config Hono detection compiles
  `apps/api/src/index.ts`. The API `build` script is a local Wrangler dry-run
  (`wrangler deploy --dry-run --outdir ../../.wrangler/build`), not the Vercel
  build command.
- **Database** — use the pooled Neon URL for the API and the direct/unpooled URL
  for migrations. Apply all migrations (`0000` through `0003`) before deploying
  the current code.
- **Runbook and gates** — see the [deployment and rollback runbook](./docs/operations/deployment-and-rollback.md),
  [migration validation](./docs/operations/database-migrations.md),
  [deployment build parity](./docs/operations/deployment-build-parity.md), and
  [browser E2E safety](./docs/operations/e2e-testing.md). CI keeps the `checks`
  and `security` jobs in [`.github/workflows/ci.yml`](./.github/workflows/ci.yml);
  there are no deploy steps in the repository.
- **Environment** — set `DATABASE_URL`, `DATABASE_URL_UNPOOLED`,
  `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `CORS_ORIGIN`,
  `APP_ENV=production`, and `CRON_SECRET` in the Vercel project. Optionally set
  `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` to enable the assistant. The API
  rejects a non-HTTPS `BETTER_AUTH_URL` in production.
- **Rate limiting** — sensitive auth endpoints and the AI assistant use shared
  PostgreSQL counters, so all serverless instances enforce the same bucket.
  Client identity comes only from `X-Vercel-Forwarded-For` on Vercel or
  `CF-Connecting-IP` under local Wrangler. Missing trusted identity or an
  unavailable counter store fails closed with `RATE_LIMIT_UNAVAILABLE`.
- **Cleanup** — a daily Vercel Cron calls
  `/api/v1/internal/rate-limit-cleanup` with
  `Authorization: Bearer <CRON_SECRET>`. It removes expired counters in bounded
  batches without affecting request handling. The endpoint returns `404` when
  `CRON_SECRET` is unset.
- **Health** — `/health` is a liveness probe and `/health/db` is a readiness
  probe. `/health/db/details` requires
  `Authorization: Bearer <HEALTH_DIAGNOSTICS_TOKEN>` and is disabled when the
  token is unset. All three responses use `Cache-Control: no-store` and keep
  their existing JSON contracts.

### Health and observability

Every API response carries a server-generated `X-Request-Id` (UUID v4). An
inbound `X-Request-Id` header is ignored. Include that value in support reports
so operators can correlate one request across structured logs.

Each request emits one structured `request.completed` JSON log with `requestId`,
`method`, low-cardinality `route`, `status`, `outcome`, `durationMs`,
`deadlineMs`, `deadlineUtilization`, optional `errorCode`, `aborted`, and
per-isolate `activeRequests`/`peakActiveRequests`. The log never includes query
strings, headers, cookies, tokens, bodies, user IDs, or database URLs. For
signals, alert guidance, and incident procedure, see
[Monitoring and incident response](./docs/operations/monitoring-and-incident-response.md).
Log drains and alert delivery are external provider prerequisites.

- **Headers** — the Vercel frontend service enforces CSP, HSTS, framing, MIME,
  referrer, permissions, and cross-origin policies. The CSP permits only
  same-origin scripts/connections plus the configured Google Fonts origins.
- **AI** — optional. Without an OpenRouter key the core application remains
  fully functional and the assistant returns a controlled `AI_UNAVAILABLE`
  state.
- **Post-deploy checks** — confirm `/health` and `/health/db`; verify Vercel
  supplies `X-Vercel-Forwarded-For` to rate-limited endpoints; confirm the
  scheduled cleanup runs; and test login, a role-restricted page, and one
  privileged mutation.

## License

CampusOS is proprietary software, © 2026 Rahul Krishna R. All rights reserved.
See [LICENSE](./LICENSE).
