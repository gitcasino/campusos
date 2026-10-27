# CampusOS

College Management System — React + TypeScript + Vite frontend, Hono + Cloudflare Workers API, PostgreSQL (Neon) with Drizzle ORM.

## Stack

- **Frontend**: React 18 + TypeScript + Vite
- **API**: Hono + TypeScript on Cloudflare Workers
- **Database**: PostgreSQL on Neon with Drizzle ORM
- **Auth**: Better Auth (email/password, server-side sessions)
- **AI**: OpenRouter gateway (configurable model)
- **Package Manager**: pnpm workspaces

## Repository Structure

```
campusos/
├── apps/
│   ├── web/          # React + Vite frontend
│   └── api/          # Hono + Cloudflare Workers API
├── db/               # Drizzle schema, migrations, tooling
├── assets/           # Brand assets (preserved)
├── spec.md           # Software Requirements Specification
├── package.json      # Root workspace config
├── pnpm-workspace.yaml
├── .env.example      # Environment template
└── .gitignore
```

## Quick Start

### Prerequisites

- Node.js 20+
- pnpm 9+
- Neon PostgreSQL database (or local PostgreSQL)
- OpenRouter API key (optional, for AI features)

### Installation

```bash
# Install all workspace dependencies
pnpm install

# Copy environment template
cp .env.example .env

# Edit .env with your values
# Required: DATABASE_URL, BETTER_AUTH_SECRET, BETTER_AUTH_URL
# Optional: OPENROUTER_API_KEY, OPENROUTER_MODEL
```

### Development

```bash
# Start web dev server (http://localhost:5173)
pnpm dev

# Start API dev server (http://localhost:8787)
pnpm dev:api

# Run both (requires two terminals)
```

### Database

```bash
# Generate migrations from schema changes
pnpm db:generate

# Apply migrations to database
pnpm db:migrate

# Open Drizzle Studio (GUI for database)
pnpm db:studio

# Seed deterministic development data (spec.md §19 — demo data only,
# never real institutional data; idempotent). Re-seed from scratch with:
#   SEED_RESET=1 pnpm db:seed   (development reset; refused in production)
pnpm db:seed

# Seeded demo accounts (development only):
#   admin:   admin@campusdemo.edu
#   faculty: rajat.kulkarni@campusdemo.edu
#   student: aarav.sharma@campusdemo.edu
# Password for ALL seeded accounts: CampusDemo#2026
```

### Building

```bash
# Build all packages
pnpm build

# Build web only
pnpm build:web

# Build API only
pnpm build:api
```

### Code Quality

```bash
# TypeScript type checking
pnpm typecheck

# Linting
pnpm lint

# Tests
pnpm test
```

## Environment Variables

| Variable | Description | Required |
|----------|-------------|----------|
| `DATABASE_URL` | Neon PostgreSQL connection string | Yes |
| `BETTER_AUTH_SECRET` | Auth session secret (32+ chars) | Yes |
| `BETTER_AUTH_URL` | Frontend URL for auth callbacks | Yes |
| `OPENROUTER_API_KEY` | OpenRouter API key | No (AI features) |
| `OPENROUTER_MODEL` | Model identifier (e.g., `openrouter/auto`) | No |
| `CORS_ORIGIN` | Frontend origin for CORS | Yes |
| `APP_ENV` | Environment (`development`/`production`) | Yes |

## API Endpoints (v1)

All endpoints are session-authenticated (better-auth cookie) and role-scoped
server-side (`admin` / `faculty` / `student`). Students always get
own-record-only reads; faculty get write access limited to their assigned
subjects; admins manage full CRUD. Every mutating action writes an audit
event.

```
/health                                — app health (no session)
/health/db                             — live `select 1` probe (no session)
/api/v1/auth/*                         — better-auth register/login/logout/session, change-password,
                                        my-sessions (own list + revoke), reset-password (admin)
/api/v1/people/*                       — students, faculty, profile (own), admin accounts
                                        (create / role / disable / enable / delete)
/api/v1/academic/*                     — courses, subjects, offerings, faculty-subject links
/api/v1/schedule/*                     — timetable entries + exam entries (conflict-checked)
/api/v1/learning/*                     — results, notes, assignments, submissions (+ grading)
/api/v1/ops/*                          — circulars, fees (ledger), audit, dashboard metrics,
                                        search (role-scoped global search)
/api/v1/ai/assistant                   — role-scoped, tool-based AI helper (OpenRouter)
```

Error shape is stable (spec.md §22):

```json
{ "error": { "code": "FORBIDDEN", "message": "...", "requestId": "…" } }
```

