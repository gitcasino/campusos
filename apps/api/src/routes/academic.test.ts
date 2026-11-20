// Batch 5G — HTTP-level tests for all 14 Academic endpoints
// (/api/v1/academic, src/routes/academic.ts). The real registered application
// (src/index.ts) is driven via app.request(); global middleware, CSRF/CORS,
// requireAuth/requireRole, zod validators and the handlers all run for real.
//
// Boundaries stubbed: Better Auth (createAuth), the Neon client
// (createDbClient), the academic service (../services/academic), and lib/scope.
// Service business rules are owned by the approved Batch 4 tests; these tests
// pin route wiring, authorization, validation, response envelopes and exact
// service arguments.
//
// Production code is unchanged.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../index';
import * as academic from '../services/academic';
import * as scopeLib from '../lib/scope';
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
vi.mock('../services/academic');
vi.mock('../lib/scope');
vi.mock('../repositories/accounts');

installTestEnv();

// Hono's logger captures console.log at import time; install spies first.
vi.hoisted(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterAll(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  resetBoundaryStubs();
  vi.clearAllMocks();
  vi.mocked(isUserDisabled).mockReset().mockResolvedValue(false);
  vi.mocked(scopeLib.studentIdForUser).mockReset();
  vi.mocked(scopeLib.facultyIdForUser).mockReset();
  vi.mocked(scopeLib.requireStudentIdForUser).mockReset();
  vi.mocked(scopeLib.requireFacultyIdForUser).mockReset();
  vi.mocked(scopeLib.assertFacultyAssigned).mockReset();
  vi.mocked(academic.createCourse).mockReset();
  vi.mocked(academic.updateCourse).mockReset();
  vi.mocked(academic.listCourses).mockReset();
  vi.mocked(academic.createSubject).mockReset();
  vi.mocked(academic.updateSubject).mockReset();
  vi.mocked(academic.listSubjects).mockReset();
  vi.mocked(academic.createOffering).mockReset();
  vi.mocked(academic.deleteOffering).mockReset();
  vi.mocked(academic.listOfferings).mockReset();
  vi.mocked(academic.createFacultySubject).mockReset();
  vi.mocked(academic.deleteFacultySubject).mockReset();
  vi.mocked(academic.listFacultySubjects).mockReset();
});

// ---------------------------------------------------------------------------
// Fixtures and helpers
// ---------------------------------------------------------------------------

const COURSE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SUBJECT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OFFERING_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccdd';
const FACULTY_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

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

type Endpoint = { method: string; path: string; body?: unknown };

const allEndpoints: Endpoint[] = [
  { method: 'GET', path: '/api/v1/academic/courses' },
  { method: 'POST', path: '/api/v1/academic/courses', body: {} },
  { method: 'PATCH', path: `/api/v1/academic/courses/${COURSE_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/academic/courses/${COURSE_ID}` },
  { method: 'GET', path: '/api/v1/academic/subjects' },
  { method: 'POST', path: '/api/v1/academic/subjects', body: {} },
  { method: 'PATCH', path: `/api/v1/academic/subjects/${SUBJECT_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/academic/subjects/${SUBJECT_ID}` },
  { method: 'GET', path: '/api/v1/academic/subject-offerings' },
  { method: 'POST', path: '/api/v1/academic/subject-offerings', body: {} },
  { method: 'DELETE', path: `/api/v1/academic/subject-offerings/${OFFERING_ID}` },
  { method: 'GET', path: '/api/v1/academic/faculty-subjects' },
  { method: 'POST', path: '/api/v1/academic/faculty-subjects', body: {} },
  { method: 'DELETE', path: `/api/v1/academic/faculty-subjects/${OFFERING_ID}` },
];

