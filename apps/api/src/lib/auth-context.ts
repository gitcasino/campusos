// The authentication context shared by the HTTP layer and the service layer.
//
// The context carries the database handle, the acting user, the request id
// and the actor's role. It lives here — not in a domain service — because
// every domain service and every route module needs it, and because one
// construction keeps the context identical on every route (an earlier
// version built it per route module and one of them silently dropped the
// role, so the context a service received depended on the route it was
// called from).

import type { Session, User } from '../auth/config';
import type { Database } from '../db/client';

/** Roles an authenticated actor can have (spec.md §3.1). */
export type ActorRole = 'admin' | 'faculty' | 'student';

export interface AuthCtx {
  db: Database;
  actorUserId: string | null;
  requestId: string | null;
  /** Authenticated actor role — services use it for admin bypasses. */
  role?: ActorRole | null;
}

/** Hono context variables shared by the domain route modules. */
export interface RouteVariables {
  user?: User;
  session?: Session;
  requestId: string;
  requestSignal?: AbortSignal;
  requestDeadlineMs?: number;
  db: Database;
}

/** The part of the Hono context the helper reads. */
export interface ContextReader {
  get: (_key: string) => unknown;
}

/**
 * Builds the service-layer authentication context from the request context.
 * The actor id and the role both come from the authenticated session user.
 */
export function authCtxFor(c: ContextReader): AuthCtx {
  const user = c.get('user') as { id: string; role?: string } | undefined;
  return {
    db: c.get('db') as Database,
    actorUserId: user?.id ?? null,
    requestId: c.get('requestId') as string,
    role: (user?.role as ActorRole | undefined) ?? null,
  };
}
