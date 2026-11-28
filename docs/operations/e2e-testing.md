# Browser E2E Testing

CampusOS uses Playwright with Chromium for browser-level verification of real student and faculty workflows. The suite starts the existing Vite frontend and Wrangler API, applies migrations to a disposable PostgreSQL database, provisions identities directly in that database, and drives the real login form.

The API uses Neon's SQL-over-HTTP driver. For E2E only, the runner starts a loopback bridge on `127.0.0.1:8788` and an E2E-only Worker entrypoint points `neonConfig.fetchEndpoint` at that bridge. The bridge executes queries against the disposable PostgreSQL database inside a transaction for batch requests. The production entrypoint and production driver configuration are unchanged.

## Safety model

The E2E runner requires an explicit `CAMPUSOS_E2E_ADMIN_URL`. There is no fallback to `DATABASE_URL` or a local development database.

The runner fails closed when:

- `CAMPUSOS_E2E_ADMIN_URL` is missing.
- Any production marker (`APP_ENV`, `NODE_ENV`, `VERCEL_ENV`, or `CI_ENV`) is set to `production`, or `VERCEL=1` is present.
- The URL is not PostgreSQL, is not loopback-only, or does not name a `campusos`-prefixed database.
- The URL points to the same application database as `DATABASE_URL`.

The browser `baseURL` and the managed Vite `webServer.url` are the fixed
loopback value `http://localhost:5173` in `playwright.config.ts`.
`CAMPUSOS_E2E_WEB_URL` is not read, so setting it to a deployed or production
URL cannot redirect the suite. A unit safety test asserts that the deployed
override is ignored and both URLs remain loopback. The shared migration gate
also refuses `VERCEL=1`, so production runtime markers cannot be used for
migration validation.

A uniquely named `campusos_e2e_<random>` database is created from the validated admin connection, migrations are applied, and the database is dropped when Playwright exits. Generated runtime files are written under `node_modules/.cache/campusos-e2e` with `0600` permissions and removed during cleanup.

No public signup, admin dashboard, provisioning API, or account-management feature is used. Test users are inserted only into the disposable database with randomly generated emails, passwords, and a Better Auth credential hash. Generated credentials are never committed or printed. If disposable database isolation cannot be established, stop and report `BLOCKED`.

## Local setup

Requirements:

- Node 22.13.0 or newer.
- pnpm 9.0.0.
- A local PostgreSQL instance with a disposable `campusos`-prefixed database for the admin connection.
- Free loopback ports `5173`, `8787`, `8788`, and `9230`.
- Playwright Chromium installed once:

```bash
npx -y -p node@22.13.0 -p pnpm@9.0.0 pnpm --filter @campusos/e2e exec playwright install chromium
```

Run the browser suite:

```bash
CAMPUSOS_E2E_ADMIN_URL=postgresql://postgres@127.0.0.1:5432/campusos_e2e_admin \
  npx -y -p node@22.13.0 -p pnpm@9.0.0 pnpm test:e2e
```

## Coverage

The suite covers:

- Student and faculty login through the real UI.
- Logout session invalidation through `/api/v1/auth/me`.
- Admin-only UI routes and API endpoints rejecting non-admin sessions.
- Student navigation to timetable, exams, results, circulars, notes, fees, assignments, and submissions.
- Student assignment submission against the real API.
- Faculty assignment creation and publication.
- Student visibility of a newly published assignment.
- Faculty grading workflow and student visibility of marks and feedback.

Each test resets and reseeds the disposable database. Playwright uses one worker and no retries so failures are not masked by parallel state or reruns.

## CI

The CI `checks` job installs Chromium with system dependencies, runs `pnpm test:e2e`, and uploads only the HTML report, JUnit XML, and failure screenshots. Traces, videos, browser storage state, cookies, environment files, and generated runtime files are not uploaded. CI creates `campusos_e2e_admin` and uses it as `CAMPUSOS_E2E_ADMIN_URL` and `CAMPUSOS_TEST_POSTGRES_URL`, deliberately distinct from the application database `campusos_ci`. No web URL override is set or honored; the managed Vite server and Playwright `baseURL` remain loopback.

## Verification

Run:

```bash
npx -y -p node@22.13.0 -p pnpm@9.0.0 pnpm typecheck
npx -y -p node@22.13.0 -p pnpm@9.0.0 pnpm lint
npx -y -p node@22.13.0 -p pnpm@9.0.0 pnpm test
npx -y -p node@22.13.0 -p pnpm@9.0.0 pnpm --filter @campusos/api test:integration
CAMPUSOS_TEST_POSTGRES_URL=postgresql://postgres@127.0.0.1:5432/campusos_e2e_admin \
  npx -y -p node@22.13.0 -p pnpm@9.0.0 pnpm db:validate:migrations
npx -y -p node@22.13.0 -p pnpm@9.0.0 pnpm build:api
npx -y -p node@22.13.0 -p pnpm@9.0.0 pnpm build:web
npx -y -p node@22.13.0 -p pnpm@9.0.0 pnpm build:parity
CAMPUSOS_E2E_ADMIN_URL=postgresql://postgres@127.0.0.1:5432/campusos_e2e_admin \
  npx -y -p node@22.13.0 -p pnpm@9.0.0 pnpm test:e2e
git diff --check
```
