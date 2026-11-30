# Deployment build parity

## Status

`REPOSITORY-LEVEL PARITY VALIDATED — VERCEL BUILD UNVERIFIED`

This check closes the repository-level gap between GitHub CI and Vercel by validating the configuration and entry point that Vercel is documented to use, while keeping the Cloudflare Worker dry-run separate. It does not claim that the Vercel dashboard build or a production deployment has been reproduced.

## Build paths

| Path | Command / source | Purpose |
| --- | --- | --- |
| GitHub CI API build | `pnpm build:api` → `wrangler deploy --dry-run --outdir ../../.wrangler/build` | Validates the local Worker bundle; not the Vercel artifact. |
| GitHub CI web build | `pnpm build:web` → `pnpm --filter web build` | Validates the React/Vite SPA. |
| Vercel backend | `vercel.json` service `backend`, root `apps/api`, framework `hono`, entry `apps/api/src/index.ts` | Production backend artifact for the deployed service. |
| Vercel frontend | `vercel.json` service `frontend`, root `apps/web`, framework `vite` | Production SPA artifact for the deployed service. |
| Parity check | `pnpm build:parity` → `scripts/validate-deployment-build.ts` | Validates the repository configuration, entry point, runtime compatibility, and available build artifacts. |

The API package has a `build` script for the Worker dry-run. This is intentional in the current repository but must not be interpreted as the Vercel build command. `README.md` describes production as Vercel zero-config Hono detection; Vercel dashboard settings and a real `vercel build` run are outside repository evidence.

## What the parity check validates

- `vercel.json`:
  - backend root is `apps/api`;
  - backend framework is `hono`;
  - backend does not override `buildCommand`, `outputDirectory`, or `installCommand`;
  - `/api/(.*)`, `/health/(.*)`, and the exact `/health` rewrite route to the backend service.
- `apps/api/package.json`:
  - the package is an ES module;
  - `main` is `src/index.ts`;
  - Hono, Neon, auth, Drizzle, Zod, validator, and workspace DB dependencies are production dependencies;
  - `pg` remains development-only.
- `apps/api/src/index.ts`:
  - imports Hono and `hono/adapter`;
  - creates a Hono app;
  - declares Vercel runtime bindings;
  - default-exports the app for the Vercel Hono entry point.
- Runtime compatibility:
  - `isProductionRuntime` recognizes `APP_ENV`, `VERCEL_ENV`, and `VERCEL`;
  - rate limiting uses `X-Vercel-Forwarded-For` in a Vercel topology;
  - production source files do not import `pg` or Node builtins directly;
  - API and web workspaces share the same TypeScript, Vite, and Vitest versions.
- Root toolchain and CI:
  - Node engine is `>=22.13.0`;
  - package manager is `pnpm@9.0.0`;
  - CI pins Node `22.13.0`;
  - CI installs with `pnpm install --frozen-lockfile`;
  - CI runs `pnpm build:api`, `pnpm build:web`, and `pnpm build:parity`.
- Worker artifact:
  - `.wrangler/build/index.js` and `.wrangler/build/README.md` exist and are non-empty after `pnpm build:api`;
  - unit tests create deterministic fixture files instead of depending on a local build.
- Vercel output:
  - if `.vercel/output/functions` exists, it must contain at least one function entry file;
  - if `.vercel/output` is absent, the check reports `Vercel build output not present; Vercel build unverified` and still succeeds for repository-level parity.

## Local verification

Unit tests are self-contained: `pnpm test` copies tracked configuration and source fixtures into a temporary directory and writes deterministic `.wrangler/build` fixture files. It does not require or read a developer's local `.wrangler` directory.

Build the real artifacts before repository-level parity validation:

```sh
pnpm build:api
pnpm build:web
pnpm build:parity
```

Expected result when no Vercel output is available:

```text
deployment build parity: repository configuration validated
deployment build parity: Worker build artifact validated
deployment build parity: Vercel build output not present; Vercel build unverified
```

## CI execution order

The `checks` job runs `pnpm test` before `pnpm build:api` because deployment-parity unit tests use isolated fixtures. It then runs `pnpm build:api`, `pnpm build:web`, and `pnpm build:parity` in that order so the parity validator inspects the real Worker artifact produced in the same job. `.wrangler/` is git-ignored and is never committed.

The validator writes nothing to the repository and does not read connection strings, tokens, or secrets. It accepts `--repo-root <path>` for tests and temporary fixtures.

## Failure behavior

The parity check exits non-zero when the Vercel backend contract, entry point, runtime compatibility, toolchain, CI wiring, or Worker artifact is invalid or missing. Unit tests use temporary fixtures with a deterministic Worker artifact to cover:

- a valid repository;
- a missing Worker artifact;
- an entry point without `export default app`;
- a CI workflow that no longer pins Node `22.13.0`;
- a CI workflow that no longer executes `pnpm build:parity`;
- a `vercel.json` fixture with the exact `/health` rewrite removed;
- a temporary `.vercel/output/functions` artifact;
- non-zero CLI exit behavior without printing secret values.

## Limits

- No Vercel CLI was available locally during this work, and no Vercel dashboard settings were inspected.
- The check does not require the Vercel CLI, Vercel credentials, or any production secret.
- `.vercel/` is git-ignored; a local Vercel output is evidence only when present and explicitly inspected by the validator.
- No `vercel build`, preview deployment, or production deployment was run.
- No production database or production environment variable was accessed.
- The Worker bundle in `.wrangler/build` is not treated as proof of Vercel parity.
- To upgrade the status to `ARTIFACT PARITY VERIFIED`, run the project’s real Vercel build with authorized configuration, place or inspect its output, rerun `pnpm build:parity`, and confirm the result reports `Vercel build output validated`.
