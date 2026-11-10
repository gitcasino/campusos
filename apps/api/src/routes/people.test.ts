// Batch 5D — HTTP-level tests for all 18 People endpoints
// (/api/v1/people, src/routes/people.ts). The real registered application
// (src/index.ts) is driven via app.request(): global middleware, CSRF/CORS,
// requireAuth/requireRole, zod validators and the handlers all run for real.
//
// Boundaries stubbed: Better Auth (createAuth), the Neon client
// (createDbClient), the people service (vi.mock('../services/people')) and the
// accounts repository (vi.mock('../repositories/accounts'), needed by
// requireAuth's disabled-account lookup). Service business rules are owned by
// the approved Batch 4 tests; these tests pin route wiring, authorization,
// validation, envelopes and exact service arguments (including the
// authenticated actor context and role).
//
// Findings pinned here (production deliberately unchanged):
//   P1. Profile endpoints are own-user only: the handler always passes the
//       session user id; client-supplied ids are stripped by the schema.
//   P2. Self-demotion is blocked at the route (422 SELF_DEMOTION_BLOCKED);
//       self-disable/self-delete are blocked in the service (422
//       SELF_DISABLE_BLOCKED / SELF_DELETE_BLOCKED) and surface unchanged.
//   P3. Admin provisioning accepts a role field only from an authenticated
//       admin; unknown client fields are stripped by the schema.
//   P4. `hasStudentProfile`/`hasFacultyProfile` are passed through verbatim
//       (the repository fabricates `false` for role updates — Batch 4 finding).
//   P5. Pagination parsing silently falls back to defaults on invalid input;
//       numeric filters use bare Number() coercion (NaN reaches the service).
//   P6. Validation failures return the sanitized VALIDATION_FAILED envelope;
//       AppError failures keep their stable envelopes.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../index';
import * as people from '../services/people';
import { isUserDisabled } from '../repositories/accounts';
import { business, conflict, notFound } from '../lib/errors';
import {
  ApiErrorBody,
  TEST_USER,
  UUID_V4,
  getDbStub,
  installTestEnv,
  jsonInit,
  readJson,
  resetBoundaryStubs,
  sessionHeaders,
} from '../test/http';

vi.mock('../auth/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../auth/config')>();
  const { getAuthStub } = await import('../test/http');
  return {
    ...actual,
    createAuth: vi.fn(() => getAuthStub()) as unknown as typeof actual.createAuth,
  };
});
vi.mock('../db/client', async () => {
  const { getDbStub } = await import('../test/http');
  return {
    createDbClient: vi.fn(() => getDbStub()) as unknown as typeof import('../db/client').createDbClient,
  };
});
vi.mock('../services/people');
vi.mock('../repositories/accounts');

installTestEnv();

// Hono's logger captures console.log at import time; install spies first.
// log/warn are silenced; error is asserted in the generic-500 test.
const errorSpy = vi.hoisted(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  return vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterAll(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  resetBoundaryStubs();
  vi.clearAllMocks();
  vi.mocked(isUserDisabled).mockReset().mockResolvedValue(false);
  vi.mocked(people.getOwnProfile).mockReset();
  vi.mocked(people.updateOwnProfile).mockReset();
  vi.mocked(people.searchStudents).mockReset();
  vi.mocked(people.getOwnStudent).mockReset();
  vi.mocked(people.getStudent).mockReset();
  vi.mocked(people.createStudent).mockReset();
  vi.mocked(people.updateStudent).mockReset();
  vi.mocked(people.archiveStudent).mockReset();
  vi.mocked(people.listFaculty).mockReset();
  vi.mocked(people.getFaculty).mockReset();
  vi.mocked(people.createFaculty).mockReset();
  vi.mocked(people.updateFaculty).mockReset();
  vi.mocked(people.listAdminUsers).mockReset();
  vi.mocked(people.setUserRole).mockReset();
  vi.mocked(people.createAccount).mockReset();
  vi.mocked(people.setAccountDisabled).mockReset();
  vi.mocked(people.deleteAccount).mockReset();
});

// ---------------------------------------------------------------------------
// Fixtures and helpers
// ---------------------------------------------------------------------------

const STUDENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FACULTY_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OTHER_USER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

type ValidationErrorBody = {
  error: {
    code: string;
    message: string;
    details?: Array<{ path: string; message: string }>;
    requestId: string;
  };
};

function request(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
) {
  if (method === 'GET' || method === 'DELETE') {
    return app.request(path, { method, headers });
  }
  return app.request(path, jsonInit(method, body ?? {}, headers));
}

