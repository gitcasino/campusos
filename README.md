# CampusOS

[![License](https://img.shields.io/badge/license-proprietary-lightgrey)](./LICENSE.md)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=white)](https://vite.dev/)
[![Vercel](https://img.shields.io/badge/Vercel-000000?logo=vercel&logoColor=white)](https://vercel.com/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Neon](https://img.shields.io/badge/Neon-00E599?logo=neon&logoColor=black)](https://neon.tech)
[![pnpm](https://img.shields.io/badge/pnpm-F69220?logo=pnpm&logoColor=white)](https://pnpm.io/)

## Introduction

CampusOS is a student-focused college management system. The current product is **student-facing**: students register, log in, and manage their academic life from one place. Admin and faculty tooling exists only to maintain the data students see.

Full requirements live in [spec.md](./spec.md).

## Features

- **Registration and login** — student sign-up with email/password sessions
- **Dashboard** — fees, recent results, and campus activity at a glance
- **Timetable** — weekly class schedule for the student's cohort
- **Exams** — published date sheet and venues
- **Results** — published marks with grades per subject
- **Notes** — subject study material published by faculty
- **Assignments** — coursework with due dates
- **Submissions** — submit work, receive marks and feedback, get returned items
- **Fees** — fee records with amounts, due dates, and payment status
- **Circulars** — campus notices
- **Profile management** — view and update personal details
- **Session management** — active sessions list with per-session revocation
- **Navbar search** — global search across the student's content
- **AI assistant** *(optional)* — grounded Q&A via OpenRouter when configured

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React, TypeScript, Vite |
| Hosting | Vercel (Vite frontend + Hono API services) |
| Local API dev | Wrangler (Cloudflare Workers runtime) |
| Data | Drizzle ORM + Neon PostgreSQL |
| Auth | Better Auth |
| AI (optional) | OpenRouter |
| Tooling | pnpm workspaces |

## Project Structure

```text
campusos/
├── apps/
│   ├── web/          # React + Vite frontend (Vercel service: frontend)
│   └── api/          # Hono API (Vercel service: backend)
├── db/               # Drizzle schema, migrations, seed
├── vercel.json       # Vercel Services routing (frontend + backend)
├── spec.md           # Software Requirements Specification
├── LICENSE.md        # Proprietary license
└── .env.example      # Environment template
```

## Prerequisites

- **Node.js** 20 or newer (`engines.node >= 20`)
- **pnpm** 9 (pinned via `packageManager`)
- **Git**
- A **PostgreSQL** database (Neon recommended — free tier works)

## Quick Start

Clone the repository:

```bash
git clone https://github.com/gitcasino/campusos.git
cd campusos
```

Install dependencies:

```bash
pnpm install
```

Create your environment file (see [Environment configuration](#environment-configuration)):

```bash
cp .env.example .env
```

Fill in `.env` with your database URL and secrets, then prepare the database:

```bash
pnpm db:migrate
pnpm db:seed
```

Start the app:

```bash
pnpm dev
```

```bash
pnpm --filter api dev
```

Open http://localhost:5173 and log in with a seeded account (see [Database setup](#database-setup)).

## Environment Configuration

Start from the template:

```bash
cp .env.example .env
```

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | Yes | PostgreSQL connection string (Neon) |
| `DATABASE_URL_UNPOOLED` | No | Direct endpoint for drizzle-kit migrations |
| `BETTER_AUTH_SECRET` | Yes | Session secret, 32+ characters |
| `BETTER_AUTH_URL` | Yes | Frontend URL, e.g. `http://localhost:5173`; production requires HTTPS |
| `CORS_ORIGIN` | Yes | Allowed frontend origin |
| `APP_ENV` | Yes | `development` or `production` |
| `HEALTH_DIAGNOSTICS_TOKEN` | No | Bearer token enabling `/health/db/details`; unset disables detailed diagnostics |
| `OPENROUTER_API_KEY` | No | Enables the optional AI assistant |
| `OPENROUTER_MODEL` | No | e.g. `google/gemini-2.5-flash-lite` (must support native tool calling) |

Never commit real secrets — `.env` is git-ignored.

## Database Setup

Apply migrations:

```bash
pnpm db:migrate
```

Seed deterministic development data (idempotent — safe to run repeatedly; a no-op once seeded):

```bash
pnpm db:seed
```

Re-seed from scratch with a destructive reset:

```bash
SEED_RESET=1 pnpm db:seed
```

**Warning:** `SEED_RESET=1` truncates all application tables and re-seeds. It is **development-only** and is refused when `APP_ENV=production`. Never run it against production data.

Seeded demo accounts (development only), password `CampusDemo#2026`:

| Role | Email |
|---|---|
| Student | `aarav.sharma@campusdemo.edu` |
| Faculty | `rajat.kulkarni@campusdemo.edu` |
| Admin | `admin@campusdemo.edu` |

Inspect the database with Drizzle Studio:

```bash
pnpm db:studio
```

When schema changes, generate a migration first:

```bash
pnpm db:generate
```

## Development

The web app and API run in separate terminals.

Terminal 1 — frontend at http://localhost:5173:

```bash
pnpm dev
```

Terminal 2 — API at http://localhost:8787:

```bash
pnpm --filter api dev
```

Vite proxies `/api` to the API server, so the browser only needs the web URL.

Quality checks:

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

## Production / Deployment

Architecture:

```text
React + Vite
→ Vercel (frontend service, SPA)
→ Vercel Functions + Hono (backend service)
→ Neon PostgreSQL
```

- **Routing**: the root [`vercel.json`](./vercel.json) defines two Vercel Services — `frontend` (`apps/web`) and `backend` (`apps/api`) — and routes `/api/*` and `/health*` to the backend, everything else to the frontend SPA.
- **API build**: Vercel's zero-config Hono detection compiles `apps/api/src/index.ts`; there is intentionally no API build script. Local API development uses `pnpm dev:api` (Wrangler).
- **Database**: Neon — pooled URL at runtime, unpooled URL for migrations. Apply `db/migrations/0002_breezy_the_enforcers.sql` before deploying rate-limiting changes.
- **Rate limiting**: production uses the shared Neon `rate_limit_counter` table (no extra provider or environment variable) so all serverless instances enforce one bucket. Client identity comes only from the topology-owned header: `X-Vercel-Forwarded-For` on Vercel or `CF-Connecting-IP` under local Wrangler. `X-Real-IP` and client-supplied `X-Forwarded-For` are ignored; a request without a trusted identity fails closed with `RATE_LIMIT_UNAVAILABLE`.
- **Counter retention**: Vercel Cron calls the secret-protected `/api/v1/internal/rate-limit-cleanup` endpoint daily. Each run removes expired counters in bounded batches of `1000` (up to `10` batches per run) using the existing `rate_limit_counter_reset_at_idx` index. A cleanup failure does not disable rate limiting or affect authentication correctness.

```sql
DELETE FROM "rate_limit_counter"
WHERE "key" IN (
  SELECT "key"
  FROM "rate_limit_counter"
  WHERE "reset_at" <= now()
  ORDER BY "reset_at" ASC
  LIMIT 1000
)
RETURNING "key";
```

- **Environment**: set `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `CORS_ORIGIN`, `APP_ENV=production`, `CRON_SECRET`, and optionally `OPENROUTER_API_KEY` / `OPENROUTER_MODEL` in the Vercel project environment. `BETTER_AUTH_URL` must be an HTTPS URL in production; the API rejects HTTP at runtime. Never commit secrets.
- **Auth**: Better Auth sessions handled server-side; trusted origins come from `CORS_ORIGIN` and `BETTER_AUTH_URL`. Localhost origins are trusted only outside production; production HTTPS is enforced for `BETTER_AUTH_URL`.
- **Health**: `/health` is a minimal liveness probe and `/health/db` a minimal readiness probe. Detailed database diagnostics are enabled only when `HEALTH_DIAGNOSTICS_TOKEN` is set and require `Authorization: Bearer <token>` at `/health/db/details`.
- **Headers**: the Vercel `frontend` service enforces CSP, HSTS, framing, MIME, referrer, permissions and cross-origin policies. The CSP permits only same-origin scripts/connections plus the configured Google Fonts origins.
- **AI**: optional OpenRouter key; the product works without it (the assistant returns a controlled `AI_UNAVAILABLE` state).
- **CI**: `.github/workflows/ci.yml` runs typecheck, lint, tests, the web build, a production dependency audit, and a Gitleaks history scan on pushes and pull requests.
- **Pre-deploy**: apply `db/migrations/0002_breezy_the_enforcers.sql`; set an HTTPS `BETTER_AUTH_URL`; after deployment, confirm `/health` and `/health/db`, and verify Vercel supplies `X-Vercel-Forwarded-For` to rate-limited endpoints. The API ignores `X-Real-IP` and client-supplied `X-Forwarded-For`, and fails closed without a trusted client identity. Set `HEALTH_DIAGNOSTICS_TOKEN` only if operator diagnostics are needed.
- **Pre-deploy follow-up**: set `CRON_SECRET`, deploy the Vercel Cron entry, and confirm the scheduled cleanup runs. The endpoint returns `404` when `CRON_SECRET` is unset and requires `Authorization: Bearer <CRON_SECRET>`.

## License

CampusOS is proprietary software, © 2026 Rahul Krishna R. All rights reserved. See [LICENSE.md](./LICENSE.md).
