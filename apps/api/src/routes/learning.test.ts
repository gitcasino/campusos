// Batch 5F — HTTP-level tests for all 16 Learning endpoints
// (/api/v1/learning, src/routes/learning.ts). The real registered application
// (src/index.ts) is driven via app.request(): global middleware, CSRF/CORS,
// requireAuth/requireRole, zod validators and the handlers all run for real.
//
// Boundaries stubbed: Better Auth (createAuth), the Neon client
// (createDbClient), the learning service (../services/learning), the learning
// repository (../repositories/learning), the academic repository
// (../repositories/academic), the people repository (../repositories/people)
// and lib/scope. Service business rules are owned by the approved Batch 4
// tests; these tests pin route wiring, authorization, validation, response
// envelopes and exact collaborator arguments.
//
// Production code is unchanged.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../index';
import * as learning from '../services/learning';
import * as learningRepo from '../repositories/learning';
import * as academicRepo from '../repositories/academic';
import * as peopleRepo from '../repositories/people';
import * as scopeLib from '../lib/scope';
import { isUserDisabled } from '../repositories/accounts';
import { business, conflict, forbidden, notFound } from '../lib/errors';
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
vi.mock('../services/learning');
vi.mock('../repositories/learning');
vi.mock('../repositories/academic');
vi.mock('../repositories/people');
vi.mock('../lib/scope');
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
  vi.mocked(scopeLib.studentIdForUser).mockReset();
  vi.mocked(scopeLib.facultyIdForUser).mockReset();
  vi.mocked(scopeLib.requireStudentIdForUser).mockReset();
  vi.mocked(scopeLib.requireFacultyIdForUser).mockReset();
  vi.mocked(scopeLib.assertFacultyAssigned).mockReset();
  vi.mocked(learning.createResult).mockReset();
  vi.mocked(learning.updateResult).mockReset();
  vi.mocked(learning.deleteResult).mockReset();
  vi.mocked(learning.listResultsForFaculty).mockReset();
  vi.mocked(learning.createNote).mockReset();
  vi.mocked(learning.updateNote).mockReset();
  vi.mocked(learning.deleteNote).mockReset();
  vi.mocked(learning.createAssignment).mockReset();
  vi.mocked(learning.updateAssignment).mockReset();
  vi.mocked(learning.deleteAssignment).mockReset();
  vi.mocked(learning.upsertOwnSubmission).mockReset();
  vi.mocked(learning.getOwnSubmission).mockReset();
  vi.mocked(learning.gradeSubmission).mockReset();
  vi.mocked(learningRepo.listResults).mockReset();
  vi.mocked(learningRepo.getResultById).mockReset();
  vi.mocked(learningRepo.listNotes).mockReset();
  vi.mocked(learningRepo.listAssignments).mockReset();
  vi.mocked(learningRepo.getAssignmentById).mockReset();
  vi.mocked(learningRepo.listSubmissions).mockReset();
  vi.mocked(learningRepo.getSubmissionById).mockReset();
  vi.mocked(academicRepo.subjectIdsForFaculty).mockReset();
  vi.mocked(peopleRepo.getStudentById).mockReset();
});

// ---------------------------------------------------------------------------
// Fixtures and helpers
// ---------------------------------------------------------------------------

const STUDENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FACULTY_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SUBJECT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const COURSE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ASSIGNMENT_ID = '55555555-5555-4555-8555-555555555555';
const SUBMISSION_ID = '22222222-2222-4222-8222-222222222222';
const RESULT_ID = '33333333-3333-4333-8333-333333333333';
const NOTE_ID = '44444444-4444-4444-8444-444444444444';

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

type Endpoint = { method: string; path: string; body?: unknown };

const allEndpoints: Endpoint[] = [
  { method: 'GET', path: '/api/v1/learning/results' },
  { method: 'POST', path: '/api/v1/learning/results', body: {} },
  { method: 'PATCH', path: `/api/v1/learning/results/${RESULT_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/learning/results/${RESULT_ID}` },
  { method: 'GET', path: '/api/v1/learning/notes' },
  { method: 'POST', path: '/api/v1/learning/notes', body: {} },
  { method: 'PATCH', path: `/api/v1/learning/notes/${NOTE_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/learning/notes/${NOTE_ID}` },
  { method: 'GET', path: '/api/v1/learning/assignments' },
  { method: 'POST', path: '/api/v1/learning/assignments', body: {} },
  { method: 'PATCH', path: `/api/v1/learning/assignments/${ASSIGNMENT_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/learning/assignments/${ASSIGNMENT_ID}` },
  { method: 'GET', path: '/api/v1/learning/submissions' },
  { method: 'POST', path: '/api/v1/learning/submissions', body: {} },
  { method: 'GET', path: `/api/v1/learning/submissions/${SUBMISSION_ID}` },
  { method: 'PATCH', path: `/api/v1/learning/submissions/${SUBMISSION_ID}/grade`, body: {} },
];

