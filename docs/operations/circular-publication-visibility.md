# Circular publication visibility

SEC-03 records the CampusOS circular publication-time contract. It applies to the `circular` table in `db/schema/index.ts` and every API read path that exposes circulars.

## Invariant

A circular is readable only when its publication time has arrived, using PostgreSQL `now()` as the authoritative clock:

```sql
published_at is null or published_at <= now()
```

The comparison is inclusive. A row stamped at exactly the current transaction time is visible. A future `published_at` is hidden even when `state = 'published'` and the expiry time has not passed.

`published_at is null` remains visible to preserve legacy rows written before this contract. Existing states (`draft`, `published`, `archived`) and role/state filters are unchanged. There is no audience or targeting column in the schema; role separation comes from the existing admin-only write routes and the non-admin `currentlyValidPublished` filter.

## Read paths

| Path | Enforcement |
| --- | --- |
| `GET /api/v1/ops/circulars` | `listCirculars` always applies the publication-time predicate before role/state and search filters |
| Pagination and `total` | Row and count queries share the same `where` clause |
| Navbar search | `globalSearch` uses the same `listCirculars` predicate for every role |
| Admin and faculty dashboards | Both use `listCirculars`, so future publication times are hidden from `recentCirculars` |
| Direct detail lookup | `getVisibleCircularById` requires published state, arrived publication time, and unexpired status |
| AI assistant feeds | `get_my_feeds` uses `listPublishedCircularFeeds`, the same repository helper that owns the publication and expiry predicates |

Write-side update/delete lookups continue to use raw `getCircularById`; administrators can still edit or archive a future-dated row by id. No HTTP circular detail endpoint exists in this API, so no route change was required for direct detail reads.

Expiry semantics are unchanged: dashboards and admin state filters may still show an expired published circular, while the non-admin `currentlyValidPublished` filter and `getVisibleCircularById` exclude it. The expiry comparison also uses `now()` instead of a JavaScript `Date` bound parameter.

No new state, audience column, migration, client-supplied time, or deployment change is part of this work.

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

Repository unit tests assert the generated SQL for list, count, direct detail, and AI feed queries. Disposable PostgreSQL integration tests cover future, past, null, expired, draft, archived, exact-boundary, search, dashboard, direct-detail, and AI-feed cases. Unauthorized circular writes remain covered separately by the route authorization tests.

No production database access, deployment, repository commit, or push is part of this work.
