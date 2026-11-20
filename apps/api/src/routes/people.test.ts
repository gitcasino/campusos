// HTTP-level tests for People endpoints (/api/v1/people, src/routes/people.ts).
// The real registered application (src/index.ts) is driven via app.request():
// global middleware, CSRF/CORS, requireAuth/requireRole, zod validators and
// handlers all run for real. Boundaries stubbed: Better Auth, the Neon client,
// the people service and the accounts repository (for requireAuth's disabled
// lookup). Service business rules are owned by the service tests.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../index';
import * as people from '../services/people';
import { isUserDisabled } from '../repositories/accounts';
import { business, notFound } from '../lib/errors';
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
  vi.mocked(people.updateStudent).mockReset();
  vi.mocked(people.archiveStudent).mockReset();
  vi.mocked(people.listFaculty).mockReset();
  vi.mocked(people.getFaculty).mockReset();
  vi.mocked(people.updateFaculty).mockReset();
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
// Authentication: every retained endpoint rejects anonymous access
// ---------------------------------------------------------------------------

type Endpoint = { method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; path: string; body?: unknown };

const allEndpoints: Endpoint[] = [
  { method: 'GET', path: '/api/v1/people/profile' },
  { method: 'PATCH', path: '/api/v1/people/profile', body: {} },
  { method: 'GET', path: '/api/v1/people/students' },
  { method: 'GET', path: '/api/v1/people/students/me' },
  { method: 'GET', path: `/api/v1/people/students/${STUDENT_ID}` },
  { method: 'PATCH', path: `/api/v1/people/students/${STUDENT_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/people/students/${STUDENT_ID}` },
  { method: 'GET', path: '/api/v1/people/faculty' },
  { method: 'GET', path: `/api/v1/people/faculty/${FACULTY_ID}` },
  { method: 'PATCH', path: `/api/v1/people/faculty/${FACULTY_ID}`, body: {} },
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
  { method: 'PATCH', path: `/api/v1/people/students/${STUDENT_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/people/students/${STUDENT_ID}` },
  { method: 'PATCH', path: `/api/v1/people/faculty/${FACULTY_ID}`, body: {} },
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
// Removed provisioning and account lifecycle endpoints
// ---------------------------------------------------------------------------

const removedEndpoints: Endpoint[] = [
  { method: 'POST', path: '/api/v1/people/students', body: { userId: USER_ID } },
  { method: 'POST', path: '/api/v1/people/faculty', body: { userId: USER_ID } },
  { method: 'GET', path: '/api/v1/people/admin/users' },
  { method: 'PATCH', path: `/api/v1/people/admin/users/${USER_ID}/role`, body: { role: 'admin' } },
  { method: 'POST', path: '/api/v1/people/admin/users', body: { userId: USER_ID } },
  { method: 'POST', path: `/api/v1/people/admin/users/${USER_ID}/disable` },
  { method: 'POST', path: `/api/v1/people/admin/users/${USER_ID}/enable` },
  { method: 'DELETE', path: `/api/v1/people/admin/users/${USER_ID}` },
];

describe('removed provisioning and account lifecycle endpoints', () => {
  it.each(removedEndpoints)('$method $path → 404 without calling a service', async (endpoint) => {
    const res = await request(endpoint.method, endpoint.path, endpoint.body, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('NOT_FOUND');
    for (const service of [
      people.getOwnProfile,
      people.updateOwnProfile,
      people.searchStudents,
      people.getOwnStudent,
      people.getStudent,
      people.updateStudent,
      people.archiveStudent,
      people.listFaculty,
      people.getFaculty,
      people.updateFaculty,
    ]) {
      expect(service).not.toHaveBeenCalled();
    }
  });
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

  it('cannot target another user: client-supplied ids are stripped', async () => {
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

  it('silently falls back to defaults for invalid pagination', async () => {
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

  it('coerces numeric filters with bare Number() (NaN reaches the service)', async () => {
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
