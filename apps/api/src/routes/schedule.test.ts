// Batch 5G — HTTP-level tests for all 9 Schedule endpoints
// (/api/v1/schedule, src/routes/academic.ts, createScheduleRoutes). The real
// registered application (src/index.ts) is driven via app.request(); global
// middleware, CSRF/CORS, requireAuth/requireRole, zod validators and the
// handlers all run for real.
//
// Boundaries stubbed: Better Auth (createAuth), the Neon client
// (createDbClient), the schedule service (../services/schedule), the schedule
// repository (../repositories/schedule), the academic repository
// (../repositories/academic), the people repository
// (../repositories/people, for student ID resolution), and lib/scope. Service
// business rules are owned by the approved Batch 4 tests; these tests pin
// route wiring, authorization, validation, response envelopes and exact
// service arguments.
//
// Production code is unchanged.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../index';
import * as schedule from '../services/schedule';
import * as scheduleRepo from '../repositories/schedule';
import * as academicRepo from '../repositories/academic';
import * as peopleRepo from '../repositories/people';
import * as scopeLib from '../lib/scope';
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
vi.mock('../services/schedule');
vi.mock('../repositories/schedule');
vi.mock('../repositories/academic');
vi.mock('../repositories/people');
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
  vi.mocked(schedule.listTimetable).mockReset();
  vi.mocked(schedule.createTimetableEntry).mockReset();
  vi.mocked(schedule.updateTimetableEntry).mockReset();
  vi.mocked(schedule.deleteTimetableEntry).mockReset();
  vi.mocked(schedule.createExamEntry).mockReset();
  vi.mocked(schedule.updateExamEntry).mockReset();
  vi.mocked(schedule.publishExamEntry).mockReset();
  vi.mocked(schedule.deleteExamEntry).mockReset();
  vi.mocked(scheduleRepo.listTimetableEntries).mockReset();
  vi.mocked(scheduleRepo.listExamEntries).mockReset();
  vi.mocked(scheduleRepo.getTimetableEntryById).mockReset();
  vi.mocked(scheduleRepo.getExamEntryById).mockReset();
  vi.mocked(academicRepo.getCourseById).mockReset();
  vi.mocked(academicRepo.listOfferings).mockReset();
  vi.mocked(peopleRepo.getStudentById).mockReset();
});

// ---------------------------------------------------------------------------
// Fixtures and helpers
// ---------------------------------------------------------------------------

const COURSE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SUBJECT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FACULTY_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccdd';
const OTHER_FACULTY_ID = '99999999-9999-4999-8999-999999999999';
const TIMETABLE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const EXAM_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const STUDENT_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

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