describe('authentication — all Academic endpoints', () => {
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
// Authorization
// ---------------------------------------------------------------------------

const adminOnly: Endpoint[] = [
  { method: 'POST', path: '/api/v1/academic/courses', body: {} },
  { method: 'PATCH', path: `/api/v1/academic/courses/${COURSE_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/academic/courses/${COURSE_ID}` },
  { method: 'POST', path: '/api/v1/academic/subjects', body: {} },
  { method: 'PATCH', path: `/api/v1/academic/subjects/${SUBJECT_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/academic/subjects/${SUBJECT_ID}` },
  { method: 'POST', path: '/api/v1/academic/subject-offerings', body: {} },
  { method: 'DELETE', path: `/api/v1/academic/subject-offerings/${OFFERING_ID}` },
  { method: 'POST', path: '/api/v1/academic/faculty-subjects', body: {} },
  { method: 'DELETE', path: `/api/v1/academic/faculty-subjects/${OFFERING_ID}` },
];

describe('authorization — admin-only endpoints', () => {
  it.each(adminOnly)('$method $path → 403 FORBIDDEN for students', async ({ method, path, body }) => {
    const res = await request(method, path, body, student());

    expect(res.status).toBe(403);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'FORBIDDEN',
        message: 'Insufficient permissions',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
  });
});

// ---------------------------------------------------------------------------
// Shared authentication context
// ---------------------------------------------------------------------------

describe('authentication context', () => {
  it('hands the actor role to the service (one context for every route)', async () => {
    vi.mocked(academic.listCourses).mockResolvedValueOnce({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get('/api/v1/academic/courses', faculty());

    expect(res.status).toBe(200);
    expect(academic.listCourses).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'faculty', actorUserId: TEST_USER.id }),
      expect.anything(),
      expect.anything()
    );
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/academic/courses
// ---------------------------------------------------------------------------

describe('GET /api/v1/academic/courses', () => {
  it('admin lists all courses', async () => {
    const result = { data: [{ id: COURSE_ID }], total: 1, page: 1, pageSize: 20 };
    vi.mocked(academic.listCourses).mockResolvedValueOnce(result as never);

    const res = await get('/api/v1/academic/courses', admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(result);
    expect(academic.listCourses).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      { isActive: undefined }
    );
  });

  it('filters by isActive', async () => {
    vi.mocked(academic.listCourses).mockResolvedValueOnce({
      data: [{ id: COURSE_ID }],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get('/api/v1/academic/courses?isActive=true', admin());

    expect(res.status).toBe(200);
    expect(academic.listCourses).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      { isActive: true }
    );
  });

  it('filters inactive courses', async () => {
    vi.mocked(academic.listCourses).mockResolvedValueOnce({
      data: [{ id: COURSE_ID }],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get('/api/v1/academic/courses?isActive=false', admin());

    expect(res.status).toBe(200);
    expect(academic.listCourses).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      { isActive: false }
    );
  });

  it('student lists courses', async () => {
    vi.mocked(academic.listCourses).mockResolvedValueOnce({
      data: [{ id: COURSE_ID }],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get('/api/v1/academic/courses', student());

    expect(res.status).toBe(200);
    expect(academic.listCourses).toHaveBeenCalledWith(
      ctxFor('student'),
      expect.anything(),
      expect.anything()
    );
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/academic/courses
// ---------------------------------------------------------------------------

describe('POST /api/v1/academic/courses', () => {
  const body = {
    code: 'CS101',
    name: 'Introduction to Computer Science',
    description: 'Intro to CS',
    durationSemesters: 4,
    isActive: true,
  };

  it('admin creates a course', async () => {
    const created = { id: COURSE_ID, ...body };
    vi.mocked(academic.createCourse).mockResolvedValueOnce(created as never);

    const res = await post('/api/v1/academic/courses', body, admin());

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ course: created });
    expect(academic.createCourse).toHaveBeenCalledWith(ctxFor('admin'), body);
  });

  it('rejects invalid input', async () => {
    const res = await post('/api/v1/academic/courses', { ...body, durationSemesters: 0 }, admin());

    expect(res.status).toBe(400);
    expect(academic.createCourse).not.toHaveBeenCalled();
  });

  it('rejects non-admin', async () => {
    const res = await post('/api/v1/academic/courses', body, faculty());

    expect(res.status).toBe(403);
    expect(academic.createCourse).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/v1/academic/courses/:id
// ---------------------------------------------------------------------------

describe('PATCH /api/v1/academic/courses/:id', () => {
  it('admin updates a course', async () => {
    const updated = { id: COURSE_ID, name: 'Updated CS' };
    vi.mocked(academic.updateCourse).mockResolvedValueOnce(updated as never);

    const res = await patch(`/api/v1/academic/courses/${COURSE_ID}`, { name: 'Updated CS' }, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ course: updated });
    expect(academic.updateCourse).toHaveBeenCalledWith(ctxFor('admin'), COURSE_ID, { name: 'Updated CS' });
  });

  it('rejects a malformed id', async () => {
    const res = await patch('/api/v1/academic/courses/not-a-uuid', { name: 'Updated' }, admin());

    expect(res.status).toBe(400);
    expect(academic.updateCourse).not.toHaveBeenCalled();
  });

  it('not-found → 404', async () => {
    vi.mocked(academic.updateCourse).mockRejectedValueOnce(notFound('Program'));

    const res = await patch(`/api/v1/academic/courses/${COURSE_ID}`, { name: 'Updated' }, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Program not found');
  });
});

// ---------------------------------------------------------------------------
// DELETE /api/v1/academic/courses/:id
// ---------------------------------------------------------------------------

describe('DELETE /api/v1/academic/courses/:id', () => {
  it('admin archives a course', async () => {
    vi.mocked(academic.updateCourse).mockResolvedValueOnce({ id: COURSE_ID, isActive: false } as never);

    const res = await del(`/api/v1/academic/courses/${COURSE_ID}`, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ course: { id: COURSE_ID, isActive: false }, message: 'Program archived' });
    expect(academic.updateCourse).toHaveBeenCalledWith(ctxFor('admin'), COURSE_ID, { isActive: false });
  });

  it('rejects a malformed id', async () => {
    const res = await del('/api/v1/academic/courses/not-a-uuid', admin());

    expect(res.status).toBe(400);
    expect(academic.updateCourse).not.toHaveBeenCalled();
  });

  it('not-found → 404', async () => {
    vi.mocked(academic.updateCourse).mockRejectedValueOnce(notFound('Program'));

    const res = await del(`/api/v1/academic/courses/${COURSE_ID}`, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Program not found');
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/academic/subjects
// ---------------------------------------------------------------------------

describe('GET /api/v1/academic/subjects', () => {
  it('admin lists all subjects', async () => {
    const result = { data: [{ id: SUBJECT_ID }], total: 1, page: 1, pageSize: 20 };
    vi.mocked(academic.listSubjects).mockResolvedValueOnce(result as never);

    const res = await get('/api/v1/academic/subjects', admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(result);
    expect(academic.listSubjects).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      { isActive: undefined }
    );
  });

  it('filters inactive subjects', async () => {
    vi.mocked(academic.listSubjects).mockResolvedValueOnce({
      data: [{ id: SUBJECT_ID }],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get('/api/v1/academic/subjects?isActive=false', admin());

    expect(res.status).toBe(200);
    expect(academic.listSubjects).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      { isActive: false }
    );
  });

  it('falls back to default pagination for an invalid query', async () => {
    vi.mocked(academic.listSubjects).mockResolvedValueOnce({
      data: [{ id: SUBJECT_ID }],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get('/api/v1/academic/subjects?page=abc&pageSize=999', admin());

    expect(res.status).toBe(200);
    expect(academic.listSubjects).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      { isActive: undefined }
    );
  });

  it('student lists subjects', async () => {
    vi.mocked(academic.listSubjects).mockResolvedValueOnce({
      data: [{ id: SUBJECT_ID }],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get('/api/v1/academic/subjects', student());

    expect(res.status).toBe(200);
    expect(academic.listSubjects).toHaveBeenCalledWith(
      ctxFor('student'),
      expect.anything(),
      expect.anything()
    );
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/academic/subjects
// ---------------------------------------------------------------------------

describe('POST /api/v1/academic/subjects', () => {
  const body = {
    code: 'CS101',
    name: 'Introduction to Computer Science',
    description: 'Intro to CS',
    isActive: true,
  };

  it('admin creates a subject', async () => {
    const created = { id: SUBJECT_ID, ...body };
    vi.mocked(academic.createSubject).mockResolvedValueOnce(created as never);

    const res = await post('/api/v1/academic/subjects', body, admin());

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ subject: created });
    expect(academic.createSubject).toHaveBeenCalledWith(ctxFor('admin'), body);
  });

  it('rejects invalid input', async () => {
    const res = await post('/api/v1/academic/subjects', { ...body, code: '' }, admin());

    expect(res.status).toBe(400);
    expect(academic.createSubject).not.toHaveBeenCalled();
  });

  it('rejects non-admin', async () => {
    const res = await post('/api/v1/academic/subjects', body, faculty());

    expect(res.status).toBe(403);
    expect(academic.createSubject).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/v1/academic/subjects/:id
// ---------------------------------------------------------------------------

describe('PATCH /api/v1/academic/subjects/:id', () => {
  it('admin updates a subject', async () => {
    const updated = { id: SUBJECT_ID, name: 'Updated CS' };
    vi.mocked(academic.updateSubject).mockResolvedValueOnce(updated as never);

    const res = await patch(`/api/v1/academic/subjects/${SUBJECT_ID}`, { name: 'Updated CS' }, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ subject: updated });
    expect(academic.updateSubject).toHaveBeenCalledWith(ctxFor('admin'), SUBJECT_ID, { name: 'Updated CS' });
  });

  it('rejects a malformed id', async () => {
    const res = await patch('/api/v1/academic/subjects/not-a-uuid', { name: 'Updated' }, admin());

    expect(res.status).toBe(400);
    expect(academic.updateSubject).not.toHaveBeenCalled();
  });

  it('not-found → 404', async () => {
    vi.mocked(academic.updateSubject).mockRejectedValueOnce(notFound('Subject'));

    const res = await patch(`/api/v1/academic/subjects/${SUBJECT_ID}`, { name: 'Updated' }, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Subject not found');
  });
});

// ---------------------------------------------------------------------------
// DELETE /api/v1/academic/subjects/:id
// ---------------------------------------------------------------------------

describe('DELETE /api/v1/academic/subjects/:id', () => {
  it('admin archives a subject', async () => {
    vi.mocked(academic.updateSubject).mockResolvedValueOnce({ id: SUBJECT_ID, isActive: false } as never);

    const res = await del(`/api/v1/academic/subjects/${SUBJECT_ID}`, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ subject: { id: SUBJECT_ID, isActive: false }, message: 'Subject archived' });
    expect(academic.updateSubject).toHaveBeenCalledWith(ctxFor('admin'), SUBJECT_ID, { isActive: false });
  });

  it('rejects a malformed id', async () => {
    const res = await del('/api/v1/academic/subjects/not-a-uuid', admin());

    expect(res.status).toBe(400);
    expect(academic.updateSubject).not.toHaveBeenCalled();
  });

  it('not-found → 404', async () => {
    vi.mocked(academic.updateSubject).mockRejectedValueOnce(notFound('Subject'));

    const res = await del(`/api/v1/academic/subjects/${SUBJECT_ID}`, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Subject not found');
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/academic/subject-offerings
// ---------------------------------------------------------------------------

describe('GET /api/v1/academic/subject-offerings', () => {
  it('admin lists all offerings', async () => {
    const result = { data: [{ id: OFFERING_ID }], total: 1, page: 1, pageSize: 20 };
    vi.mocked(academic.listOfferings).mockResolvedValueOnce(result as never);

    const res = await get('/api/v1/academic/subject-offerings', admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(result);
    expect(academic.listOfferings).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      { courseId: undefined, subjectId: undefined, semester: undefined }
    );
  });

  it('filters by courseId, subjectId, semester', async () => {
    vi.mocked(academic.listOfferings).mockResolvedValueOnce({
      data: [{ id: OFFERING_ID }],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get(`/api/v1/academic/subject-offerings?courseId=${COURSE_ID}&subjectId=${SUBJECT_ID}&semester=1`, admin());

    expect(res.status).toBe(200);
    expect(academic.listOfferings).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      { courseId: COURSE_ID, subjectId: SUBJECT_ID, semester: 1 }
    );
  });

  it('student lists offerings', async () => {
    vi.mocked(academic.listOfferings).mockResolvedValueOnce({
      data: [{ id: OFFERING_ID }],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get('/api/v1/academic/subject-offerings', student());

    expect(res.status).toBe(200);
    expect(academic.listOfferings).toHaveBeenCalledWith(
      ctxFor('student'),
      expect.anything(),
      expect.anything()
    );
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/academic/subject-offerings
// ---------------------------------------------------------------------------

describe('POST /api/v1/academic/subject-offerings', () => {
  const body = {
    courseId: COURSE_ID,
    subjectId: SUBJECT_ID,
    semester: 1,
    isRequired: true,
    credits: 3,
  };

  it('admin creates an offering', async () => {
    const created = { id: OFFERING_ID, ...body };
    vi.mocked(academic.createOffering).mockResolvedValueOnce(created as never);

    const res = await post('/api/v1/academic/subject-offerings', body, admin());

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ offering: created });
    expect(academic.createOffering).toHaveBeenCalledWith(ctxFor('admin'), body);
  });

  it('rejects a semester below the schema minimum', async () => {
    const res = await post('/api/v1/academic/subject-offerings', { ...body, semester: 0 }, admin());

    expect(res.status).toBe(400);
    expect(academic.createOffering).not.toHaveBeenCalled();
  });

  it('propagates SEMESTER_OUT_OF_RANGE from the service', async () => {
    vi.mocked(academic.createOffering).mockRejectedValueOnce(
      business('SEMESTER_OUT_OF_RANGE', 'Semester must be between 1 and 4 for CS101')
    );

    const res = await post('/api/v1/academic/subject-offerings', body, admin());

    expect(res.status).toBe(422);
    expect(await readJson<ApiErrorBody>(res)).toMatchObject({
      error: { code: 'SEMESTER_OUT_OF_RANGE', message: 'Semester must be between 1 and 4 for CS101' },
    });
    expect(academic.createOffering).toHaveBeenCalledWith(ctxFor('admin'), body);
  });

  it('duplicate offering → 409 CONFLICT', async () => {
    vi.mocked(academic.createOffering).mockRejectedValueOnce(
      conflict('This subject is already offered in that program/semester')
    );

    const res = await post('/api/v1/academic/subject-offerings', body, admin());

    expect(res.status).toBe(409);
    expect(await readJson<ApiErrorBody>(res)).toMatchObject({
      error: {
        code: 'CONFLICT',
        message: 'This subject is already offered in that program/semester',
      },
    });
    expect(academic.createOffering).toHaveBeenCalledWith(ctxFor('admin'), body);
  });
});

// ---------------------------------------------------------------------------
// DELETE /api/v1/academic/subject-offerings/:id
// ---------------------------------------------------------------------------

describe('DELETE /api/v1/academic/subject-offerings/:id', () => {
  it('admin deletes an offering', async () => {
    vi.mocked(academic.deleteOffering).mockResolvedValueOnce(undefined);

    const res = await del(`/api/v1/academic/subject-offerings/${OFFERING_ID}`, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Offering removed' });
    expect(academic.deleteOffering).toHaveBeenCalledWith(ctxFor('admin'), OFFERING_ID);
  });

  it('rejects a malformed id', async () => {
    const res = await del('/api/v1/academic/subject-offerings/not-a-uuid', admin());

    expect(res.status).toBe(400);
    expect(academic.deleteOffering).not.toHaveBeenCalled();
  });

  it('not-found → 404', async () => {
    vi.mocked(academic.deleteOffering).mockRejectedValueOnce(notFound('Offering'));

    const res = await del(`/api/v1/academic/subject-offerings/${OFFERING_ID}`, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Offering not found');
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/academic/faculty-subjects
// ---------------------------------------------------------------------------

describe('GET /api/v1/academic/faculty-subjects', () => {
  it('admin lists all faculty-subject assignments', async () => {
    const result = { data: [{ id: OFFERING_ID }], total: 1, page: 1, pageSize: 20 };
    vi.mocked(academic.listFacultySubjects).mockResolvedValueOnce(result as never);

    const res = await get('/api/v1/academic/faculty-subjects', admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(result);
    expect(academic.listFacultySubjects).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      { facultyId: undefined, subjectId: undefined }
    );
  });

  it('faculty lists own subject assignments', async () => {
    vi.mocked(scopeLib.requireFacultyIdForUser).mockResolvedValueOnce(FACULTY_ID);
    vi.mocked(academic.listFacultySubjects).mockResolvedValueOnce({
      data: [{ id: OFFERING_ID }],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get('/api/v1/academic/faculty-subjects', faculty());

    expect(res.status).toBe(200);
    expect(scopeLib.requireFacultyIdForUser).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
    expect(academic.listFacultySubjects).toHaveBeenCalledWith(
      ctxFor('faculty'),
      { page: 1, pageSize: 20, q: undefined },
      { facultyId: FACULTY_ID, subjectId: undefined }
    );
  });

  it('student → 403 FORBIDDEN', async () => {
    const res = await get('/api/v1/academic/faculty-subjects', student());

    expect(res.status).toBe(403);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'FORBIDDEN',
        message: 'Insufficient permissions',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(academic.listFacultySubjects).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/academic/faculty-subjects
// ---------------------------------------------------------------------------

describe('POST /api/v1/academic/faculty-subjects', () => {
  const body = {
    facultyId: FACULTY_ID,
    subjectId: SUBJECT_ID,
  };

  it('admin creates a faculty-subject assignment', async () => {
    const created = { id: OFFERING_ID, ...body };
    vi.mocked(academic.createFacultySubject).mockResolvedValueOnce(created as never);

    const res = await post('/api/v1/academic/faculty-subjects', body, admin());

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ facultySubject: created });
    expect(academic.createFacultySubject).toHaveBeenCalledWith(ctxFor('admin'), body);
  });

  it('rejects invalid input', async () => {
    const res = await post('/api/v1/academic/faculty-subjects', { ...body, facultyId: 'not-a-uuid' }, admin());

    expect(res.status).toBe(400);
    expect(academic.createFacultySubject).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// DELETE /api/v1/academic/faculty-subjects/:id
// ---------------------------------------------------------------------------

describe('DELETE /api/v1/academic/faculty-subjects/:id', () => {
  it('admin deletes a faculty-subject assignment', async () => {
    vi.mocked(academic.deleteFacultySubject).mockResolvedValueOnce(undefined);

    const res = await del(`/api/v1/academic/faculty-subjects/${OFFERING_ID}`, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Assignment removed' });
    expect(academic.deleteFacultySubject).toHaveBeenCalledWith(ctxFor('admin'), OFFERING_ID);
  });

  it('rejects a malformed id', async () => {
    const res = await del('/api/v1/academic/faculty-subjects/not-a-uuid', admin());

    expect(res.status).toBe(400);
    expect(academic.deleteFacultySubject).not.toHaveBeenCalled();
  });

  it('not-found → 404', async () => {
    vi.mocked(academic.deleteFacultySubject).mockRejectedValueOnce(notFound('Faculty subject'));

    const res = await del(`/api/v1/academic/faculty-subjects/${OFFERING_ID}`, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Faculty subject not found');
  });
});