const get = (path: string, headers: Record<string, string> = {}) =>
  request('GET', path, undefined, headers);
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  request('POST', path, body, headers);
const patch = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  request('PATCH', path, body, headers);
const del = (path: string, headers: Record<string, string> = {}) =>
  request('DELETE', path, undefined, headers);

/** Exact service context the route must build for the authenticated actor. */
function ctxFor(role: 'admin' | 'faculty' | 'student') {
  return {
    db: getDbStub(),
    actorUserId: TEST_USER.id,
    requestId: expect.stringMatching(UUID_V4),
    role,
  };
}

const admin = () => sessionHeaders({ role: 'admin' });
const faculty = () => sessionHeaders({ role: 'faculty' });
const student = () => sessionHeaders({ role: 'student' });

// ---------------------------------------------------------------------------
// Authentication: every endpoint rejects anonymous access
// ---------------------------------------------------------------------------

type Endpoint = { method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; path: string; body?: unknown };

const allEndpoints: Endpoint[] = [
  { method: 'GET', path: '/api/v1/people/profile' },
  { method: 'PATCH', path: '/api/v1/people/profile', body: {} },
  { method: 'GET', path: '/api/v1/people/students' },
  { method: 'GET', path: '/api/v1/people/students/me' },
  { method: 'GET', path: `/api/v1/people/students/${STUDENT_ID}` },
  { method: 'POST', path: '/api/v1/people/students', body: {} },
  { method: 'PATCH', path: `/api/v1/people/students/${STUDENT_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/people/students/${STUDENT_ID}` },
  { method: 'GET', path: '/api/v1/people/faculty' },
  { method: 'GET', path: `/api/v1/people/faculty/${FACULTY_ID}` },
  { method: 'POST', path: '/api/v1/people/faculty', body: {} },
  { method: 'PATCH', path: `/api/v1/people/faculty/${FACULTY_ID}`, body: {} },
  { method: 'GET', path: '/api/v1/people/admin/users' },
  { method: 'PATCH', path: `/api/v1/people/admin/users/${USER_ID}/role`, body: {} },
  { method: 'POST', path: '/api/v1/people/admin/users', body: {} },
  { method: 'POST', path: `/api/v1/people/admin/users/${USER_ID}/disable` },
  { method: 'POST', path: `/api/v1/people/admin/users/${USER_ID}/enable` },
  { method: 'DELETE', path: `/api/v1/people/admin/users/${USER_ID}` },
];

describe('authentication — all People endpoints', () => {
  it.each(allEndpoints)('$method $path → 401 UNAUTHENTICATED', async ({ method, path, body }) => {
    const res = await request(method, path, body);

    expect(res.status).toBe(401);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'UNAUTHENTICATED',
        message: 'Authentication required',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
  });
});

// ---------------------------------------------------------------------------
// Authorization: admin-only and admin/faculty endpoints reject students
// ---------------------------------------------------------------------------

const adminOnly: Endpoint[] = [
  { method: 'POST', path: '/api/v1/people/students', body: {} },
  { method: 'PATCH', path: `/api/v1/people/students/${STUDENT_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/people/students/${STUDENT_ID}` },
  { method: 'POST', path: '/api/v1/people/faculty', body: {} },
  { method: 'PATCH', path: `/api/v1/people/faculty/${FACULTY_ID}`, body: {} },
  { method: 'GET', path: '/api/v1/people/admin/users' },
  { method: 'PATCH', path: `/api/v1/people/admin/users/${USER_ID}/role`, body: {} },
  { method: 'POST', path: '/api/v1/people/admin/users', body: {} },
  { method: 'POST', path: `/api/v1/people/admin/users/${USER_ID}/disable` },
  { method: 'POST', path: `/api/v1/people/admin/users/${USER_ID}/enable` },
  { method: 'DELETE', path: `/api/v1/people/admin/users/${USER_ID}` },
];

const adminOrFaculty: Endpoint[] = [
  { method: 'GET', path: '/api/v1/people/students' },
  { method: 'GET', path: `/api/v1/people/students/${STUDENT_ID}` },
  { method: 'GET', path: '/api/v1/people/faculty' },
  { method: 'GET', path: `/api/v1/people/faculty/${FACULTY_ID}` },
];