## Feature Notes

- **Auth**: registration is student-only and server-enforced (the role is
  stamped in a Better Auth `databaseHooks.user.create.before` hook, never
  accepted from client input). Faculty/admin accounts are created by admins
  in-app and linked to user accounts.
- **Archival**: students, programs and subjects are archived (status flags)
  rather than deleted so historical records survive.
- **Scheduling**: timetable and exam entries are rejected when they overlap
  the same cohort, faculty member or room (`TIMETABLE_CONFLICT` /
  `EXAM_CONFLICT`).
- **Publication gates**: notes, assignments, results, exams and circulars
  follow draft → published → archived lifecycles; students only ever see
  published entries for their own scope.
- **Fees**: an append-and-adjust ledger; `paid > due` is rejected by both the
  API and a database CHECK constraint; overdue status derives from due date.
- **Audit**: every mutation records actor/action/resource/event metadata;
  audit reads are admin-only and writes never block the underlying action.
- **AI** (optional, OpenRouter free tier): the assistant maps each question
  to a fixed, role-authorized server-side tool; the model never receives SQL
  or credentials and answers are grounded in the tool's rows. Unconfigured or
  unreachable providers fail closed with a clear 503/502 message.

## Health Checks

- `GET /health` — Application health
- `GET /health/db` — Database connectivity

## Deployment

- **Frontend**: Cloudflare Pages (build command `pnpm build:web`, output `apps/web/dist`;
  SPA fallback provided by `apps/web/public/_redirects`)
- **API**: Cloudflare Workers (`pnpm build:api`; secrets via `wrangler secret put` or dashboard)
- **Database**: Neon PostgreSQL (pooled `DATABASE_URL` for runtime, unpooled for migrations)
- **Secrets**: Configure via Cloudflare dashboard (never in source)
- **CI**: `.github/workflows/ci.yml` runs `pnpm typecheck`, `pnpm lint`, `pnpm test`,
  `pnpm build` on pushes to `main` and on pull requests

## Operating Envelope

How the system behaves in day-to-day operation (spec.md §26):

**Runtime surfaces**

- Web dev server: `http://localhost:5173` (Vite; proxies `/api` to the API dev server)
- API dev server: `http://localhost:8787` (Wrangler; serves `/api/v1/*`, `/health*`)
- Production: Cloudflare Pages (static SPA) + Cloudflare Workers (API), Neon Postgres

**Quality gates (run locally and in CI, in this order)**

```bash
pnpm typecheck   # tsc across web, api, db
pnpm lint        # eslint across web, api
pnpm test        # vitest: API suite + web smoke test
pnpm build       # vite production bundle + wrangler deploy --dry-run
```

**Requests, limits and validation**

- Pagination: default 20 rows, server maximum 100 (`page`, `pageSize`, `q`)
- Rate limits (per IP): login 10 / register 20 / change-password 10 /
  reset-password 30 per 15 minutes; AI assistant 20 per hour — all return
  HTTP 429 with a stable error code
- CSRF: state-changing methods require a same-deploy `Origin` (or no Origin
  for non-browser clients); foreign origins get `CSRF_ORIGIN_REJECTED` (403)
- Validation failures return `VALIDATION_FAILED` (400) with the first issue
  message, per-path `details` and the request `requestId`

**Sessions and accounts**

- Session cookies: Better Auth, 7-day secure cookie cache; logout revokes the
  server session
- Settings → Active Sessions lists the signed-in user's own sessions (IDs and
  labels only, never tokens) with per-session revocation
- Admins mediate password resets (email delivery is out of scope): the reset
  endpoint rewrites the credential and revokes every session of the target
- Disabled accounts (`user.disabled_at`) cannot log in and are rejected on
  every authenticated request; disabling revokes all of their sessions

**Scoping rules**

- Students: own records only; published content for their own cohort/program
- Faculty: read/write only within assigned subjects; dashboard aggregates
  are computed from that scope
- Admins: full CRUD plus provisioning, lifecycle and audit access

**AI (optional)**

- Core product works without AI. Missing key → `AI_UNAVAILABLE` (503);
  provider/tool failures → controlled 502 codes. The model only ever calls
  fixed, role-authorized read-only tools server-side.

**Known limits**

- No OAuth/social login; registration is student-only by design
- No email delivery (invites/resets are admin-mediated in-app)
- Demo/seed data only from `pnpm db:seed` — never real institutional data

## Specification

See [spec.md](./spec.md) for the complete Software Requirements Specification.

## License

Proprietary — All Rights Reserved