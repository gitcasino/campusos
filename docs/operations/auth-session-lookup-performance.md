# Auth session lookup performance

PERF-03 removes duplicate Better Auth session resolution inside one HTTP request. It applies to `better-auth@1.7.26` as installed in this repository and preserves the SEC-01, SEC-02, and SEC-03 contracts.

## Evidence

| Measurement | Before | After |
| --- | ---: | ---: |
| `auth.api.getSession` calls, authenticated `GET /api/v1/auth/me` | 2 | 1 |
| `auth.api.getSession` calls, authenticated `GET /api/v1/people/profile` | 1 | 1 |
| `auth.api.getSession` calls, `GET /health` | 0 | 0 |
| `auth.api.getSession` calls, authenticated `POST /api/v1/ai/assistant` | 1 | 1 |
| Better Auth session-adapter `findOne` calls, authenticated `GET /api/v1/auth/me` | 2 | 1 |
| Better Auth session-adapter `findOne` calls, two authenticated consecutive requests | 4 | 2 |

The invocation-level counts come from `apps/api/src/auth/session-lookup-performance.test.ts`, which drives the real registered Hono application with the Better Auth boundary stubbed. The storage-level counts come from `apps/api/src/auth/session-storage-query-count.test.ts`, which drives the real Better Auth library with an in-memory adapter whose `session` `findOne` calls are counted.

## Mechanism

- `apps/api/src/index.ts` creates one auth instance per request, calls `auth.api.getSession({ headers, returnHeaders: true })` once, and stores the full resolution in the request-scoped Hono context as `sessionResolution`.
- `apps/api/src/auth/middleware.ts` consumes that resolution when present. It only falls back to its own `getSession` call when the context value is absent, preserving standalone middleware behavior.
- The resolution is stored on the request context, not in a module-level, process-wide, Redis, or cross-request cache.
- Better Auth configuration is unchanged: database-backed sessions remain enabled, `session.cookieCache.enabled` remains `false`, and refresh behavior remains enabled and not deferred.
- No new role, authorization bypass, session-validation bypass, signup path, admin UI, or user-management UI was added.

## Correctness and security checks

Focused tests verify:

- one authenticated request resolves the provider session once;
- consecutive requests for different users do not share session state;
- expired, revoked, and disabled sessions remain rejected;
- role changes are observed on the next request;
- admin-only denial audits attribute the actor from the reused resolution;
- unauthenticated requests are rejected without an audit write;
- AI tool authorization still uses the current role from the resolved session;
- login and password-change rate limits still see the correct identity.

Disposable PostgreSQL integration coverage verifies that only unexpired session rows resolve and that disabled-user sessions remain blocked at the account check until revoked.

## Verification

Run:

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm --filter @campusos/api test:integration
pnpm build:api
pnpm build:web
pnpm build:parity
pnpm db:validate:migrations:static
```

No production database access, credential rotation, deployment, repository commit, or push is part of this work.