describe('authorization — students are denied privileged endpoints', () => {
  it.each([...adminOnly, ...adminOrFaculty])(
    '$method $path → 403 FORBIDDEN',
    async ({ method, path, body }) => {
      const res = await request(method, path, body, student());

      expect(res.status).toBe(403);
      expect(await readJson<ApiErrorBody>(res)).toEqual({
        error: {
          code: 'FORBIDDEN',
          message: 'Insufficient permissions',
          requestId: expect.stringMatching(UUID_V4),
        },
      });
    }
  );
});

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

describe('GET /api/v1/people/profile', () => {
  it('returns the caller profile and scopes the lookup to the session user', async () => {
    const profile = { id: 'profile-1', name: 'Test Student', phone: '123', student: { id: STUDENT_ID } };
    vi.mocked(people.getOwnProfile).mockResolvedValueOnce(profile as never);

    const res = await get('/api/v1/people/profile', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ profile });
    expect(people.getOwnProfile).toHaveBeenCalledWith(ctxFor('student'), TEST_USER.id);
  });

  it('maps a missing profile to the NOT_FOUND envelope', async () => {
    vi.mocked(people.getOwnProfile).mockRejectedValueOnce(notFound('Profile'));

    const res = await get('/api/v1/people/profile', student());

    expect(res.status).toBe(404);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Profile not found',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
  });

  it('maps an unexpected service failure to the generic 500 without leaking details', async () => {
    vi.mocked(people.getOwnProfile).mockRejectedValueOnce(new Error('boom-internal-detail'));

    const res = await get('/api/v1/people/profile', student());

    expect(res.status).toBe(500);
    const body = await readJson<ApiErrorBody>(res);
    expect(body).toEqual({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(JSON.stringify(body)).not.toContain('boom-internal-detail');
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('app.unhandled_error'));
  });
});

describe('PATCH /api/v1/people/profile', () => {
  it('updates the caller profile with the validated body', async () => {
    const body = { firstName: 'Ada', bio: 'hello' };
    const updated = { id: 'profile-1', name: 'Ada', bio: 'hello' };
    vi.mocked(people.updateOwnProfile).mockResolvedValueOnce(updated as never);

    const res = await patch('/api/v1/people/profile', body, student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ profile: updated });
    expect(people.updateOwnProfile).toHaveBeenCalledWith(ctxFor('student'), TEST_USER.id, body);
  });

  it('cannot target another user: client-supplied ids are stripped (P1)', async () => {
    vi.mocked(people.updateOwnProfile).mockResolvedValueOnce({ id: 'profile-1' } as never);

    const res = await patch(
      '/api/v1/people/profile',
      { firstName: 'Ada', userId: OTHER_USER_ID },
      student()
    );

    expect(res.status).toBe(200);
    expect(people.updateOwnProfile).toHaveBeenCalledWith(ctxFor('student'), TEST_USER.id, {
      firstName: 'Ada',
    });
  });

  it('rejects an over-long bio with the sanitized validation envelope', async () => {
    const res = await patch('/api/v1/people/profile', { bio: 'x'.repeat(501) }, student());

    expect(res.status).toBe(400);
    const body = (await res.json()) as ValidationErrorBody;
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(body)).toContain('bio');
    expect(people.updateOwnProfile).not.toHaveBeenCalled();
  });

  it('keeps business-rule failures in their 422 envelope', async () => {
    vi.mocked(people.updateOwnProfile).mockRejectedValueOnce(
      business('NOT_APPLICABLE', 'Date of birth is only stored on student profiles')
    );

    const res = await patch('/api/v1/people/profile', { dateOfBirth: '2000-01-01' }, faculty());

    expect(res.status).toBe(422);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'NOT_APPLICABLE',
        message: 'Date of birth is only stored on student profiles',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
  });
});

// ---------------------------------------------------------------------------
// Students
// ---------------------------------------------------------------------------

