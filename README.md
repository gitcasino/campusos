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
| `BETTER_AUTH_URL` | Yes | Frontend URL, e.g. `http://localhost:5173` |
| `CORS_ORIGIN` | Yes | Allowed frontend origin |
| `APP_ENV` | Yes | `development` or `production` |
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
- **Database**: Neon — pooled URL at runtime, unpooled URL for migrations.
- **Environment**: set `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `CORS_ORIGIN`, `APP_ENV=production`, and optionally `OPENROUTER_API_KEY` / `OPENROUTER_MODEL` in the Vercel project environment. Never commit secrets.
- **Auth**: Better Auth sessions handled server-side; trusted origins come from `CORS_ORIGIN` and `BETTER_AUTH_URL`.
- **AI**: optional OpenRouter key; the product works without it (the assistant returns a controlled `AI_UNAVAILABLE` state).
- **CI**: `.github/workflows/ci.yml` runs typecheck, lint, tests, and the web build on pushes and pull requests.

## License

CampusOS is proprietary software, © 2026 Rahul Krishna R. All rights reserved. See [LICENSE.md](./LICENSE.md).
