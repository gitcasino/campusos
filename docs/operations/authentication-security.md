# Authentication security

SEC-02 records the CampusOS Better Auth security contract. It applies to `better-auth@1.7.26`, `@better-auth/drizzle-adapter@1.7.26`, and `@better-auth/utils@0.5.1` as installed in this repository.

## Explicit policy

| Area | CampusOS policy | Source |
| --- | --- | --- |
| Provider | Email/password only, database-backed sessions | `apps/api/src/auth/config.ts` |
| Signup | `emailAndPassword.disableSignUp = true`; accounts are provisioned manually in PostgreSQL | `apps/api/src/auth/config.ts`, `spec.md` |
| Session lifetime | 7 days (`expiresIn = 604800`) | `apps/api/src/auth/config.ts` |
| Session refresh | Refreshed after 1 day (`updateAge = 86400`); refresh is enabled and not deferred | `apps/api/src/auth/config.ts` |
| Sensitive-operation freshness | 1 day (`freshAge = 86400`) | `apps/api/src/auth/config.ts` |
| Session storage | PostgreSQL via Drizzle adapter; `session.cookieCache.enabled = false` | `apps/api/src/auth/config.ts` |
| Session cookie | `HttpOnly`, `SameSite=Lax`, `Path=/`; `Secure` and `__Secure-` prefix in production | `apps/api/src/auth/config.ts` |
| Password policy | 8–128 characters, matched by application and provider validation | `apps/api/src/auth/config.ts`, `apps/api/src/auth/routes.ts` |
| Password hashing | Better Auth default scrypt (`N=16384`, `r=16`, `p=1`, `dkLen=64`); no custom hash/verify override | installed `@better-auth/utils/password.node.mjs` |
| CSRF and origin checks | `advanced.disableCSRFCheck = false`, `advanced.disableOriginCheck = false`; app-level strict `Origin` / `Sec-Fetch-Site` checks remain enabled | `apps/api/src/auth/config.ts`, `apps/api/src/index.ts` |
| Trusted origins | Derived from `CORS_ORIGIN` and `BETTER_AUTH_URL`; loopback origins are removed in production; every production origin must be absolute HTTPS | `apps/api/src/lib/security.ts`, `apps/api/src/auth/config.ts` |
| Forwarded headers | No custom `advanced.ipAddress.trustedProxies` or cross-subdomain cookie configuration is enabled | `apps/api/src/auth/config.ts` |

The provider base URL is static. In production, `BETTER_AUTH_URL` must be an absolute HTTPS URL, `BETTER_AUTH_SECRET` must be at least 32 characters, and the trusted-origin set must be non-empty and HTTPS-only. Invalid production configuration throws before a request is handled; the global middleware maps that failure to `AUTH_CONFIGURATION_INVALID` with HTTP 503. Missing or non-loopback-invalid CORS origins still fail closed by producing no CORS grant and no trusted origin.

## Provisioning rules

- Provision identity rows with a canonical lowercase `user.email`. Login normalizes the submitted email with `trim().toLowerCase()` before the disabled-account lookup and before calling Better Auth.
- `getUserByEmail` compares `lower(user.email)` with the normalized value, so a mixed-case login cannot skip the disabled-account check.
- Provision the `credential` account row with `hashPassword` from `better-auth/crypto`. Do not invent a custom hash format; the installed verifier expects Better Auth's `salt:key` scrypt format.
- Keep `user.role` consistent with the matching student/faculty row. Roles are not accepted from signup or client input.
- A disabled account is rejected before the provider is contacted and again on every authenticated request through `disabledAt`.
- No public password reset, public signup, application-level account creation, role assignment, disable/enable, or deletion was added.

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

Provider configuration tests use the real Better Auth library with its in-memory adapter. They pin session lifetime and refresh behavior, password bounds, cookie attributes, disabled CSRF/origin checks, signup rejection, provisioned-account login, cookie rotation on password change, and revocation. HTTP tests exercise the real Hono middleware chain with only the Better Auth/Neon boundaries stubbed. Disposable PostgreSQL integration tests verify case-insensitive lookup of manually provisioned credential users, stored-hash verification, and disabled-account metadata.

No production database access, credential rotation, deployment, repository commit, or push is part of this work.