describe('GET /api/v1/people/students', () => {
  it('lists students for admins with default pagination and empty filters', async () => {
    const result = { data: [{ id: STUDENT_ID }], total: 1, page: 1, pageSize: 20 };
    vi.mocked(people.searchStudents).mockResolvedValueOnce(result as never);

    const res = await get('/api/v1/people/students', admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(result);
    expect(people.searchStudents).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      {
        programId: undefined,
        semester: undefined,
        enrollmentStatus: undefined,
        admissionYear: undefined,
      }
    );
  });

  it('allows faculty and passes the faculty role in the context', async () => {
    vi.mocked(people.searchStudents).mockResolvedValueOnce({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get('/api/v1/people/students', faculty());

    expect(res.status).toBe(200);
    expect(people.searchStudents).toHaveBeenCalledWith(
      ctxFor('faculty'),
      expect.anything(),
      expect.anything()
    );
  });

  it('parses pagination and filters from the query string', async () => {
    vi.mocked(people.searchStudents).mockResolvedValueOnce({
      data: [],
      total: 0,
      page: 2,
      pageSize: 50,
    } as never);

    const res = await get(
      `/api/v1/people/students?page=2&pageSize=50&q=ada&programId=${STUDENT_ID}&semester=3&enrollmentStatus=active&admissionYear=2024`,
      admin()
    );

    expect(res.status).toBe(200);
    expect(people.searchStudents).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 2, pageSize: 50, q: 'ada' },
      {
        programId: STUDENT_ID,
        semester: 3,
        enrollmentStatus: 'active',
        admissionYear: 2024,
      }
    );
  });

  it('silently falls back to defaults for invalid pagination (P5)', async () => {
    vi.mocked(people.searchStudents).mockResolvedValueOnce({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get('/api/v1/people/students?page=0&pageSize=999', admin());

    expect(res.status).toBe(200);
    expect(people.searchStudents).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      expect.anything()
    );
  });

  it('coerces numeric filters with bare Number() (NaN reaches the service, P5)', async () => {
    vi.mocked(people.searchStudents).mockResolvedValueOnce({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get('/api/v1/people/students?semester=abc', admin());

    expect(res.status).toBe(200);
    expect(people.searchStudents).toHaveBeenCalledWith(
      ctxFor('admin'),
      expect.anything(),
      expect.objectContaining({ semester: NaN })
    );
  });
});

describe('GET /api/v1/people/students/me', () => {
  it('returns the caller student profile for students', async () => {
    const own = { id: STUDENT_ID, firstName: 'Ada', programName: 'CS' };
    vi.mocked(people.getOwnStudent).mockResolvedValueOnce(own as never);

    const res = await get('/api/v1/people/students/me', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ student: own });
    expect(people.getOwnStudent).toHaveBeenCalledWith(ctxFor('student'), TEST_USER.id);
  });

  it('maps a missing student profile to 404', async () => {
    vi.mocked(people.getOwnStudent).mockRejectedValueOnce(
      notFound('Student profile for this account')
    );

    const res = await get('/api/v1/people/students/me', student());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe(
      'Student profile for this account not found'
    );
  });

  it('denies admins (student-only endpoint)', async () => {
    const res = await get('/api/v1/people/students/me', admin());

    expect(res.status).toBe(403);
    expect(people.getOwnStudent).not.toHaveBeenCalled();
  });

  it('denies faculty (student-only endpoint)', async () => {
    const res = await get('/api/v1/people/students/me', faculty());

    expect(res.status).toBe(403);
    expect(people.getOwnStudent).not.toHaveBeenCalled();
  });
});

describe('GET /api/v1/people/students/:id', () => {
  it('returns a student for admins', async () => {
    const row = { id: STUDENT_ID, firstName: 'Ada', programName: 'CS' };
    vi.mocked(people.getStudent).mockResolvedValueOnce(row as never);

    const res = await get(`/api/v1/people/students/${STUDENT_ID}`, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ student: row });
    expect(people.getStudent).toHaveBeenCalledWith(ctxFor('admin'), STUDENT_ID);
  });

  it('allows faculty', async () => {
    vi.mocked(people.getStudent).mockResolvedValueOnce({ id: STUDENT_ID } as never);

    const res = await get(`/api/v1/people/students/${STUDENT_ID}`, faculty());

    expect(res.status).toBe(200);
    expect(people.getStudent).toHaveBeenCalledWith(ctxFor('faculty'), STUDENT_ID);
  });

  it('rejects a malformed id at the param validator', async () => {
    const res = await get('/api/v1/people/students/not-a-uuid', admin());

    expect(res.status).toBe(400);
    const body = (await res.json()) as ValidationErrorBody;
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(body)).toContain('id');
    expect(people.getStudent).not.toHaveBeenCalled();
  });

  it('maps a missing student to 404', async () => {
    vi.mocked(people.getStudent).mockRejectedValueOnce(notFound('Student'));

    const res = await get(`/api/v1/people/students/${STUDENT_ID}`, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('NOT_FOUND');
  });
});

describe('POST /api/v1/people/students', () => {
  const body = {
    userId: USER_ID,
    registrationNumber: 'STU-1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@example.com',
  };

  it('creates a student for admins and forwards the validated body', async () => {
    const created = { id: STUDENT_ID, ...body };
    vi.mocked(people.createStudent).mockResolvedValueOnce(created as never);

    const res = await post('/api/v1/people/students', body, admin());

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ student: created });
    expect(people.createStudent).toHaveBeenCalledWith(ctxFor('admin'), body);
  });

  it('rejects invalid input with the sanitized validation envelope', async () => {
    const res = await post(
      '/api/v1/people/students',
      { ...body, userId: 'not-a-uuid', email: 'nope' },
      admin()
    );

    expect(res.status).toBe(400);
    const parsed = (await res.json()) as ValidationErrorBody;
    expect(parsed.error.code).toBe('VALIDATION_FAILED');
    expect(people.createStudent).not.toHaveBeenCalled();
  });

  it('keeps profile conflicts in the 409 envelope', async () => {
    vi.mocked(people.createStudent).mockRejectedValueOnce(
      conflict('User already has a student profile')
    );

    const res = await post('/api/v1/people/students', body, admin());

    expect(res.status).toBe(409);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'CONFLICT',
        message: 'User already has a student profile',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
  });
});