describe('authentication — all Learning endpoints', () => {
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

const staffWrites: Endpoint[] = [
  { method: 'POST', path: '/api/v1/learning/results', body: {} },
  { method: 'PATCH', path: `/api/v1/learning/results/${RESULT_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/learning/results/${RESULT_ID}` },
  { method: 'POST', path: '/api/v1/learning/notes', body: {} },
  { method: 'PATCH', path: `/api/v1/learning/notes/${NOTE_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/learning/notes/${NOTE_ID}` },
  { method: 'POST', path: '/api/v1/learning/assignments', body: {} },
  { method: 'PATCH', path: `/api/v1/learning/assignments/${ASSIGNMENT_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/learning/assignments/${ASSIGNMENT_ID}` },
  { method: 'PATCH', path: `/api/v1/learning/submissions/${SUBMISSION_ID}/grade`, body: {} },
];

describe('authorization — students are denied staff writes', () => {
  it.each(staffWrites)('$method $path → 403 FORBIDDEN', async ({ method, path, body }) => {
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

describe('authorization — admin-only result deletion', () => {
  it('faculty cannot delete results', async () => {
    const res = await del(`/api/v1/learning/results/${RESULT_ID}`, faculty());

    expect(res.status).toBe(403);
    expect(learning.deleteResult).not.toHaveBeenCalled();
  });
});

describe('authorization — submission creation is student-only', () => {
  it.each([admin(), faculty()])('staff cannot create submissions', async (headers) => {
    const res = await post(
      '/api/v1/learning/submissions',
      { assignmentId: ASSIGNMENT_ID, content: 'Answer' },
      headers
    );

    expect(res.status).toBe(403);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'FORBIDDEN',
        message: 'Insufficient permissions',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(learning.upsertOwnSubmission).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/learning/results
// ---------------------------------------------------------------------------

describe('GET /api/v1/learning/results', () => {
  it('admin lists all results with pagination and filters', async () => {
    const rows = [{ id: RESULT_ID }];
    vi.mocked(learningRepo.listResults).mockResolvedValueOnce({ rows, total: 1 } as never);

    const res = await get(
      `/api/v1/learning/results?page=2&pageSize=50&q=ada&studentId=${STUDENT_ID}&subjectId=${SUBJECT_ID}&academicTerm=2026-S1`,
      admin()
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: rows, total: 1, page: 2, pageSize: 50 });
    expect(learningRepo.listResults).toHaveBeenCalledWith(
      getDbStub(),
      { page: 2, pageSize: 50, q: 'ada' },
      { studentId: STUDENT_ID, subjectId: SUBJECT_ID, academicTerm: '2026-S1' }
    );
  });

  it('falls back to default pagination when the query is invalid', async () => {
    vi.mocked(learningRepo.listResults).mockResolvedValueOnce({
      rows: [],
      total: 0,
    } as never);

    const res = await get('/api/v1/learning/results?page=0&pageSize=999', admin());

    expect(res.status).toBe(200);
    expect(learningRepo.listResults).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      { studentId: undefined, subjectId: undefined, academicTerm: undefined }
    );
  });

  it('faculty lists results through the scoped service', async () => {
    vi.mocked(learning.listResultsForFaculty).mockResolvedValueOnce({
      data: [{ id: RESULT_ID }],
      total: 1,
      page: 2,
      pageSize: 10,
    } as never);

    const res = await get(
      `/api/v1/learning/results?page=2&pageSize=10&subjectId=${SUBJECT_ID}&academicTerm=2026-S1`,
      faculty()
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: [{ id: RESULT_ID }],
      total: 1,
      page: 2,
      pageSize: 10,
    });
    expect(learning.listResultsForFaculty).toHaveBeenCalledWith(
      ctxFor('faculty'),
      TEST_USER.id,
      { page: 2, pageSize: 10, q: undefined },
      { subjectId: SUBJECT_ID, academicTerm: '2026-S1' }
    );
    expect(learningRepo.listResults).not.toHaveBeenCalled();
  });

  it('students receive only their own published results with internal state stripped', async () => {
    const row = {
      id: RESULT_ID,
      studentId: STUDENT_ID,
      subjectId: SUBJECT_ID,
      subjectCode: 'CS101',
      subjectName: 'Introduction to CS',
      studentName: 'Ada Lovelace',
      registrationNumber: 'REG-001',
      academicTerm: '2026-S1',
      assessmentType: 'exam',
      marksObtained: '85',
      maxMarks: '100',
      grade: 'A',
      publicationState: 'published',
      publishedAt: '2026-02-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    };
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(STUDENT_ID);
    vi.mocked(learningRepo.listResults).mockResolvedValueOnce({ rows: [row], total: 1 } as never);

    const res = await get('/api/v1/learning/results?academicTerm=2026-S1', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: [
        {
          id: RESULT_ID,
          subjectCode: 'CS101',
          subjectName: 'Introduction to CS',
          academicTerm: '2026-S1',
          assessmentType: 'exam',
          marksObtained: '85',
          maxMarks: '100',
          grade: 'A',
          publishedAt: '2026-02-01T00:00:00.000Z',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    expect(scopeLib.studentIdForUser).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
    expect(learningRepo.listResults).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      { studentId: STUDENT_ID, publicationState: 'published', academicTerm: '2026-S1' }
    );
  });

  it('students may omit the academic term filter', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(STUDENT_ID);
    vi.mocked(learningRepo.listResults).mockResolvedValueOnce({ rows: [], total: 0 } as never);

    const res = await get('/api/v1/learning/results', student());

    expect(res.status).toBe(200);
    expect(learningRepo.listResults).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      { studentId: STUDENT_ID, publicationState: 'published', academicTerm: undefined }
    );
  });

  it('students without a profile receive an empty first page', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(null);

    const res = await get('/api/v1/learning/results?page=3&pageSize=10', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [], total: 0, page: 1, pageSize: 10 });
    expect(learningRepo.listResults).not.toHaveBeenCalled();
  });

  it('maps a missing faculty profile to 404', async () => {
    vi.mocked(learning.listResultsForFaculty).mockRejectedValueOnce(
      notFound('Faculty profile for this account')
    );

    const res = await get('/api/v1/learning/results', faculty());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe(
      'Faculty profile for this account not found'
    );
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/learning/results
// ---------------------------------------------------------------------------

describe('POST /api/v1/learning/results', () => {
  const body = {
    studentId: STUDENT_ID,
    subjectId: SUBJECT_ID,
    academicTerm: '2026-S1',
    assessmentType: 'exam',
    marksObtained: 85,
    maxMarks: 100,
  };

  it('admin creates a result', async () => {
    const created = { id: RESULT_ID, ...body };
    vi.mocked(learning.createResult).mockResolvedValueOnce(created as never);

    const res = await post('/api/v1/learning/results', body, admin());

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ result: created });
    expect(learning.createResult).toHaveBeenCalledWith(ctxFor('admin'), body);
    expect(scopeLib.requireFacultyIdForUser).not.toHaveBeenCalled();
  });

  it('faculty creates a result after the subject-assignment check', async () => {
    vi.mocked(scopeLib.requireFacultyIdForUser).mockResolvedValueOnce(FACULTY_ID);
    vi.mocked(scopeLib.assertFacultyAssigned).mockResolvedValueOnce(undefined);
    const created = { id: RESULT_ID, ...body };
    vi.mocked(learning.createResult).mockResolvedValueOnce(created as never);

    const res = await post('/api/v1/learning/results', body, faculty());

    expect(res.status).toBe(201);
    expect(scopeLib.requireFacultyIdForUser).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
    expect(scopeLib.assertFacultyAssigned).toHaveBeenCalledWith(
      getDbStub(),
      FACULTY_ID,
      SUBJECT_ID
    );
    expect(learning.createResult).toHaveBeenCalledWith(ctxFor('faculty'), body);
  });

  it('faculty cannot create a result for an unassigned subject', async () => {
    vi.mocked(scopeLib.requireFacultyIdForUser).mockResolvedValueOnce(FACULTY_ID);
    vi.mocked(scopeLib.assertFacultyAssigned).mockRejectedValueOnce(
      forbidden('Not assigned to this subject')
    );

    const res = await post('/api/v1/learning/results', body, faculty());

    expect(res.status).toBe(403);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('FORBIDDEN');
    expect(learning.createResult).not.toHaveBeenCalled();
  });

  it('rejects invalid result input', async () => {
    const res = await post('/api/v1/learning/results', { ...body, maxMarks: 0 }, admin());

    expect(res.status).toBe(400);
    const parsed = (await res.json()) as ValidationErrorBody;
    expect(parsed.error.code).toBe('VALIDATION_FAILED');
    expect(learning.createResult).not.toHaveBeenCalled();
  });

  it('propagates service business-rule failures as 422', async () => {
    vi.mocked(learning.createResult).mockRejectedValueOnce(
      business('MARKS_EXCEED_MAXIMUM', 'Marks obtained cannot exceed maximum marks')
    );

    const res = await post(
      '/api/v1/learning/results',
      { ...body, marksObtained: 120 },
      admin()
    );

    expect(res.status).toBe(422);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'MARKS_EXCEED_MAXIMUM',
        message: 'Marks obtained cannot exceed maximum marks',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/v1/learning/results/:id
// ---------------------------------------------------------------------------

describe('PATCH /api/v1/learning/results/:id', () => {
  it('admin updates a result, including publication state', async () => {
    const body = { marksObtained: 91, publicationState: 'published' };
    const updated = { id: RESULT_ID, ...body };
    vi.mocked(learning.updateResult).mockResolvedValueOnce(updated as never);

    const res = await patch(`/api/v1/learning/results/${RESULT_ID}`, body, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: updated });
    expect(learning.updateResult).toHaveBeenCalledWith(ctxFor('admin'), RESULT_ID, body);
  });

  it('faculty updates a result for an assigned subject', async () => {
    const body = { marksObtained: 91 };
    const updated = { id: RESULT_ID, ...body };
    vi.mocked(learningRepo.getResultById).mockResolvedValueOnce({
      id: RESULT_ID,
      subjectId: SUBJECT_ID,
    } as never);
    vi.mocked(scopeLib.requireFacultyIdForUser).mockResolvedValueOnce(FACULTY_ID);
    vi.mocked(scopeLib.assertFacultyAssigned).mockResolvedValueOnce(undefined);
    vi.mocked(learning.updateResult).mockResolvedValueOnce(updated as never);

    const res = await patch(`/api/v1/learning/results/${RESULT_ID}`, body, faculty());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: updated });
    expect(learningRepo.getResultById).toHaveBeenCalledWith(getDbStub(), RESULT_ID);
    expect(scopeLib.requireFacultyIdForUser).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
    expect(scopeLib.assertFacultyAssigned).toHaveBeenCalledWith(
      getDbStub(),
      FACULTY_ID,
      SUBJECT_ID
    );
    expect(learning.updateResult).toHaveBeenCalledWith(ctxFor('faculty'), RESULT_ID, body);
  });

  it('faculty gets 404 for a result they cannot resolve', async () => {
    vi.mocked(learningRepo.getResultById).mockResolvedValueOnce(null as never);

    const res = await patch(
      `/api/v1/learning/results/${RESULT_ID}`,
      { marksObtained: 91 },
      faculty()
    );

    expect(res.status).toBe(404);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Result not found',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(scopeLib.requireFacultyIdForUser).not.toHaveBeenCalled();
    expect(learning.updateResult).not.toHaveBeenCalled();
  });

  it('faculty cannot update a result belonging to another subject', async () => {
    vi.mocked(learningRepo.getResultById).mockResolvedValueOnce({
      id: RESULT_ID,
      subjectId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    } as never);
    vi.mocked(scopeLib.requireFacultyIdForUser).mockResolvedValueOnce(FACULTY_ID);
    vi.mocked(scopeLib.assertFacultyAssigned).mockRejectedValueOnce(
      forbidden('Not assigned to this subject')
    );

    const res = await patch(
      `/api/v1/learning/results/${RESULT_ID}`,
      { marksObtained: 91 },
      faculty()
    );

    expect(res.status).toBe(403);
    expect(learning.updateResult).not.toHaveBeenCalled();
  });

  it('rejects a malformed id before reading the resource', async () => {
    const res = await patch('/api/v1/learning/results/not-a-uuid', { marksObtained: 91 }, admin());

    expect(res.status).toBe(400);
    expect(learningRepo.getResultById).not.toHaveBeenCalled();
    expect(learning.updateResult).not.toHaveBeenCalled();
  });

  it('rejects an invalid publication state', async () => {
    const res = await patch(
      `/api/v1/learning/results/${RESULT_ID}`,
      { publicationState: 'hidden' },
      admin()
    );

    expect(res.status).toBe(400);
    expect(learning.updateResult).not.toHaveBeenCalled();
  });

  it('maps a missing result to 404', async () => {
    vi.mocked(learning.updateResult).mockRejectedValueOnce(notFound('Result'));

    const res = await patch(
      `/api/v1/learning/results/${RESULT_ID}`,
      { marksObtained: 91 },
      admin()
    );

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Result not found');
  });
});

// ---------------------------------------------------------------------------
// DELETE /api/v1/learning/results/:id
// ---------------------------------------------------------------------------

describe('DELETE /api/v1/learning/results/:id', () => {
  it('admin deletes a result', async () => {
    vi.mocked(learning.deleteResult).mockResolvedValueOnce(undefined);

    const res = await del(`/api/v1/learning/results/${RESULT_ID}`, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Result deleted' });
    expect(learning.deleteResult).toHaveBeenCalledWith(ctxFor('admin'), RESULT_ID);
  });

  it('rejects a malformed id', async () => {
    const res = await del('/api/v1/learning/results/not-a-uuid', admin());

    expect(res.status).toBe(400);
    expect(learning.deleteResult).not.toHaveBeenCalled();
  });

  it('maps a missing result to 404', async () => {
    vi.mocked(learning.deleteResult).mockRejectedValueOnce(notFound('Result'));

    const res = await del(`/api/v1/learning/results/${RESULT_ID}`, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Result not found');
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/learning/notes
// ---------------------------------------------------------------------------

describe('GET /api/v1/learning/notes', () => {
  it('admin lists notes with all query filters', async () => {
    const rows = [{ id: NOTE_ID }];
    vi.mocked(learningRepo.listNotes).mockResolvedValueOnce({ rows, total: 1 } as never);

    const res = await get(
      `/api/v1/learning/notes?page=2&pageSize=10&q=lecture&subjectId=${SUBJECT_ID}&courseId=${COURSE_ID}&semester=2&publicationState=published`,
      admin()
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: rows, total: 1, page: 2, pageSize: 10 });
    expect(learningRepo.listNotes).toHaveBeenCalledWith(
      getDbStub(),
      { page: 2, pageSize: 10, q: 'lecture' },
      {
        subjectId: SUBJECT_ID,
        courseId: COURSE_ID,
        semester: 2,
        publicationState: 'published',
      }
    );
  });

  it('faculty lists notes restricted to assigned subjects', async () => {
    vi.mocked(scopeLib.requireFacultyIdForUser).mockResolvedValueOnce(FACULTY_ID);
    vi.mocked(academicRepo.subjectIdsForFaculty).mockResolvedValueOnce([SUBJECT_ID]);
    vi.mocked(learningRepo.listNotes).mockResolvedValueOnce({
      data: [{ id: NOTE_ID }],
      total: 1,
    } as never);

    const res = await get(
      `/api/v1/learning/notes?subjectId=${SUBJECT_ID}&courseId=${COURSE_ID}&semester=2`,
      faculty()
    );

    expect(res.status).toBe(200);
    expect(scopeLib.requireFacultyIdForUser).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
    expect(academicRepo.subjectIdsForFaculty).toHaveBeenCalledWith(getDbStub(), FACULTY_ID);
    expect(learningRepo.listNotes).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      {
        subjectId: SUBJECT_ID,
        subjectIds: [SUBJECT_ID],
        courseId: COURSE_ID,
        semester: 2,
      }
    );
  });

  it('faculty defaults omitted course and semester filters', async () => {
    vi.mocked(scopeLib.requireFacultyIdForUser).mockResolvedValueOnce(FACULTY_ID);
    vi.mocked(academicRepo.subjectIdsForFaculty).mockResolvedValueOnce([SUBJECT_ID]);
    vi.mocked(learningRepo.listNotes).mockResolvedValueOnce({ rows: [], total: 0 } as never);

    const res = await get('/api/v1/learning/notes', faculty());

    expect(res.status).toBe(200);
    expect(learningRepo.listNotes).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      {
        subjectId: undefined,
        subjectIds: [SUBJECT_ID],
        courseId: undefined,
        semester: undefined,
      }
    );
  });

  it('maps a missing faculty profile to 404', async () => {
    vi.mocked(scopeLib.requireFacultyIdForUser).mockRejectedValueOnce(
      notFound('Faculty profile for this account')
    );

    const res = await get('/api/v1/learning/notes', faculty());

    expect(res.status).toBe(404);
    expect(learningRepo.listNotes).not.toHaveBeenCalled();
  });

  it('students see only published notes for their program and semester', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(STUDENT_ID);
    vi.mocked(peopleRepo.getStudentById).mockResolvedValueOnce({
      student: { programId: COURSE_ID, currentSemester: 2 },
      programName: 'Computer Science',
    } as never);
    vi.mocked(learningRepo.listNotes).mockResolvedValueOnce({
      data: [{ id: NOTE_ID }],
      total: 1,
    } as never);

    const res = await get('/api/v1/learning/notes', student());

    expect(res.status).toBe(200);
    expect(scopeLib.studentIdForUser).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
    expect(peopleRepo.getStudentById).toHaveBeenCalledWith(getDbStub(), STUDENT_ID);
    expect(learningRepo.listNotes).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      {
        subjectId: undefined,
        publicationState: 'published',
        courseId: COURSE_ID,
        semester: 2,
      }
    );
  });

  it('students without a profile receive an empty first page', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(null);

    const res = await get('/api/v1/learning/notes?page=4&pageSize=5', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [], total: 0, page: 1, pageSize: 5 });
    expect(learningRepo.listNotes).not.toHaveBeenCalled();
  });

  it('students with an incomplete cohort receive an empty first page', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(STUDENT_ID);
    vi.mocked(peopleRepo.getStudentById).mockResolvedValueOnce({
      student: { programId: null, currentSemester: 2 },
    } as never);

    const res = await get('/api/v1/learning/notes', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [], total: 0, page: 1, pageSize: 20 });
    expect(learningRepo.listNotes).not.toHaveBeenCalled();
  });

  it('students without a current semester receive an empty first page', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(STUDENT_ID);
    vi.mocked(peopleRepo.getStudentById).mockResolvedValueOnce({
      student: { programId: COURSE_ID, currentSemester: null },
    } as never);

    const res = await get('/api/v1/learning/notes', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [], total: 0, page: 1, pageSize: 20 });
    expect(learningRepo.listNotes).not.toHaveBeenCalled();
  });

  it('maps an unexpected repository failure to a generic 500 without leaking details', async () => {
    vi.mocked(learningRepo.listNotes).mockRejectedValueOnce(new Error('notes-db-detail'));

    const res = await get('/api/v1/learning/notes', admin());

    expect(res.status).toBe(500);
    const body = await readJson<ApiErrorBody>(res);
    expect(body).toEqual({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(JSON.stringify(body)).not.toContain('notes-db-detail');
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('app.unhandled_error'));
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/learning/notes
// ---------------------------------------------------------------------------

describe('POST /api/v1/learning/notes', () => {
  const body = {
    title: 'Lecture 1',
    content: 'Lecture content',
    subjectId: SUBJECT_ID,
    courseId: COURSE_ID,
    semester: 1,
  };

  it('faculty creates a note', async () => {
    const created = { id: NOTE_ID, ...body };
    vi.mocked(learning.createNote).mockResolvedValueOnce(created as never);

    const res = await post('/api/v1/learning/notes', body, faculty());

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ note: created });
    expect(learning.createNote).toHaveBeenCalledWith(ctxFor('faculty'), TEST_USER.id, body);
  });

  it('admin creates a note', async () => {
    vi.mocked(learning.createNote).mockResolvedValueOnce({ id: NOTE_ID } as never);

    const res = await post('/api/v1/learning/notes', body, admin());

    expect(res.status).toBe(201);
    expect(learning.createNote).toHaveBeenCalledWith(ctxFor('admin'), TEST_USER.id, body);
  });

  it('rejects an empty title', async () => {
    const res = await post('/api/v1/learning/notes', { ...body, title: '' }, faculty());

    expect(res.status).toBe(400);
    const parsed = (await res.json()) as ValidationErrorBody;
    expect(parsed.error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(parsed)).toContain('title');
    expect(learning.createNote).not.toHaveBeenCalled();
  });

  it('rejects an out-of-range semester', async () => {
    const res = await post('/api/v1/learning/notes', { ...body, semester: 21 }, faculty());

    expect(res.status).toBe(400);
    expect(learning.createNote).not.toHaveBeenCalled();
  });

  it('rejects an invalid publication state', async () => {
    const res = await post(
      '/api/v1/learning/notes',
      { ...body, publicationState: 'hidden' },
      faculty()
    );

    expect(res.status).toBe(400);
    expect(learning.createNote).not.toHaveBeenCalled();
  });

  it('propagates the service subject-assignment check as 403', async () => {
    vi.mocked(learning.createNote).mockRejectedValueOnce(
      forbidden('Not assigned to this subject')
    );

    const res = await post('/api/v1/learning/notes', body, faculty());

    expect(res.status).toBe(403);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe(
      'Not assigned to this subject'
    );
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/v1/learning/notes/:id
// ---------------------------------------------------------------------------

describe('PATCH /api/v1/learning/notes/:id', () => {
  it('faculty updates a note', async () => {
    const patchBody = { title: 'Updated', publicationState: 'published' };
    const updated = { id: NOTE_ID, ...patchBody };
    vi.mocked(learning.updateNote).mockResolvedValueOnce(updated as never);

    const res = await patch(`/api/v1/learning/notes/${NOTE_ID}`, patchBody, faculty());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ note: updated });
    expect(learning.updateNote).toHaveBeenCalledWith(
      ctxFor('faculty'),
      TEST_USER.id,
      NOTE_ID,
      patchBody
    );
  });

  it('rejects a malformed id', async () => {
    const res = await patch('/api/v1/learning/notes/not-a-uuid', { title: 'Updated' }, admin());

    expect(res.status).toBe(400);
    expect(learning.updateNote).not.toHaveBeenCalled();
  });

  it('rejects an out-of-range semester', async () => {
    const res = await patch(`/api/v1/learning/notes/${NOTE_ID}`, { semester: 0 }, admin());

    expect(res.status).toBe(400);
    expect(learning.updateNote).not.toHaveBeenCalled();
  });

  it('maps a missing note to 404', async () => {
    vi.mocked(learning.updateNote).mockRejectedValueOnce(notFound('Note'));

    const res = await patch(`/api/v1/learning/notes/${NOTE_ID}`, { title: 'Updated' }, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Note not found');
  });

  it('propagates the service subject-assignment check as 403', async () => {
    vi.mocked(learning.updateNote).mockRejectedValueOnce(
      forbidden('Not assigned to this subject')
    );

    const res = await patch(`/api/v1/learning/notes/${NOTE_ID}`, { title: 'Updated' }, faculty());

    expect(res.status).toBe(403);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('FORBIDDEN');
  });
});

// ---------------------------------------------------------------------------
// DELETE /api/v1/learning/notes/:id
// ---------------------------------------------------------------------------

describe('DELETE /api/v1/learning/notes/:id', () => {
  it('faculty deletes a note', async () => {
    vi.mocked(learning.deleteNote).mockResolvedValueOnce(undefined);

    const res = await del(`/api/v1/learning/notes/${NOTE_ID}`, faculty());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Note deleted' });
    expect(learning.deleteNote).toHaveBeenCalledWith(ctxFor('faculty'), TEST_USER.id, NOTE_ID);
  });

  it('admin deletes a note', async () => {
    vi.mocked(learning.deleteNote).mockResolvedValueOnce(undefined);

    const res = await del(`/api/v1/learning/notes/${NOTE_ID}`, admin());

    expect(res.status).toBe(200);
    expect(learning.deleteNote).toHaveBeenCalledWith(ctxFor('admin'), TEST_USER.id, NOTE_ID);
  });

  it('rejects a malformed id', async () => {
    const res = await del('/api/v1/learning/notes/not-a-uuid', admin());

    expect(res.status).toBe(400);
    expect(learning.deleteNote).not.toHaveBeenCalled();
  });

  it('maps a missing note to 404', async () => {
    vi.mocked(learning.deleteNote).mockRejectedValueOnce(notFound('Note'));

    const res = await del(`/api/v1/learning/notes/${NOTE_ID}`, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Note not found');
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/learning/assignments
// ---------------------------------------------------------------------------

describe('GET /api/v1/learning/assignments', () => {
  it('admin lists assignments with filters', async () => {
    const rows = [{ id: ASSIGNMENT_ID }];
    vi.mocked(learningRepo.listAssignments).mockResolvedValueOnce({ rows, total: 1 } as never);

    const res = await get(
      `/api/v1/learning/assignments?page=2&pageSize=10&q=lab&subjectId=${SUBJECT_ID}&courseId=${COURSE_ID}&semester=2&publicationState=draft`,
      admin()
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: rows, total: 1, page: 2, pageSize: 10 });
    expect(learningRepo.listAssignments).toHaveBeenCalledWith(
      getDbStub(),
      { page: 2, pageSize: 10, q: 'lab' },
      {
        subjectId: SUBJECT_ID,
        publicationState: 'draft',
        courseId: COURSE_ID,
        semester: 2,
      }
    );
  });

  it('admin defaults omitted course and semester filters', async () => {
    vi.mocked(learningRepo.listAssignments).mockResolvedValueOnce({ rows: [], total: 0 } as never);

    const res = await get('/api/v1/learning/assignments', admin());

    expect(res.status).toBe(200);
    expect(learningRepo.listAssignments).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      {
        subjectId: undefined,
        publicationState: undefined,
        courseId: undefined,
        semester: undefined,
      }
    );
  });

  it('faculty lists assignments restricted to assigned subjects', async () => {
    vi.mocked(scopeLib.requireFacultyIdForUser).mockResolvedValueOnce(FACULTY_ID);
    vi.mocked(academicRepo.subjectIdsForFaculty).mockResolvedValueOnce([SUBJECT_ID]);
    vi.mocked(learningRepo.listAssignments).mockResolvedValueOnce({
      data: [{ id: ASSIGNMENT_ID }],
      total: 1,
    } as never);

    const res = await get(
      `/api/v1/learning/assignments?subjectId=${SUBJECT_ID}&publicationState=published&courseId=${COURSE_ID}&semester=2`,
      faculty()
    );

    expect(res.status).toBe(200);
    expect(scopeLib.requireFacultyIdForUser).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
    expect(academicRepo.subjectIdsForFaculty).toHaveBeenCalledWith(getDbStub(), FACULTY_ID);
    expect(learningRepo.listAssignments).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      {
        subjectId: SUBJECT_ID,
        publicationState: 'published',
        subjectIds: [SUBJECT_ID],
        courseId: COURSE_ID,
        semester: 2,
      }
    );
  });

  it('faculty defaults omitted course and semester filters', async () => {
    vi.mocked(scopeLib.requireFacultyIdForUser).mockResolvedValueOnce(FACULTY_ID);
    vi.mocked(academicRepo.subjectIdsForFaculty).mockResolvedValueOnce([SUBJECT_ID]);
    vi.mocked(learningRepo.listAssignments).mockResolvedValueOnce({ rows: [], total: 0 } as never);

    const res = await get('/api/v1/learning/assignments', faculty());

    expect(res.status).toBe(200);
    expect(learningRepo.listAssignments).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      {
        subjectId: undefined,
        publicationState: undefined,
        subjectIds: [SUBJECT_ID],
        courseId: undefined,
        semester: undefined,
      }
    );
  });

  it('maps a missing faculty profile to 404', async () => {
    vi.mocked(scopeLib.requireFacultyIdForUser).mockRejectedValueOnce(
      notFound('Faculty profile for this account')
    );

    const res = await get('/api/v1/learning/assignments', faculty());

    expect(res.status).toBe(404);
    expect(learningRepo.listAssignments).not.toHaveBeenCalled();
  });

  it('students see only published assignments for their cohort', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(STUDENT_ID);
    vi.mocked(peopleRepo.getStudentById).mockResolvedValueOnce({
      student: { programId: COURSE_ID, currentSemester: 2 },
    } as never);
    vi.mocked(learningRepo.listAssignments).mockResolvedValueOnce({
      data: [{ id: ASSIGNMENT_ID }],
      total: 1,
    } as never);

    const res = await get('/api/v1/learning/assignments', student());

    expect(res.status).toBe(200);
    expect(peopleRepo.getStudentById).toHaveBeenCalledWith(getDbStub(), STUDENT_ID);
    expect(learningRepo.listAssignments).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      {
        subjectId: undefined,
        publicationState: 'published',
        courseId: COURSE_ID,
        semester: 2,
      }
    );
  });

  it('students without a profile receive an empty first page', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(null);

    const res = await get('/api/v1/learning/assignments?page=3&pageSize=5', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [], total: 0, page: 1, pageSize: 5 });
    expect(learningRepo.listAssignments).not.toHaveBeenCalled();
  });

  it('students with an incomplete cohort receive an empty first page', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(STUDENT_ID);
    vi.mocked(peopleRepo.getStudentById).mockResolvedValueOnce({
      student: { programId: COURSE_ID, currentSemester: null },
    } as never);

    const res = await get('/api/v1/learning/assignments', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [], total: 0, page: 1, pageSize: 20 });
    expect(learningRepo.listAssignments).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/learning/assignments
// ---------------------------------------------------------------------------

describe('POST /api/v1/learning/assignments', () => {
  const body = {
    title: 'Assignment 1',
    description: 'Complete the lab',
    subjectId: SUBJECT_ID,
    courseId: COURSE_ID,
    semester: 1,
    issueDate: '2026-01-01',
    dueDate: '2026-02-01',
    maxMarks: 100,
  };

  it('admin creates an assignment', async () => {
    const created = { id: ASSIGNMENT_ID, ...body };
    vi.mocked(learning.createAssignment).mockResolvedValueOnce(created as never);

    const res = await post('/api/v1/learning/assignments', body, admin());

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ assignment: created });
    expect(learning.createAssignment).toHaveBeenCalledWith(ctxFor('admin'), TEST_USER.id, body);
  });

  it('faculty creates an assignment through the service', async () => {
    vi.mocked(learning.createAssignment).mockResolvedValueOnce({
      id: ASSIGNMENT_ID,
    } as never);

    const res = await post('/api/v1/learning/assignments', body, faculty());

    expect(res.status).toBe(201);
    expect(learning.createAssignment).toHaveBeenCalledWith(ctxFor('faculty'), TEST_USER.id, body);
  });

  it('rejects a non-positive maximum mark', async () => {
    const res = await post(
      '/api/v1/learning/assignments',
      { ...body, maxMarks: 0 },
      admin()
    );

    expect(res.status).toBe(400);
    expect(learning.createAssignment).not.toHaveBeenCalled();
  });

  it('rejects malformed dates', async () => {
    const res = await post(
      '/api/v1/learning/assignments',
      { ...body, issueDate: 'not-a-date' },
      admin()
    );

    expect(res.status).toBe(400);
    expect(learning.createAssignment).not.toHaveBeenCalled();
  });

  it('propagates service date-order validation as 422', async () => {
    vi.mocked(learning.createAssignment).mockRejectedValueOnce(
      business('DUE_BEFORE_ISSUE', 'Due date cannot precede the issue date')
    );

    const res = await post(
      '/api/v1/learning/assignments',
      { ...body, dueDate: '2025-12-01' },
      admin()
    );

    expect(res.status).toBe(422);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('DUE_BEFORE_ISSUE');
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/v1/learning/assignments/:id
// ---------------------------------------------------------------------------

describe('PATCH /api/v1/learning/assignments/:id', () => {
  it('admin updates an assignment', async () => {
    const patchBody = { title: 'Updated', maxMarks: 120 };
    const updated = { id: ASSIGNMENT_ID, ...patchBody };
    vi.mocked(learning.updateAssignment).mockResolvedValueOnce(updated as never);

    const res = await patch(
      `/api/v1/learning/assignments/${ASSIGNMENT_ID}`,
      patchBody,
      admin()
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ assignment: updated });
    expect(learning.updateAssignment).toHaveBeenCalledWith(
      ctxFor('admin'),
      TEST_USER.id,
      ASSIGNMENT_ID,
      patchBody
    );
  });

  it('faculty updates an assignment through the service', async () => {
    vi.mocked(learning.updateAssignment).mockResolvedValueOnce({
      id: ASSIGNMENT_ID,
    } as never);

    const res = await patch(
      `/api/v1/learning/assignments/${ASSIGNMENT_ID}`,
      { title: 'Updated' },
      faculty()
    );

    expect(res.status).toBe(200);
    expect(learning.updateAssignment).toHaveBeenCalledWith(
      ctxFor('faculty'),
      TEST_USER.id,
      ASSIGNMENT_ID,
      { title: 'Updated' }
    );
  });

  it('rejects a malformed id', async () => {
    const res = await patch(
      '/api/v1/learning/assignments/not-a-uuid',
      { title: 'Updated' },
      admin()
    );

    expect(res.status).toBe(400);
    expect(learning.updateAssignment).not.toHaveBeenCalled();
  });

  it('rejects a non-positive maximum mark', async () => {
    const res = await patch(
      `/api/v1/learning/assignments/${ASSIGNMENT_ID}`,
      { maxMarks: 0 },
      admin()
    );

    expect(res.status).toBe(400);
    expect(learning.updateAssignment).not.toHaveBeenCalled();
  });

  it('maps a missing assignment to 404', async () => {
    vi.mocked(learning.updateAssignment).mockRejectedValueOnce(notFound('Assignment'));

    const res = await patch(
      `/api/v1/learning/assignments/${ASSIGNMENT_ID}`,
      { title: 'Updated' },
      admin()
    );

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Assignment not found');
  });

  it('propagates the service subject-assignment check as 403', async () => {
    vi.mocked(learning.updateAssignment).mockRejectedValueOnce(
      forbidden('Not assigned to this subject')
    );

    const res = await patch(
      `/api/v1/learning/assignments/${ASSIGNMENT_ID}`,
      { title: 'Updated' },
      faculty()
    );

    expect(res.status).toBe(403);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('FORBIDDEN');
  });
});

// ---------------------------------------------------------------------------
// DELETE /api/v1/learning/assignments/:id
// ---------------------------------------------------------------------------

describe('DELETE /api/v1/learning/assignments/:id', () => {
  it('admin deletes an assignment', async () => {
    vi.mocked(learning.deleteAssignment).mockResolvedValueOnce(undefined);

    const res = await del(`/api/v1/learning/assignments/${ASSIGNMENT_ID}`, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Assignment deleted' });
    expect(learning.deleteAssignment).toHaveBeenCalledWith(
      ctxFor('admin'),
      TEST_USER.id,
      ASSIGNMENT_ID
    );
  });

  it('faculty deletes an assignment through the service', async () => {
    vi.mocked(learning.deleteAssignment).mockResolvedValueOnce(undefined);

    const res = await del(`/api/v1/learning/assignments/${ASSIGNMENT_ID}`, faculty());

    expect(res.status).toBe(200);
    expect(learning.deleteAssignment).toHaveBeenCalledWith(
      ctxFor('faculty'),
      TEST_USER.id,
      ASSIGNMENT_ID
    );
  });

  it('rejects a malformed id', async () => {
    const res = await del('/api/v1/learning/assignments/not-a-uuid', admin());

    expect(res.status).toBe(400);
    expect(learning.deleteAssignment).not.toHaveBeenCalled();
  });

  it('maps a missing assignment to 404', async () => {
    vi.mocked(learning.deleteAssignment).mockRejectedValueOnce(notFound('Assignment'));

    const res = await del(`/api/v1/learning/assignments/${ASSIGNMENT_ID}`, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Assignment not found');
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/learning/submissions
// ---------------------------------------------------------------------------

describe('GET /api/v1/learning/submissions', () => {
  it('admin lists all submissions with filters', async () => {
    const rows = [{ id: SUBMISSION_ID }];
    vi.mocked(learningRepo.listSubmissions).mockResolvedValueOnce({ rows, total: 1 } as never);

    const res = await get(
      `/api/v1/learning/submissions?assignmentId=${ASSIGNMENT_ID}&status=graded`,
      admin()
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: rows, total: 1, page: 1, pageSize: 20 });
    expect(learningRepo.listSubmissions).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      { assignmentId: ASSIGNMENT_ID, status: 'graded' }
    );
  });

  it('admin defaults omitted submission filters', async () => {
    vi.mocked(learningRepo.listSubmissions).mockResolvedValueOnce({ rows: [], total: 0 } as never);

    const res = await get('/api/v1/learning/submissions', admin());

    expect(res.status).toBe(200);
    expect(learningRepo.listSubmissions).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      { assignmentId: undefined, status: undefined }
    );
  });

  it('faculty lists submissions for an assigned assignment', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValueOnce({
      id: ASSIGNMENT_ID,
      subjectId: SUBJECT_ID,
    } as never);
    vi.mocked(scopeLib.requireFacultyIdForUser).mockResolvedValueOnce(FACULTY_ID);
    vi.mocked(scopeLib.assertFacultyAssigned).mockResolvedValueOnce(undefined);
    vi.mocked(learningRepo.listSubmissions).mockResolvedValueOnce({
      data: [{ id: SUBMISSION_ID }],
      total: 1,
    } as never);

    const res = await get(
      `/api/v1/learning/submissions?assignmentId=${ASSIGNMENT_ID}&status=submitted`,
      faculty()
    );

    expect(res.status).toBe(200);
    expect(learningRepo.getAssignmentById).toHaveBeenCalledWith(getDbStub(), ASSIGNMENT_ID);
    expect(scopeLib.requireFacultyIdForUser).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
    expect(scopeLib.assertFacultyAssigned).toHaveBeenCalledWith(
      getDbStub(),
      FACULTY_ID,
      SUBJECT_ID
    );
    expect(learningRepo.listSubmissions).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      { assignmentId: ASSIGNMENT_ID, status: 'submitted' }
    );
  });

  it('faculty defaults an omitted status filter', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValueOnce({
      id: ASSIGNMENT_ID,
      subjectId: SUBJECT_ID,
    } as never);
    vi.mocked(scopeLib.requireFacultyIdForUser).mockResolvedValueOnce(FACULTY_ID);
    vi.mocked(scopeLib.assertFacultyAssigned).mockResolvedValueOnce(undefined);
    vi.mocked(learningRepo.listSubmissions).mockResolvedValueOnce({ rows: [], total: 0 } as never);

    const res = await get(
      `/api/v1/learning/submissions?assignmentId=${ASSIGNMENT_ID}`,
      faculty()
    );

    expect(res.status).toBe(200);
    expect(learningRepo.listSubmissions).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      { assignmentId: ASSIGNMENT_ID, status: undefined }
    );
  });

  it('faculty must supply an assignment id', async () => {
    const res = await get('/api/v1/learning/submissions', faculty());

    expect(res.status).toBe(400);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'MISSING_ASSIGNMENT',
        message: 'assignmentId query parameter is required',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(learningRepo.listSubmissions).not.toHaveBeenCalled();
  });

  it('faculty gets 404 when the assignment does not exist', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValueOnce(null as never);

    const res = await get(
      `/api/v1/learning/submissions?assignmentId=${ASSIGNMENT_ID}`,
      faculty()
    );

    expect(res.status).toBe(404);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Assignment not found',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(scopeLib.requireFacultyIdForUser).not.toHaveBeenCalled();
    expect(learningRepo.listSubmissions).not.toHaveBeenCalled();
  });

  it('faculty cannot list submissions for an unassigned assignment', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValueOnce({
      id: ASSIGNMENT_ID,
      subjectId: SUBJECT_ID,
    } as never);
    vi.mocked(scopeLib.requireFacultyIdForUser).mockResolvedValueOnce(FACULTY_ID);
    vi.mocked(scopeLib.assertFacultyAssigned).mockRejectedValueOnce(
      forbidden('Not assigned to this subject')
    );

    const res = await get(
      `/api/v1/learning/submissions?assignmentId=${ASSIGNMENT_ID}`,
      faculty()
    );

    expect(res.status).toBe(403);
    expect(learningRepo.listSubmissions).not.toHaveBeenCalled();
  });

  it('map a missing faculty profile to 404', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValueOnce({
      id: ASSIGNMENT_ID,
      subjectId: SUBJECT_ID,
    } as never);
    vi.mocked(scopeLib.requireFacultyIdForUser).mockRejectedValueOnce(
      notFound('Faculty profile for this account')
    );

    const res = await get(
      `/api/v1/learning/submissions?assignmentId=${ASSIGNMENT_ID}`,
      faculty()
    );

    expect(res.status).toBe(404);
    expect(learningRepo.listSubmissions).not.toHaveBeenCalled();
  });

  it('students see only their own submissions and cannot filter by status', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(STUDENT_ID);
    const rows = [{ id: SUBMISSION_ID }];
    vi.mocked(learningRepo.listSubmissions).mockResolvedValueOnce({ rows, total: 1 } as never);

    const res = await get(
      `/api/v1/learning/submissions?assignmentId=${ASSIGNMENT_ID}&status=graded`,
      student()
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: rows, total: 1, page: 1, pageSize: 20 });
    expect(scopeLib.studentIdForUser).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
    expect(learningRepo.listSubmissions).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      { studentId: STUDENT_ID, assignmentId: ASSIGNMENT_ID }
    );
  });

  it('students may omit the assignment filter', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(STUDENT_ID);
    vi.mocked(learningRepo.listSubmissions).mockResolvedValueOnce({ rows: [], total: 0 } as never);

    const res = await get('/api/v1/learning/submissions', student());

    expect(res.status).toBe(200);
    expect(learningRepo.listSubmissions).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      { studentId: STUDENT_ID, assignmentId: undefined }
    );
  });

  it('students without a profile receive an empty first page', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(null);

    const res = await get('/api/v1/learning/submissions?page=2&pageSize=5', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [], total: 0, page: 1, pageSize: 5 });
    expect(learningRepo.listSubmissions).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/learning/submissions
// ---------------------------------------------------------------------------

describe('POST /api/v1/learning/submissions', () => {
  const body = { assignmentId: ASSIGNMENT_ID, content: 'My answer' };

  it('student creates a submission', async () => {
    const created = { id: SUBMISSION_ID, ...body };
    vi.mocked(learning.upsertOwnSubmission).mockResolvedValueOnce(created as never);

    const res = await post('/api/v1/learning/submissions', body, student());

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ submission: created });
    expect(learning.upsertOwnSubmission).toHaveBeenCalledWith(
      ctxFor('student'),
      TEST_USER.id,
      ASSIGNMENT_ID,
      { content: 'My answer' }
    );
  });

  it('rejects a malformed assignment id', async () => {
    const res = await post(
      '/api/v1/learning/submissions',
      { ...body, assignmentId: 'not-a-uuid' },
      student()
    );

    expect(res.status).toBe(400);
    expect(learning.upsertOwnSubmission).not.toHaveBeenCalled();
  });

  it('rejects empty content', async () => {
    const res = await post('/api/v1/learning/submissions', { ...body, content: '' }, student());

    expect(res.status).toBe(400);
    expect(learning.upsertOwnSubmission).not.toHaveBeenCalled();
  });

  it('rejects content over the length limit', async () => {
    const res = await post(
      '/api/v1/learning/submissions',
      { ...body, content: 'x'.repeat(20001) },
      student()
    );

    expect(res.status).toBe(400);
    expect(learning.upsertOwnSubmission).not.toHaveBeenCalled();
  });

  it('propagates a graded-submission conflict as 409', async () => {
    vi.mocked(learning.upsertOwnSubmission).mockRejectedValueOnce(
      conflict('Submission already graded and cannot be changed', { status: 'graded' })
    );

    const res = await post('/api/v1/learning/submissions', body, student());

    expect(res.status).toBe(409);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'CONFLICT',
        message: 'Submission already graded and cannot be changed',
        details: { status: 'graded' },
        requestId: expect.stringMatching(UUID_V4),
      },
    });
  });

  it('propagates an unpublished-assignment rejection as 403', async () => {
    vi.mocked(learning.upsertOwnSubmission).mockRejectedValueOnce(
      forbidden('Assignment is not published')
    );

    const res = await post('/api/v1/learning/submissions', body, student());

    expect(res.status).toBe(403);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe(
      'Assignment is not published'
    );
  });

  it('propagates a cohort mismatch as a non-leaking 404', async () => {
    vi.mocked(learning.upsertOwnSubmission).mockRejectedValueOnce(notFound('Assignment'));

    const res = await post('/api/v1/learning/submissions', body, student());

    expect(res.status).toBe(404);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Assignment not found',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/learning/submissions/:id
// ---------------------------------------------------------------------------

describe('GET /api/v1/learning/submissions/:id', () => {
  it('admin gets any submission', async () => {
    const submission = { id: SUBMISSION_ID, studentId: STUDENT_ID };
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValueOnce(submission as never);

    const res = await get(`/api/v1/learning/submissions/${SUBMISSION_ID}`, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ submission });
    expect(learningRepo.getSubmissionById).toHaveBeenCalledWith(getDbStub(), SUBMISSION_ID);
  });

  it('admin gets 404 for a missing submission', async () => {
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValueOnce(null as never);

    const res = await get(`/api/v1/learning/submissions/${SUBMISSION_ID}`, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Submission not found');
  });

  it('student gets their own submission through the scoped service', async () => {
    const submission = { id: SUBMISSION_ID, studentId: STUDENT_ID };
    vi.mocked(learning.getOwnSubmission).mockResolvedValueOnce(submission as never);

    const res = await get(`/api/v1/learning/submissions/${SUBMISSION_ID}`, student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ submission });
    expect(learning.getOwnSubmission).toHaveBeenCalledWith(
      ctxFor('student'),
      TEST_USER.id,
      SUBMISSION_ID
    );
    expect(learningRepo.getSubmissionById).not.toHaveBeenCalled();
  });

  it('student cannot read another student submission', async () => {
    vi.mocked(learning.getOwnSubmission).mockRejectedValueOnce(
      forbidden('Not your submission')
    );

    const res = await get(`/api/v1/learning/submissions/${SUBMISSION_ID}`, student());

    expect(res.status).toBe(403);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Not your submission');
  });

  it('student gets 404 for a missing submission', async () => {
    vi.mocked(learning.getOwnSubmission).mockRejectedValueOnce(notFound('Submission'));

    const res = await get(`/api/v1/learning/submissions/${SUBMISSION_ID}`, student());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Submission not found');
  });

  it('faculty gets a submission for an assigned subject', async () => {
    const submission = { id: SUBMISSION_ID, assignmentId: ASSIGNMENT_ID };
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValueOnce(submission as never);
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValueOnce({
      id: ASSIGNMENT_ID,
      subjectId: SUBJECT_ID,
    } as never);
    vi.mocked(scopeLib.requireFacultyIdForUser).mockResolvedValueOnce(FACULTY_ID);
    vi.mocked(scopeLib.assertFacultyAssigned).mockResolvedValueOnce(undefined);

    const res = await get(`/api/v1/learning/submissions/${SUBMISSION_ID}`, faculty());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ submission });
    expect(learningRepo.getSubmissionById).toHaveBeenCalledWith(getDbStub(), SUBMISSION_ID);
    expect(learningRepo.getAssignmentById).toHaveBeenCalledWith(getDbStub(), ASSIGNMENT_ID);
    expect(scopeLib.requireFacultyIdForUser).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
    expect(scopeLib.assertFacultyAssigned).toHaveBeenCalledWith(
      getDbStub(),
      FACULTY_ID,
      SUBJECT_ID
    );
  });

  it('faculty gets 404 when the submission does not exist', async () => {
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValueOnce(null as never);

    const res = await get(`/api/v1/learning/submissions/${SUBMISSION_ID}`, faculty());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Submission not found');
    expect(learningRepo.getAssignmentById).not.toHaveBeenCalled();
  });

  it('faculty gets 404 when the assignment no longer exists', async () => {
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValueOnce({
      id: SUBMISSION_ID,
      assignmentId: ASSIGNMENT_ID,
    } as never);
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValueOnce(null as never);

    const res = await get(`/api/v1/learning/submissions/${SUBMISSION_ID}`, faculty());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Assignment not found');
    expect(scopeLib.requireFacultyIdForUser).not.toHaveBeenCalled();
  });

  it('faculty cannot read a submission for an unassigned subject', async () => {
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValueOnce({
      id: SUBMISSION_ID,
      assignmentId: ASSIGNMENT_ID,
    } as never);
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValueOnce({
      id: ASSIGNMENT_ID,
      subjectId: SUBJECT_ID,
    } as never);
    vi.mocked(scopeLib.requireFacultyIdForUser).mockResolvedValueOnce(FACULTY_ID);
    vi.mocked(scopeLib.assertFacultyAssigned).mockRejectedValueOnce(
      forbidden('Not assigned to this subject')
    );

    const res = await get(`/api/v1/learning/submissions/${SUBMISSION_ID}`, faculty());

    expect(res.status).toBe(403);
  });

  it('rejects a malformed id before any lookup', async () => {
    const res = await get('/api/v1/learning/submissions/not-a-uuid', student());

    expect(res.status).toBe(400);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid id',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(learning.getOwnSubmission).not.toHaveBeenCalled();
    expect(learningRepo.getSubmissionById).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/v1/learning/submissions/:id/grade
// ---------------------------------------------------------------------------

describe('PATCH /api/v1/learning/submissions/:id/grade', () => {
  it('faculty grades a submission and the default return flag is false', async () => {
    const body = { marks: 85, feedback: 'Good work' };
    const updated = { id: SUBMISSION_ID, marks: '85', status: 'graded' };
    vi.mocked(learning.gradeSubmission).mockResolvedValueOnce(updated as never);

    const res = await patch(
      `/api/v1/learning/submissions/${SUBMISSION_ID}/grade`,
      body,
      faculty()
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ submission: updated });
    expect(learning.gradeSubmission).toHaveBeenCalledWith(
      ctxFor('faculty'),
      TEST_USER.id,
      SUBMISSION_ID,
      { marks: 85, feedback: 'Good work', return: false }
    );
  });

  it('admin grades a submission and can return it', async () => {
    const body = { marks: 0, return: true };
    vi.mocked(learning.gradeSubmission).mockResolvedValueOnce({
      id: SUBMISSION_ID,
      status: 'returned',
    } as never);

    const res = await patch(
      `/api/v1/learning/submissions/${SUBMISSION_ID}/grade`,
      body,
      admin()
    );

    expect(res.status).toBe(200);
    expect(learning.gradeSubmission).toHaveBeenCalledWith(
      ctxFor('admin'),
      TEST_USER.id,
      SUBMISSION_ID,
      { marks: 0, return: true }
    );
  });

  it('rejects a malformed id', async () => {
    const res = await patch(
      '/api/v1/learning/submissions/not-a-uuid/grade',
      { marks: 85 },
      faculty()
    );

    expect(res.status).toBe(400);
    expect(learning.gradeSubmission).not.toHaveBeenCalled();
  });

  it('rejects negative marks', async () => {
    const res = await patch(
      `/api/v1/learning/submissions/${SUBMISSION_ID}/grade`,
      { marks: -1 },
      faculty()
    );

    expect(res.status).toBe(400);
    expect(learning.gradeSubmission).not.toHaveBeenCalled();
  });

  it('rejects over-long feedback', async () => {
    const res = await patch(
      `/api/v1/learning/submissions/${SUBMISSION_ID}/grade`,
      { marks: 85, feedback: 'x'.repeat(2001) },
      faculty()
    );

    expect(res.status).toBe(400);
    expect(learning.gradeSubmission).not.toHaveBeenCalled();
  });

  it('rejects a non-boolean return flag', async () => {
    const res = await patch(
      `/api/v1/learning/submissions/${SUBMISSION_ID}/grade`,
      { marks: 85, return: 'yes' },
      faculty()
    );

    expect(res.status).toBe(400);
    expect(learning.gradeSubmission).not.toHaveBeenCalled();
  });

  it('maps a missing submission to 404', async () => {
    vi.mocked(learning.gradeSubmission).mockRejectedValueOnce(notFound('Submission'));

    const res = await patch(
      `/api/v1/learning/submissions/${SUBMISSION_ID}/grade`,
      { marks: 85 },
      faculty()
    );

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Submission not found');
  });

  it('propagates the marks-over-maximum business rule as 422', async () => {
    vi.mocked(learning.gradeSubmission).mockRejectedValueOnce(
      business('MARKS_EXCEED_MAXIMUM', 'Marks cannot exceed the assignment maximum of 50')
    );

    const res = await patch(
      `/api/v1/learning/submissions/${SUBMISSION_ID}/grade`,
      { marks: 60 },
      faculty()
    );

    expect(res.status).toBe(422);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'MARKS_EXCEED_MAXIMUM',
        message: 'Marks cannot exceed the assignment maximum of 50',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
  });
});