function ctxFor() {
  return {
    db: getDbStub(),
    actorUserId: TEST_USER.id,
    requestId: expect.stringMatching(UUID_V4),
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
  { method: 'GET', path: '/api/v1/schedule/timetable' },
  { method: 'POST', path: '/api/v1/schedule/timetable', body: {} },
  { method: 'PATCH', path: `/api/v1/schedule/timetable/${TIMETABLE_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/schedule/timetable/${TIMETABLE_ID}` },
  { method: 'GET', path: '/api/v1/schedule/exams' },
  { method: 'POST', path: '/api/v1/schedule/exams', body: {} },
  { method: 'PATCH', path: `/api/v1/schedule/exams/${EXAM_ID}`, body: {} },
  { method: 'PATCH', path: `/api/v1/schedule/exams/${EXAM_ID}/publish`, body: {} },
  { method: 'DELETE', path: `/api/v1/schedule/exams/${EXAM_ID}` },
];

describe('authentication — all Schedule endpoints', () => {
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
// Authorization: admin-only timetable/exam mutation endpoints
// ---------------------------------------------------------------------------

const adminOnly: Endpoint[] = [
  { method: 'POST', path: '/api/v1/schedule/timetable', body: {} },
  { method: 'PATCH', path: `/api/v1/schedule/timetable/${TIMETABLE_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/schedule/timetable/${TIMETABLE_ID}` },
  { method: 'POST', path: '/api/v1/schedule/exams', body: {} },
  { method: 'PATCH', path: `/api/v1/schedule/exams/${EXAM_ID}`, body: {} },
  { method: 'PATCH', path: `/api/v1/schedule/exams/${EXAM_ID}/publish`, body: {} },
  { method: 'DELETE', path: `/api/v1/schedule/exams/${EXAM_ID}` },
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
// GET /api/v1/schedule/timetable
// ---------------------------------------------------------------------------

describe('GET /api/v1/schedule/timetable', () => {
  const allFilters = {
    courseId: undefined,
    semester: undefined,
    facultyId: undefined,
    subjectId: undefined,
    academicTerm: undefined,
    weekday: undefined,
  };

  it('admin lists all timetable entries', async () => {
    const result = { data: [{ id: TIMETABLE_ID }], total: 1, page: 1, pageSize: 20 };
    vi.mocked(schedule.listTimetable).mockResolvedValueOnce(result as never);

    const res = await get('/api/v1/schedule/timetable', admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(result);
    expect(schedule.listTimetable).toHaveBeenCalledWith(
      ctxFor(),
      { page: 1, pageSize: 20, q: undefined },
      allFilters
    );
  });

  it('admin parses all timetable filters', async () => {
    const result = { data: [{ id: TIMETABLE_ID }], total: 1, page: 2, pageSize: 10 };
    vi.mocked(schedule.listTimetable).mockResolvedValueOnce(result as never);

    const res = await get(
      `/api/v1/schedule/timetable?courseId=${COURSE_ID}&semester=3&subjectId=${SUBJECT_ID}&academicTerm=2026-S1&weekday=tuesday&page=2&pageSize=10&q=room`,
      admin()
    );

    expect(res.status).toBe(200);
    expect(schedule.listTimetable).toHaveBeenCalledWith(
      ctxFor(),
      { page: 2, pageSize: 10, q: 'room' },
      {
        courseId: COURSE_ID,
        semester: 3,
        facultyId: undefined,
        subjectId: SUBJECT_ID,
        academicTerm: '2026-S1',
        weekday: 'tuesday',
      }
    );
  });

  it('faculty lists own timetable', async () => {
    vi.mocked(scopeLib.facultyIdForUser).mockResolvedValueOnce(FACULTY_ID);
    vi.mocked(schedule.listTimetable).mockResolvedValueOnce({
      data: [{ id: TIMETABLE_ID }],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get('/api/v1/schedule/timetable', faculty());

    expect(res.status).toBe(200);
    expect(scopeLib.facultyIdForUser).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
    expect(schedule.listTimetable).toHaveBeenCalledWith(
      ctxFor(),
      { page: 1, pageSize: 20, q: undefined },
      { ...allFilters, facultyId: FACULTY_ID }
    );
  });

  it('ignores an explicit facultyId query and keeps the own-faculty scope', async () => {
    vi.mocked(scopeLib.facultyIdForUser).mockResolvedValueOnce(FACULTY_ID);
    vi.mocked(schedule.listTimetable).mockResolvedValueOnce({
      data: [{ id: TIMETABLE_ID }],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get(`/api/v1/schedule/timetable?facultyId=${OTHER_FACULTY_ID}`, faculty());

    expect(res.status).toBe(200);
    expect(schedule.listTimetable).toHaveBeenCalledWith(
      ctxFor(),
      { page: 1, pageSize: 20, q: undefined },
      { ...allFilters, facultyId: FACULTY_ID }
    );
  });

  it('faculty without profile gets empty list', async () => {
    vi.mocked(scopeLib.facultyIdForUser).mockResolvedValueOnce(null);

    const res = await get('/api/v1/schedule/timetable', faculty());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [], total: 0, page: 1, pageSize: 20 });
    expect(schedule.listTimetable).not.toHaveBeenCalled();
  });

  it('student lists own cohort timetable', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(STUDENT_ID);
    vi.mocked(peopleRepo.getStudentById).mockResolvedValueOnce({ student: { programId: 'course-1', currentSemester: 1 } } as never);
    vi.mocked(schedule.listTimetable).mockResolvedValueOnce({
      data: [{ id: TIMETABLE_ID }],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);

    const res = await get('/api/v1/schedule/timetable', student());

    expect(res.status).toBe(200);
    expect(scopeLib.studentIdForUser).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
    expect(peopleRepo.getStudentById).toHaveBeenCalledWith(getDbStub(), STUDENT_ID);
    expect(schedule.listTimetable).toHaveBeenCalledWith(
      ctxFor(),
      { page: 1, pageSize: 20, q: undefined },
      { ...allFilters, courseId: 'course-1', semester: 1 }
    );
  });

  it('student without profile gets empty list', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(null);

    const res = await get('/api/v1/schedule/timetable', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [], total: 0, page: 1, pageSize: 20 });
    expect(peopleRepo.getStudentById).not.toHaveBeenCalled();
    expect(schedule.listTimetable).not.toHaveBeenCalled();
  });

  it('student with incomplete profile gets empty list', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(STUDENT_ID);
    vi.mocked(peopleRepo.getStudentById).mockResolvedValueOnce({ student: { programId: null, currentSemester: null } } as never);

    const res = await get('/api/v1/schedule/timetable', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [], total: 0, page: 1, pageSize: 20 });
    expect(schedule.listTimetable).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/schedule/timetable
// ---------------------------------------------------------------------------

describe('POST /api/v1/schedule/timetable', () => {
  const body = {
    courseId: COURSE_ID,
    semester: 1,
    subjectId: SUBJECT_ID,
    facultyId: FACULTY_ID,
    weekday: 'monday',
    startTime: '09:00',
    endTime: '10:00',
    room: 'Room 101',
    academicTerm: '2026-S1',
  };

  it('admin creates a timetable entry', async () => {
    const created = { id: TIMETABLE_ID, ...body };
    vi.mocked(schedule.createTimetableEntry).mockResolvedValueOnce(created as never);

    const res = await post('/api/v1/schedule/timetable', body, admin());

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ entry: created });
    expect(schedule.createTimetableEntry).toHaveBeenCalledWith(ctxFor(), body);
  });

  it('rejects invalid input', async () => {
    const res = await post('/api/v1/schedule/timetable', { ...body, weekday: 'funday' }, admin());

    expect(res.status).toBe(400);
    expect(schedule.createTimetableEntry).not.toHaveBeenCalled();
  });

  it('subject not offered → 422', async () => {
    vi.mocked(schedule.createTimetableEntry).mockRejectedValueOnce(
      business('SUBJECT_NOT_OFFERED', 'Subject is not offered for this program/semester')
    );

    const res = await post('/api/v1/schedule/timetable', body, admin());

    expect(res.status).toBe(422);
    expect(await readJson<ApiErrorBody>(res)).toMatchObject({
      error: {
        code: 'SUBJECT_NOT_OFFERED',
        message: 'Subject is not offered for this program/semester',
      },
    });
    expect(schedule.createTimetableEntry).toHaveBeenCalledWith(ctxFor(), body);
  });

  it('faculty not assigned → 422', async () => {
    vi.mocked(schedule.createTimetableEntry).mockRejectedValueOnce(
      business('FACULTY_NOT_ASSIGNED', 'Faculty member is not assigned to this subject')
    );

    const res = await post('/api/v1/schedule/timetable', body, admin());

    expect(res.status).toBe(422);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('FACULTY_NOT_ASSIGNED');
    expect(schedule.createTimetableEntry).toHaveBeenCalledWith(ctxFor(), body);
  });

  it('time conflict → 422 with conflict details', async () => {
    const conflicts = [{ id: 'timetable-2' }];
    vi.mocked(schedule.createTimetableEntry).mockRejectedValueOnce(
      business('TIMETABLE_CONFLICT', 'A conflicting entry already exists for this cohort or faculty member', {
        conflicts,
      })
    );

    const res = await post('/api/v1/schedule/timetable', body, admin());

    expect(res.status).toBe(422);
    expect(await readJson<ApiErrorBody>(res)).toMatchObject({
      error: {
        code: 'TIMETABLE_CONFLICT',
        message: 'A conflicting entry already exists for this cohort or faculty member',
        details: { conflicts },
      },
    });
    expect(schedule.createTimetableEntry).toHaveBeenCalledWith(ctxFor(), body);
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/v1/schedule/timetable/:id
// ---------------------------------------------------------------------------

describe('PATCH /api/v1/schedule/timetable/:id', () => {
  it('admin updates a timetable entry', async () => {
    const updated = { id: TIMETABLE_ID, room: 'Room 202' };
    vi.mocked(schedule.updateTimetableEntry).mockResolvedValueOnce(updated as never);

    const res = await patch(`/api/v1/schedule/timetable/${TIMETABLE_ID}`, { room: 'Room 202' }, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ entry: updated });
    expect(schedule.updateTimetableEntry).toHaveBeenCalledWith(ctxFor(), TIMETABLE_ID, { room: 'Room 202' });
  });

  it('rejects a malformed id', async () => {
    const res = await patch('/api/v1/schedule/timetable/not-a-uuid', { room: 'Room 202' }, admin());

    expect(res.status).toBe(400);
    expect(schedule.updateTimetableEntry).not.toHaveBeenCalled();
  });

  it('not-found → 404', async () => {
    vi.mocked(schedule.updateTimetableEntry).mockRejectedValueOnce(notFound('Timetable entry'));

    const res = await patch(`/api/v1/schedule/timetable/${TIMETABLE_ID}`, { room: 'Room 202' }, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Timetable entry not found');
  });
});

// ---------------------------------------------------------------------------
// DELETE /api/v1/schedule/timetable/:id
// ---------------------------------------------------------------------------

describe('DELETE /api/v1/schedule/timetable/:id', () => {
  it('admin deletes a timetable entry', async () => {
    vi.mocked(schedule.deleteTimetableEntry).mockResolvedValueOnce(undefined);

    const res = await del(`/api/v1/schedule/timetable/${TIMETABLE_ID}`, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Timetable entry removed' });
    expect(schedule.deleteTimetableEntry).toHaveBeenCalledWith(ctxFor(), TIMETABLE_ID);
  });

  it('rejects a malformed id', async () => {
    const res = await del('/api/v1/schedule/timetable/not-a-uuid', admin());

    expect(res.status).toBe(400);
    expect(schedule.deleteTimetableEntry).not.toHaveBeenCalled();
  });

  it('not-found → 404', async () => {
    vi.mocked(schedule.deleteTimetableEntry).mockRejectedValueOnce(notFound('Timetable entry'));

    const res = await del(`/api/v1/schedule/timetable/${TIMETABLE_ID}`, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Timetable entry not found');
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/schedule/exams
// ---------------------------------------------------------------------------

describe('GET /api/v1/schedule/exams', () => {
  const allFilters = {
    subjectId: undefined,
    academicTerm: undefined,
    courseId: undefined,
    semester: undefined,
  };
  const row = {
    entry: { id: EXAM_ID },
    courseCode: 'CS101',
    subjectCode: 'CS101',
    subjectName: 'Introduction to Computer Science',
  };

  it('admin lists all exams', async () => {
    vi.mocked(scheduleRepo.listExamEntries).mockResolvedValueOnce({ rows: [row], total: 1 } as never);

    const res = await get('/api/v1/schedule/exams', admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: [
        {
          id: EXAM_ID,
          courseCode: 'CS101',
          subjectCode: 'CS101',
          subjectName: 'Introduction to Computer Science',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    expect(scheduleRepo.listExamEntries).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      allFilters
    );
  });

  it('admin parses all exam filters', async () => {
    vi.mocked(scheduleRepo.listExamEntries).mockResolvedValueOnce({ rows: [row], total: 1 } as never);

    const res = await get(
      `/api/v1/schedule/exams?subjectId=${SUBJECT_ID}&courseId=${COURSE_ID}&semester=3&academicTerm=2026-S1&page=2&pageSize=10&q=math`,
      admin()
    );

    expect(res.status).toBe(200);
    expect(scheduleRepo.listExamEntries).toHaveBeenCalledWith(
      getDbStub(),
      { page: 2, pageSize: 10, q: 'math' },
      {
        subjectId: SUBJECT_ID,
        academicTerm: '2026-S1',
        courseId: COURSE_ID,
        semester: 3,
      }
    );
  });

  it('student lists published own cohort exams', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(STUDENT_ID);
    vi.mocked(peopleRepo.getStudentById).mockResolvedValueOnce({ student: { programId: 'course-1', currentSemester: 1 } } as never);
    vi.mocked(scheduleRepo.listExamEntries).mockResolvedValueOnce({ rows: [row], total: 1 } as never);

    const res = await get('/api/v1/schedule/exams', student());

    expect(res.status).toBe(200);
    expect(scopeLib.studentIdForUser).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
    expect(peopleRepo.getStudentById).toHaveBeenCalledWith(getDbStub(), STUDENT_ID);
    expect(scheduleRepo.listExamEntries).toHaveBeenCalledWith(
      getDbStub(),
      { page: 1, pageSize: 20, q: undefined },
      { publicationState: 'published', courseId: 'course-1', semester: 1 }
    );
  });

  it('student without profile gets empty list', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(null);

    const res = await get('/api/v1/schedule/exams', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [], total: 0, page: 1, pageSize: 20 });
    expect(scheduleRepo.listExamEntries).not.toHaveBeenCalled();
  });

  it('student with incomplete profile gets empty list', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(STUDENT_ID);
    vi.mocked(peopleRepo.getStudentById).mockResolvedValueOnce({ student: { programId: null, currentSemester: null } } as never);

    const res = await get('/api/v1/schedule/exams', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [], total: 0, page: 1, pageSize: 20 });
    expect(scheduleRepo.listExamEntries).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// POST /api/v1/schedule/exams
// ---------------------------------------------------------------------------

describe('POST /api/v1/schedule/exams', () => {
  const body = {
    courseId: COURSE_ID,
    semester: 1,
    subjectId: SUBJECT_ID,
    examDate: '2026-03-15',
    startTime: '09:00',
    endTime: '10:00',
    venue: 'Room 101',
    academicTerm: '2026-S1',
  };

  it('admin creates an exam entry', async () => {
    const created = { id: EXAM_ID, ...body };
    vi.mocked(schedule.createExamEntry).mockResolvedValueOnce(created as never);

    const res = await post('/api/v1/schedule/exams', body, admin());

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ exam: created });
    expect(schedule.createExamEntry).toHaveBeenCalledWith(ctxFor(), body);
  });

  it('rejects invalid input', async () => {
    const res = await post('/api/v1/schedule/exams', { ...body, subjectId: 'not-a-uuid' }, admin());

    expect(res.status).toBe(400);
    expect(schedule.createExamEntry).not.toHaveBeenCalled();
  });

  it('subject not offered → 422', async () => {
    vi.mocked(schedule.createExamEntry).mockRejectedValueOnce(
      business('SUBJECT_NOT_OFFERED', 'Subject is not offered for this program/semester')
    );

    const res = await post('/api/v1/schedule/exams', body, admin());

    expect(res.status).toBe(422);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('SUBJECT_NOT_OFFERED');
    expect(schedule.createExamEntry).toHaveBeenCalledWith(ctxFor(), body);
  });

  it('time conflict → 422', async () => {
    vi.mocked(schedule.createExamEntry).mockRejectedValueOnce(
      business('EXAM_CONFLICT', 'This cohort already has an overlapping exam scheduled at that date and time')
    );

    const res = await post('/api/v1/schedule/exams', body, admin());

    expect(res.status).toBe(422);
    expect((await readJson<ApiErrorBody>(res)).error.code).toBe('EXAM_CONFLICT');
    expect(schedule.createExamEntry).toHaveBeenCalledWith(ctxFor(), body);
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/v1/schedule/exams/:id
// ---------------------------------------------------------------------------

describe('PATCH /api/v1/schedule/exams/:id', () => {
  it('admin updates an exam', async () => {
    const updated = { id: EXAM_ID, venue: 'Room 202' };
    vi.mocked(schedule.updateExamEntry).mockResolvedValueOnce(updated as never);

    const res = await patch(`/api/v1/schedule/exams/${EXAM_ID}`, { venue: 'Room 202' }, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ exam: updated });
    expect(schedule.updateExamEntry).toHaveBeenCalledWith(ctxFor(), EXAM_ID, { venue: 'Room 202' });
  });

  it('rejects a malformed id', async () => {
    const res = await patch('/api/v1/schedule/exams/not-a-uuid', { venue: 'Room 202' }, admin());

    expect(res.status).toBe(400);
    expect(schedule.updateExamEntry).not.toHaveBeenCalled();
  });

  it('not-found → 404', async () => {
    vi.mocked(schedule.updateExamEntry).mockRejectedValueOnce(notFound('Exam entry'));

    const res = await patch(`/api/v1/schedule/exams/${EXAM_ID}`, { venue: 'Room 202' }, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Exam entry not found');
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/v1/schedule/exams/:id/publish
// ---------------------------------------------------------------------------

describe('PATCH /api/v1/schedule/exams/:id/publish', () => {
  it('admin publishes an exam', async () => {
    const updated = { id: EXAM_ID, publicationState: 'published' };
    vi.mocked(schedule.publishExamEntry).mockResolvedValueOnce(updated as never);

    const res = await patch(`/api/v1/schedule/exams/${EXAM_ID}/publish`, { state: 'published' }, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ exam: updated });
    expect(schedule.publishExamEntry).toHaveBeenCalledWith(ctxFor(), EXAM_ID, 'published');
  });

  it.each(['draft', 'archived'] as const)('admin sets publication state to %s', async (state) => {
    const updated = { id: EXAM_ID, publicationState: state };
    vi.mocked(schedule.publishExamEntry).mockResolvedValueOnce(updated as never);

    const res = await patch(`/api/v1/schedule/exams/${EXAM_ID}/publish`, { state }, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ exam: updated });
    expect(schedule.publishExamEntry).toHaveBeenCalledWith(ctxFor(), EXAM_ID, state);
  });

  it('rejects an invalid publication state', async () => {
    const res = await patch(`/api/v1/schedule/exams/${EXAM_ID}/publish`, { state: 'live' }, admin());

    expect(res.status).toBe(400);
    expect(schedule.publishExamEntry).not.toHaveBeenCalled();
  });

  it('publish conflict → 422', async () => {
    vi.mocked(schedule.publishExamEntry).mockRejectedValueOnce(
      business('EXAM_CONFLICT', 'Cannot publish: the cohort has an overlapping published exam')
    );

    const res = await patch(`/api/v1/schedule/exams/${EXAM_ID}/publish`, { state: 'published' }, admin());

    expect(res.status).toBe(422);
    expect(await readJson<ApiErrorBody>(res)).toMatchObject({
      error: {
        code: 'EXAM_CONFLICT',
        message: 'Cannot publish: the cohort has an overlapping published exam',
      },
    });
    expect(schedule.publishExamEntry).toHaveBeenCalledWith(ctxFor(), EXAM_ID, 'published');
  });

  it('not-found → 404', async () => {
    vi.mocked(schedule.publishExamEntry).mockRejectedValueOnce(notFound('Exam entry'));

    const res = await patch(`/api/v1/schedule/exams/${EXAM_ID}/publish`, { state: 'published' }, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Exam entry not found');
  });
});

// ---------------------------------------------------------------------------
// DELETE /api/v1/schedule/exams/:id
// ---------------------------------------------------------------------------

describe('DELETE /api/v1/schedule/exams/:id', () => {
  it('admin deletes an exam', async () => {
    vi.mocked(schedule.deleteExamEntry).mockResolvedValueOnce(undefined);

    const res = await del(`/api/v1/schedule/exams/${EXAM_ID}`, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Exam entry removed' });
    expect(schedule.deleteExamEntry).toHaveBeenCalledWith(ctxFor(), EXAM_ID);
  });

  it('rejects a malformed id', async () => {
    const res = await del('/api/v1/schedule/exams/not-a-uuid', admin());

    expect(res.status).toBe(400);
    expect(schedule.deleteExamEntry).not.toHaveBeenCalled();
  });

  it('published exam → 422 EXAM_PUBLISHED', async () => {
    vi.mocked(schedule.deleteExamEntry).mockRejectedValueOnce(
      business('EXAM_PUBLISHED', 'Unpublish the exam entry before deleting it')
    );

    const res = await del(`/api/v1/schedule/exams/${EXAM_ID}`, admin());

    expect(res.status).toBe(422);
    expect(await readJson<ApiErrorBody>(res)).toMatchObject({
      error: { code: 'EXAM_PUBLISHED', message: 'Unpublish the exam entry before deleting it' },
    });
    expect(schedule.deleteExamEntry).toHaveBeenCalledWith(ctxFor(), EXAM_ID);
  });

  it('not-found → 404', async () => {
    vi.mocked(schedule.deleteExamEntry).mockRejectedValueOnce(notFound('Exam entry'));

    const res = await del(`/api/v1/schedule/exams/${EXAM_ID}`, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Exam entry not found');
  });
});