describe('PATCH /api/v1/people/students/:id', () => {
  it('updates a student for admins', async () => {
    const updated = { id: STUDENT_ID, firstName: 'Grace' };
    vi.mocked(people.updateStudent).mockResolvedValueOnce(updated as never);

    const res = await patch(
      `/api/v1/people/students/${STUDENT_ID}`,
      { firstName: 'Grace' },
      admin()
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ student: updated });
    expect(people.updateStudent).toHaveBeenCalledWith(ctxFor('admin'), STUDENT_ID, {
      firstName: 'Grace',
    });
  });

  it('strips immutable identity fields from the patch', async () => {
    vi.mocked(people.updateStudent).mockResolvedValueOnce({ id: STUDENT_ID } as never);

    const res = await patch(
      `/api/v1/people/students/${STUDENT_ID}`,
      { userId: OTHER_USER_ID, registrationNumber: 'HACK-1' },
      admin()
    );

    expect(res.status).toBe(200);
    expect(people.updateStudent).toHaveBeenCalledWith(ctxFor('admin'), STUDENT_ID, {});
  });

  it('rejects a malformed id', async () => {
    const res = await patch('/api/v1/people/students/not-a-uuid', { firstName: 'X' }, admin());

    expect(res.status).toBe(400);
    expect(people.updateStudent).not.toHaveBeenCalled();
  });

  it('maps a missing student to 404', async () => {
    vi.mocked(people.updateStudent).mockRejectedValueOnce(notFound('Student'));

    const res = await patch(
      `/api/v1/people/students/${STUDENT_ID}`,
      { firstName: 'X' },
      admin()
    );

    expect(res.status).toBe(404);
  });
});

