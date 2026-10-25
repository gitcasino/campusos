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

# Seed development data (when implemented)
pnpm db:seed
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

```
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

## Health Checks

- `GET /health` — Application health
- `GET /health/db` — Database connectivity

## Deployment

- **Frontend**: Cloudflare Pages
- **API**: Cloudflare Workers
- **Database**: Neon PostgreSQL
- **Secrets**: Configure via Cloudflare dashboard (never in source)

## Specification

See [spec.md](./spec.md) for the complete Software Requirements Specification.

## License

Proprietary — All Rights Reserved