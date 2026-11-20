// Unit tests for the shared authentication context.
//
// The helper is the single place where the request context becomes the
// service-layer context, so these tests pin the fields every route hands to
// a service — including the actor role, which one route module used to omit.

import { describe, expect, it } from 'vitest';
import type { Database } from '../db/client';
import { authCtxFor, type ContextReader } from './auth-context';

const db = { marker: 'db' } as unknown as Database;

function contextWith(user: unknown, requestId = 'req-1'): ContextReader {
  return {
    get: (key: string) => {
      if (key === 'db') return db;
      if (key === 'user') return user;
      if (key === 'requestId') return requestId;
      return undefined;
    },
  };
}

describe('authCtxFor', () => {
  it('carries the database handle, the actor id and the request id', () => {
    const ctx = authCtxFor(contextWith({ id: 'user-1', role: 'student' }));

    expect(ctx.db).toBe(db);
    expect(ctx.actorUserId).toBe('user-1');
    expect(ctx.requestId).toBe('req-1');
  });

  it('carries the role of the authenticated user', () => {
    expect(authCtxFor(contextWith({ id: 'user-1', role: 'admin' })).role).toBe('admin');
    expect(authCtxFor(contextWith({ id: 'user-1', role: 'faculty' })).role).toBe('faculty');
    expect(authCtxFor(contextWith({ id: 'user-1', role: 'student' })).role).toBe('student');
  });

  it('falls back to a null actor and role without an authenticated user', () => {
    const ctx = authCtxFor(contextWith(undefined));

    expect(ctx.actorUserId).toBeNull();
    expect(ctx.role).toBeNull();
  });

  it('falls back to a null role when the session user has none', () => {
    expect(authCtxFor(contextWith({ id: 'user-1' })).role).toBeNull();
  });

  it('builds the same context shape for every role', () => {
    const roles = ['admin', 'faculty', 'student'] as const;

    for (const role of roles) {
      expect(Object.keys(authCtxFor(contextWith({ id: 'user-1', role }))).sort()).toEqual([
        'actorUserId',
        'db',
        'requestId',
        'role',
      ]);
    }
  });
});