describe('DELETE /api/v1/people/students/:id', () => {
  it('archives a student for admins', async () => {
    vi.mocked(people.archiveStudent).mockResolvedValueOnce(undefined);

    const res = await del(`/api/v1/people/students/${STUDENT_ID}`, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Student archived' });
    expect(people.archiveStudent).toHaveBeenCalledWith(ctxFor('admin'), STUDENT_ID);
  });

  it('rejects a malformed id', async () => {
    const res = await del('/api/v1/people/students/not-a-uuid', admin());

    expect(res.status).toBe(400);
    expect(people.archiveStudent).not.toHaveBeenCalled();
  });

  it('maps a missing student to 404', async () => {
    vi.mocked(people.archiveStudent).mockRejectedValueOnce(notFound('Student'));

    const res = await del(`/api/v1/people/students/${STUDENT_ID}`, admin());

    expect(res.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Faculty
// ---------------------------------------------------------------------------

describe('GET /api/v1/people/faculty', () => {
  it('lists faculty for admins with default pagination and empty filters', async () => {
    const result = { data: [{ id: FACULTY_ID }], total: 1, page: 1, pageSize: 20 };
    vi.mocked(people.listFaculty).mockResolvedValueOnce(result as never);

    const res = await get('/api/v1/people/faculty', admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(result);
    expect(people.listFaculty).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      { department: undefined, employmentStatus: undefined }
    );
  });

  it('allows faculty', async () => {
    vi.mocked(people.listFaculty).mockResolvedValueOnce({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get('/api/v1/people/faculty', faculty());

    expect(res.status).toBe(200);
    expect(people.listFaculty).toHaveBeenCalledWith(
      ctxFor('faculty'),
      expect.anything(),
      expect.anything()
    );
  });

  it('parses department and employment-status filters', async () => {
    vi.mocked(people.listFaculty).mockResolvedValueOnce({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get(
      '/api/v1/people/faculty?department=CS&employmentStatus=active',
      admin()
    );

    expect(res.status).toBe(200);
    expect(people.listFaculty).toHaveBeenCalledWith(
      ctxFor('admin'),
      expect.anything(),
      { department: 'CS', employmentStatus: 'active' }
    );
  });
});

describe('GET /api/v1/people/faculty/:id', () => {
  it('returns a faculty member for admins', async () => {
    const row = { id: FACULTY_ID, firstName: 'Alan' };
    vi.mocked(people.getFaculty).mockResolvedValueOnce(row as never);

    const res = await get(`/api/v1/people/faculty/${FACULTY_ID}`, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ faculty: row });
    expect(people.getFaculty).toHaveBeenCalledWith(ctxFor('admin'), FACULTY_ID);
  });

  it('allows faculty', async () => {
    vi.mocked(people.getFaculty).mockResolvedValueOnce({ id: FACULTY_ID } as never);

    const res = await get(`/api/v1/people/faculty/${FACULTY_ID}`, faculty());

    expect(res.status).toBe(200);
    expect(people.getFaculty).toHaveBeenCalledWith(ctxFor('faculty'), FACULTY_ID);
  });

  it('rejects a malformed id', async () => {
    const res = await get('/api/v1/people/faculty/not-a-uuid', admin());

    expect(res.status).toBe(400);
    expect(people.getFaculty).not.toHaveBeenCalled();
  });

  it('maps a missing faculty member to 404', async () => {
    vi.mocked(people.getFaculty).mockRejectedValueOnce(notFound('Faculty'));

    const res = await get(`/api/v1/people/faculty/${FACULTY_ID}`, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Faculty not found');
  });
});

describe('POST /api/v1/people/faculty', () => {
  const body = {
    userId: USER_ID,
    staffId: 'STF-1',
    firstName: 'Alan',
    lastName: 'Turing',
    email: 'alan@example.com',
  };

  it('creates a faculty member for admins and forwards the validated body', async () => {
    const created = { id: FACULTY_ID, ...body };
    vi.mocked(people.createFaculty).mockResolvedValueOnce(created as never);

    const res = await post('/api/v1/people/faculty', body, admin());

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ faculty: created });
    expect(people.createFaculty).toHaveBeenCalledWith(ctxFor('admin'), body);
  });

  it('rejects invalid input', async () => {
    const res = await post(
      '/api/v1/people/faculty',
      { ...body, userId: 'not-a-uuid' },
      admin()
    );

    expect(res.status).toBe(400);
    expect(people.createFaculty).not.toHaveBeenCalled();
  });

  it('keeps profile conflicts in the 409 envelope', async () => {
    vi.mocked(people.createFaculty).mockRejectedValueOnce(
      conflict('User already has a faculty profile')
    );

    const res = await post('/api/v1/people/faculty', body, admin());

    expect(res.status).toBe(409);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('CONFLICT');
  });
});

describe('PATCH /api/v1/people/faculty/:id', () => {
  it('updates a faculty member for admins', async () => {
    const updated = { id: FACULTY_ID, department: 'CS' };
    vi.mocked(people.updateFaculty).mockResolvedValueOnce(updated as never);

    const res = await patch(
      `/api/v1/people/faculty/${FACULTY_ID}`,
      { department: 'CS' },
      admin()
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ faculty: updated });
    expect(people.updateFaculty).toHaveBeenCalledWith(ctxFor('admin'), FACULTY_ID, {
      department: 'CS',
    });
  });

  it('rejects a malformed id', async () => {
    const res = await patch('/api/v1/people/faculty/not-a-uuid', { department: 'CS' }, admin());

    expect(res.status).toBe(400);
    expect(people.updateFaculty).not.toHaveBeenCalled();
  });

  it('maps a missing faculty member to 404', async () => {
    vi.mocked(people.updateFaculty).mockRejectedValueOnce(notFound('Faculty'));

    const res = await patch(
      `/api/v1/people/faculty/${FACULTY_ID}`,
      { department: 'CS' },
      admin()
    );

    expect(res.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Admin user management
// ---------------------------------------------------------------------------

describe('GET /api/v1/people/admin/users', () => {
  it('lists accounts for admins with default pagination and no role filter', async () => {
    const result = { data: [{ id: USER_ID, role: 'student' }], total: 1, page: 1, pageSize: 20 };
    vi.mocked(people.listAdminUsers).mockResolvedValueOnce(result as never);

    const res = await get('/api/v1/people/admin/users', admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(result);
    expect(people.listAdminUsers).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      { role: undefined }
    );
  });

  it('parses the role filter', async () => {
    vi.mocked(people.listAdminUsers).mockResolvedValueOnce({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get('/api/v1/people/admin/users?role=faculty', admin());

    expect(res.status).toBe(200);
    expect(people.listAdminUsers).toHaveBeenCalledWith(
      ctxFor('admin'),
      expect.anything(),
      { role: 'faculty' }
    );
  });

  it('blocks disabled admins at requireAuth', async () => {
    vi.mocked(isUserDisabled).mockResolvedValueOnce(true);

    const res = await get('/api/v1/people/admin/users', admin());

    expect(res.status).toBe(403);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'ACCOUNT_DISABLED',
        message: 'This account has been disabled. Contact an administrator.',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(people.listAdminUsers).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/v1/people/admin/users/:id/role', () => {
  it('assigns a role and passes the fabricated profile flags through (P4)', async () => {
    const updated = {
      id: USER_ID,
      role: 'faculty',
      hasStudentProfile: false,
      hasFacultyProfile: false,
    };
    vi.mocked(people.setUserRole).mockResolvedValueOnce(updated as never);

    const res = await patch(
      `/api/v1/people/admin/users/${USER_ID}/role`,
      { role: 'faculty' },
      admin()
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: updated });
    expect(people.setUserRole).toHaveBeenCalledWith(ctxFor('admin'), USER_ID, 'faculty');
  });

  it('blocks self-demotion with 422 SELF_DEMOTION_BLOCKED (P2)', async () => {
    const res = await patch(
      `/api/v1/people/admin/users/${TEST_USER.id}/role`,
      { role: 'student' },
      admin()
    );

    expect(res.status).toBe(422);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'SELF_DEMOTION_BLOCKED',
        message: 'Admins cannot change their own role away from admin',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(people.setUserRole).not.toHaveBeenCalled();
  });

  it('allows an admin to re-assert their own admin role', async () => {
    vi.mocked(people.setUserRole).mockResolvedValueOnce({ id: TEST_USER.id, role: 'admin' } as never);

    const res = await patch(
      `/api/v1/people/admin/users/${TEST_USER.id}/role`,
      { role: 'admin' },
      admin()
    );

    expect(res.status).toBe(200);
    expect(people.setUserRole).toHaveBeenCalledWith(ctxFor('admin'), TEST_USER.id, 'admin');
  });

  it('rejects an unknown role value', async () => {
    const res = await patch(
      `/api/v1/people/admin/users/${USER_ID}/role`,
      { role: 'superadmin' },
      admin()
    );

    expect(res.status).toBe(400);
    expect(people.setUserRole).not.toHaveBeenCalled();
  });

  it('rejects a malformed user id', async () => {
    const res = await patch(
      '/api/v1/people/admin/users/not-a-uuid/role',
      { role: 'faculty' },
      admin()
    );

    expect(res.status).toBe(400);
    expect(people.setUserRole).not.toHaveBeenCalled();
  });

  it('maps a missing user to 404', async () => {
    vi.mocked(people.setUserRole).mockRejectedValueOnce(notFound('User'));

    const res = await patch(
      `/api/v1/people/admin/users/${USER_ID}/role`,
      { role: 'faculty' },
      admin()
    );

    expect(res.status).toBe(404);
  });
});

describe('POST /api/v1/people/admin/users', () => {
  const body = {
    name: 'New Faculty',
    email: 'new.faculty@example.com',
    password: 'password123',
    role: 'faculty',
    staffId: 'STF-9',
    department: 'CS',
  };

  it('provisions an account with the server-validated role and profile flags (P3/P4)', async () => {
    const created = {
      id: USER_ID,
      name: body.name,
      email: body.email,
      role: 'faculty',
      emailVerified: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      hasStudentProfile: false,
      hasFacultyProfile: true,
    };
    vi.mocked(people.createAccount).mockResolvedValueOnce(created as never);

    const res = await post('/api/v1/people/admin/users', body, admin());

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ user: created });
    expect(people.createAccount).toHaveBeenCalledWith(ctxFor('admin'), body);
  });

  it('strips unknown client-controlled fields before provisioning (P3)', async () => {
    vi.mocked(people.createAccount).mockResolvedValueOnce({ id: USER_ID } as never);

    const res = await post(
      '/api/v1/people/admin/users',
      { ...body, isAdmin: true, emailVerified: true },
      admin()
    );

    expect(res.status).toBe(201);
    expect(people.createAccount).toHaveBeenCalledWith(ctxFor('admin'), body);
  });

  it('rejects an invalid role or short password', async () => {
    const badRole = await post(
      '/api/v1/people/admin/users',
      { ...body, role: 'superadmin' },
      admin()
    );
    expect(badRole.status).toBe(400);

    const shortPassword = await post(
      '/api/v1/people/admin/users',
      { ...body, password: 'short' },
      admin()
    );
    expect(shortPassword.status).toBe(400);

    expect(people.createAccount).not.toHaveBeenCalled();
  });

  it('keeps duplicate-email conflicts in the 409 envelope', async () => {
    vi.mocked(people.createAccount).mockRejectedValueOnce(
      conflict('An account with this email already exists')
    );

    const res = await post('/api/v1/people/admin/users', body, admin());

    expect(res.status).toBe(409);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('CONFLICT');
  });
});

describe('POST /api/v1/people/admin/users/:id/disable', () => {
  it('disables the account through the service (session revocation is service-side)', async () => {
    const updated = { id: USER_ID, disabledAt: '2026-01-01T00:00:00.000Z' };
    vi.mocked(people.setAccountDisabled).mockResolvedValueOnce(updated as never);

    const res = await post(`/api/v1/people/admin/users/${USER_ID}/disable`, {}, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: updated });
    expect(people.setAccountDisabled).toHaveBeenCalledWith(ctxFor('admin'), USER_ID, true);
  });

  it('surfaces the service self-disable guard as 422 SELF_DISABLE_BLOCKED (P2)', async () => {
    vi.mocked(people.setAccountDisabled).mockRejectedValueOnce(
      business('SELF_DISABLE_BLOCKED', 'You cannot disable your own account')
    );

    const res = await post(
      `/api/v1/people/admin/users/${TEST_USER.id}/disable`,
      {},
      admin()
    );

    expect(res.status).toBe(422);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'SELF_DISABLE_BLOCKED',
        message: 'You cannot disable your own account',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
  });

  it('rejects a malformed id', async () => {
    const res = await post('/api/v1/people/admin/users/not-a-uuid/disable', {}, admin());

    expect(res.status).toBe(400);
    expect(people.setAccountDisabled).not.toHaveBeenCalled();
  });

  it('maps a missing user to 404', async () => {
    vi.mocked(people.setAccountDisabled).mockRejectedValueOnce(notFound('User'));

    const res = await post(`/api/v1/people/admin/users/${USER_ID}/disable`, {}, admin());

    expect(res.status).toBe(404);
  });
});

describe('POST /api/v1/people/admin/users/:id/enable', () => {
  it('enables the account through the service', async () => {
    const updated = { id: USER_ID, disabledAt: null };
    vi.mocked(people.setAccountDisabled).mockResolvedValueOnce(updated as never);

    const res = await post(`/api/v1/people/admin/users/${USER_ID}/enable`, {}, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: updated });
    expect(people.setAccountDisabled).toHaveBeenCalledWith(ctxFor('admin'), USER_ID, false);
  });

  it('rejects a malformed id', async () => {
    const res = await post('/api/v1/people/admin/users/not-a-uuid/enable', {}, admin());

    expect(res.status).toBe(400);
    expect(people.setAccountDisabled).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/v1/people/admin/users/:id', () => {
  it('deletes the account through the service', async () => {
    vi.mocked(people.deleteAccount).mockResolvedValueOnce(undefined);

    const res = await del(`/api/v1/people/admin/users/${USER_ID}`, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Account deleted' });
    expect(people.deleteAccount).toHaveBeenCalledWith(ctxFor('admin'), USER_ID);
  });

  it('surfaces the service self-delete guard as 422 SELF_DELETE_BLOCKED (P2)', async () => {
    vi.mocked(people.deleteAccount).mockRejectedValueOnce(
      business('SELF_DELETE_BLOCKED', 'You cannot delete your own account')
    );

    const res = await del(`/api/v1/people/admin/users/${TEST_USER.id}`, admin());

    expect(res.status).toBe(422);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('SELF_DELETE_BLOCKED');
  });

  it('rejects a malformed id', async () => {
    const res = await del('/api/v1/people/admin/users/not-a-uuid', admin());

    expect(res.status).toBe(400);
    expect(people.deleteAccount).not.toHaveBeenCalled();
  });

  it('maps a missing user to 404', async () => {
    vi.mocked(people.deleteAccount).mockRejectedValueOnce(notFound('User'));

    const res = await del(`/api/v1/people/admin/users/${USER_ID}`, admin());

    expect(res.status).toBe(404);
  });
});
