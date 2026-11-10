// Batch 5E — HTTP-level tests for all 12 Ops endpoints
// (/api/v1/ops, src/routes/ops.ts). The real registered application
// (src/index.ts) is driven via app.request(); global middleware, CSRF/CORS,
// requireAuth/requireRole, zod validators and the handlers all run for real.
//
// Boundaries stubbed: Better Auth (createAuth), the Neon client
// (createDbClient), the ops service (../services/ops), the accounts
// repository (../repositories/accounts, for requireAuth's disabled-account
// lookup) and lib/scope (studentIdForUser/facultyIdForUser used by the fees
// and dashboard routes). Service business rules are owned by the approved
// Batch 4 tests; these tests pin route wiring, authorization, validation,
// response envelopes and exact service arguments.
//
// Production code is unchanged.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../index';
import * as ops from '../services/ops';
import { isUserDisabled } from '../repositories/accounts';
import * as scopeLib from '../lib/scope';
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
vi.mock('../services/ops');
vi.mock('../repositories/accounts');
vi.mock('../lib/scope');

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
  vi.mocked(ops.listCirculars).mockReset();
  vi.mocked(ops.createCircular).mockReset();
  vi.mocked(ops.updateCircular).mockReset();
  vi.mocked(ops.deleteCircular).mockReset();
  vi.mocked(ops.listFees).mockReset();
  vi.mocked(ops.createFee).mockReset();
  vi.mocked(ops.patchFee).mockReset();
  vi.mocked(ops.deleteFee).mockReset();
  vi.mocked(ops.listAudit).mockReset();
  vi.mocked(ops.adminDashboard).mockReset();
  vi.mocked(ops.facultyDashboard).mockReset();
  vi.mocked(ops.studentDashboard).mockReset();
  vi.mocked(ops.reportData).mockReset();
  vi.mocked(ops.globalSearch).mockReset();
});

// ---------------------------------------------------------------------------
// Fixtures and helpers
// ---------------------------------------------------------------------------

const STUDENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FACULTY_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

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
  { method: 'GET', path: '/api/v1/ops/circulars' },
  { method: 'POST', path: '/api/v1/ops/circulars', body: {} },
  { method: 'PATCH', path: `/api/v1/ops/circulars/${STUDENT_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/ops/circulars/${STUDENT_ID}` },
  { method: 'GET', path: '/api/v1/ops/fees' },
  { method: 'POST', path: '/api/v1/ops/fees', body: {} },
  { method: 'PATCH', path: `/api/v1/ops/fees/${STUDENT_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/ops/fees/${STUDENT_ID}` },
  { method: 'GET', path: '/api/v1/ops/audit' },
  { method: 'GET', path: '/api/v1/ops/dashboard' },
  { method: 'GET', path: '/api/v1/ops/dashboard/reports' },
  { method: 'GET', path: '/api/v1/ops/search' },
];

describe('authentication — all Ops endpoints', () => {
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
  { method: 'POST', path: '/api/v1/ops/circulars', body: {} },
  { method: 'PATCH', path: `/api/v1/ops/circulars/${STUDENT_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/ops/circulars/${STUDENT_ID}` },
  { method: 'POST', path: '/api/v1/ops/fees', body: {} },
  { method: 'PATCH', path: `/api/v1/ops/fees/${STUDENT_ID}`, body: {} },
  { method: 'DELETE', path: `/api/v1/ops/fees/${STUDENT_ID}` },
  { method: 'GET', path: '/api/v1/ops/audit' },
  { method: 'GET', path: '/api/v1/ops/dashboard/reports' },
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

describe('authorization — faculty cannot access fees', () => {
  it('GET /ops/fees → 403 FORBIDDEN for faculty', async () => {
    const res = await get('/api/v1/ops/fees', faculty());

    expect(res.status).toBe(403);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'FORBIDDEN',
        message: 'Faculty cannot access fee records',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(ops.listFees).not.toHaveBeenCalled();
    expect(ops.getOwnFees).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Circulars
// ---------------------------------------------------------------------------

describe('GET /api/v1/ops/circulars', () => {
  it('lists circulars for admins with default pagination and no state filter', async () => {
    const result = { data: [{ id: 'circ-1', title: 'C1' }], total: 1, page: 1, pageSize: 20 };
    vi.mocked(ops.listCirculars).mockResolvedValueOnce(result as never);

    const res = await get('/api/v1/ops/circulars', admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(result);
    expect(ops.listCirculars).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      { state: undefined }
    );
  });

  it('passes the state filter through for admins', async () => {
    vi.mocked(ops.listCirculars).mockResolvedValueOnce({ data: [], total: 0, page: 1, pageSize: 20 } as never);

    const res = await get('/api/v1/ops/circulars?state=draft', admin());

    expect(res.status).toBe(200);
    expect(ops.listCirculars).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      { state: 'draft' }
    );
  });

  it('forces currentlyValidPublished for non-admins regardless of query', async () => {
    vi.mocked(ops.listCirculars).mockResolvedValueOnce({ data: [], total: 0, page: 1, pageSize: 20 } as never);

    const res = await get('/api/v1/ops/circulars?state=draft', faculty());

    expect(res.status).toBe(200);
    expect(ops.listCirculars).toHaveBeenCalledWith(
      ctxFor('faculty'),
      { page: 1, pageSize: 20, q: undefined },
      { currentlyValidPublished: true }
    );
  });
});

describe('POST /api/v1/ops/circulars', () => {
  it('creates a circular for admins and forwards the validated body', async () => {
    const body = { title: 'C1', body: 'Important notice', state: 'published' as const };
    const created = { id: 'circ-1', ...body, authorId: TEST_USER.id };
    vi.mocked(ops.createCircular).mockResolvedValueOnce(created as never);

    const res = await post('/api/v1/ops/circulars', body, admin());

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ circular: created });
    expect(ops.createCircular).toHaveBeenCalledWith(ctxFor('admin'), body);
  });

  it('rejects missing title with the sanitized validation envelope', async () => {
    const res = await post('/api/v1/ops/circulars', { body: 'x' }, admin());

    expect(res.status).toBe(400);
    const parsed = (await res.json()) as ValidationErrorBody;
    expect(parsed.error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(parsed)).toContain('title');
    expect(ops.createCircular).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/v1/ops/circulars/:id', () => {
  it('updates a circular for admins', async () => {
    const updated = { id: 'circ-1', title: 'C1 revised' };
    vi.mocked(ops.updateCircular).mockResolvedValueOnce(updated as never);

    const res = await patch(`/api/v1/ops/circulars/${STUDENT_ID}`, { title: 'C1 revised' }, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ circular: updated });
    expect(ops.updateCircular).toHaveBeenCalledWith(ctxFor('admin'), STUDENT_ID, { title: 'C1 revised' });
  });

  it('rejects a malformed id', async () => {
    const res = await patch('/api/v1/ops/circulars/not-a-uuid', { title: 'X' }, admin());

    expect(res.status).toBe(400);
    expect(ops.updateCircular).not.toHaveBeenCalled();
  });

  it('maps a missing circular to 404', async () => {
    vi.mocked(ops.updateCircular).mockRejectedValueOnce(notFound('Circular'));

    const res = await patch(`/api/v1/ops/circulars/${STUDENT_ID}`, { title: 'X' }, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Circular not found');
  });
});

describe('DELETE /api/v1/ops/circulars/:id', () => {
  it('deletes a circular for admins', async () => {
    vi.mocked(ops.deleteCircular).mockResolvedValueOnce(undefined);

    const res = await del(`/api/v1/ops/circulars/${STUDENT_ID}`, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Circular deleted' });
    expect(ops.deleteCircular).toHaveBeenCalledWith(ctxFor('admin'), STUDENT_ID);
  });

  it('rejects a malformed id', async () => {
    const res = await del('/api/v1/ops/circulars/not-a-uuid', admin());

    expect(res.status).toBe(400);
    expect(ops.deleteCircular).not.toHaveBeenCalled();
  });

  it('maps a missing circular to 404', async () => {
    vi.mocked(ops.deleteCircular).mockRejectedValueOnce(notFound('Circular'));

    const res = await del(`/api/v1/ops/circulars/${STUDENT_ID}`, admin());

    expect(res.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Fees
// ---------------------------------------------------------------------------

describe('GET /api/v1/ops/fees', () => {
  it('lists fees for admins with default pagination and no filters', async () => {
    const result = { data: [{ id: 'fee-1' }], total: 1, page: 1, pageSize: 20 };
    vi.mocked(ops.listFees).mockResolvedValueOnce(result as never);

    const res = await get('/api/v1/ops/fees', admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(result);
    expect(ops.listFees).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      { studentId: undefined, status: undefined, academicTerm: undefined }
    );
  });

  it('passes filters through for admins', async () => {
    vi.mocked(ops.listFees).mockResolvedValueOnce({ data: [], total: 0, page: 1, pageSize: 20 } as never);

    const res = await get(
      '/api/v1/ops/fees?studentId=' + STUDENT_ID + '&status=unpaid&academicTerm=2026-S1',
      admin()
    );

    expect(res.status).toBe(200);
    expect(ops.listFees).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      { studentId: STUDENT_ID, status: 'unpaid', academicTerm: '2026-S1' }
    );
  });

  it('denies faculty access to fee records', async () => {
    const res = await get('/api/v1/ops/fees', faculty());

    expect(res.status).toBe(403);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'FORBIDDEN',
        message: 'Faculty cannot access fee records',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(ops.listFees).not.toHaveBeenCalled();
    expect(ops.getOwnFees).not.toHaveBeenCalled();
  });

  it('lists a student\'s own fees scoped to the authenticated student', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce('stu-1');
    const result = { data: [{ id: 'fee-1' }], total: 1, page: 1, pageSize: 20 };
    vi.mocked(ops.getOwnFees).mockResolvedValueOnce(result as never);

    const res = await get('/api/v1/ops/fees', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(result);
    expect(scopeLib.studentIdForUser).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
    expect(ops.getOwnFees).toHaveBeenCalledWith(ctxFor('student'), 'stu-1', {
      page: 1,
      pageSize: 20,
      q: undefined,
    });
  });

  it('returns an empty list for students without a profile', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValue(null);

    const res = await get('/api/v1/ops/fees', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [], total: 0, page: 1, pageSize: 20 });
    expect(ops.getOwnFees).not.toHaveBeenCalled();
  });
});

describe('POST /api/v1/ops/fees', () => {
  const body = {
    studentId: STUDENT_ID,
    feeType: 'tuition',
    academicTerm: '2026-S1',
    amountDue: 1000,
    dueDate: '2026-12-31',
  };

  it('creates a fee record for admins', async () => {
    const created = { id: 'fee-1', ...body };
    vi.mocked(ops.createFee).mockResolvedValueOnce(created as never);

    const res = await post('/api/v1/ops/fees', body, admin());

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ fee: created });
    expect(ops.createFee).toHaveBeenCalledWith(ctxFor('admin'), body);
  });

  it('rejects invalid input', async () => {
    const res = await post('/api/v1/ops/fees', { ...body, studentId: 'not-a-uuid' }, admin());

    expect(res.status).toBe(400);
    const parsed = (await res.json()) as ValidationErrorBody;
    expect(parsed.error.code).toBe('VALIDATION_FAILED');
    expect(ops.createFee).not.toHaveBeenCalled();
  });

  it('maps service business errors to 422', async () => {
    vi.mocked(ops.createFee).mockRejectedValueOnce(
      business('INVALID_FEE_AMOUNT', 'Amount due cannot be negative')
    );

    const res = await post('/api/v1/ops/fees', body, admin());

    expect(res.status).toBe(422);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'INVALID_FEE_AMOUNT',
        message: 'Amount due cannot be negative',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
  });
});

describe('PATCH /api/v1/ops/fees/:id', () => {
  it('patches a fee for admins', async () => {
    const updated = { id: 'fee-1', amountPaid: '50.00', status: 'partially_paid' };
    vi.mocked(ops.patchFee).mockResolvedValueOnce(updated as never);

    const res = await patch(`/api/v1/ops/fees/${STUDENT_ID}`, { addPayment: 50 }, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ fee: updated });
    expect(ops.patchFee).toHaveBeenCalledWith(ctxFor('admin'), STUDENT_ID, { addPayment: 50 });
  });

  it('rejects an empty patch at the validator', async () => {
    const res = await patch(`/api/v1/ops/fees/${STUDENT_ID}`, {}, admin());

    expect(res.status).toBe(400);
    const parsed = (await res.json()) as ValidationErrorBody;
    expect(parsed.error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(parsed)).toContain('addPayment');
    expect(ops.patchFee).not.toHaveBeenCalled();
  });

  it('rejects a malformed id', async () => {
    const res = await patch('/api/v1/ops/fees/not-a-uuid', { addPayment: 50 }, admin());

    expect(res.status).toBe(400);
    expect(ops.patchFee).not.toHaveBeenCalled();
  });

  it('maps a missing fee to 404', async () => {
    vi.mocked(ops.patchFee).mockRejectedValueOnce(notFound('Fee record'));

    const res = await patch(`/api/v1/ops/fees/${STUDENT_ID}`, { addPayment: 50 }, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Fee record not found');
  });

  it('maps payment exceeding the due amount to 422', async () => {
    vi.mocked(ops.patchFee).mockRejectedValueOnce(
      business('PAID_EXCEEDS_DUE', 'Amount paid cannot exceed the amount due')
    );

    const res = await patch(`/api/v1/ops/fees/${STUDENT_ID}`, { addPayment: 2000 }, admin());

    expect(res.status).toBe(422);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'PAID_EXCEEDS_DUE',
        message: 'Amount paid cannot exceed the amount due',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
  });
});

describe('DELETE /api/v1/ops/fees/:id', () => {
  it('deletes a fee record for admins', async () => {
    vi.mocked(ops.deleteFee).mockResolvedValueOnce(undefined);

    const res = await del(`/api/v1/ops/fees/${STUDENT_ID}`, admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Fee record deleted' });
    expect(ops.deleteFee).toHaveBeenCalledWith(ctxFor('admin'), STUDENT_ID);
  });

  it('rejects a malformed id', async () => {
    const res = await del('/api/v1/ops/fees/not-a-uuid', admin());

    expect(res.status).toBe(400);
    expect(ops.deleteFee).not.toHaveBeenCalled();
  });

  it('maps a missing fee to 404', async () => {
    vi.mocked(ops.deleteFee).mockRejectedValueOnce(notFound('Fee record'));

    const res = await del(`/api/v1/ops/fees/${STUDENT_ID}`, admin());

    expect(res.status).toBe(404);
    expect((await readJson<ApiErrorBody>(res)).error.message).toBe('Fee record not found');
  });
});

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

describe('GET /api/v1/ops/audit', () => {
  it('lists audit events for admins', async () => {
    const result = { data: [{ id: 'audit-1' }], total: 1, page: 1, pageSize: 20 };
    vi.mocked(ops.listAudit).mockResolvedValueOnce(result as never);

    const res = await get('/api/v1/ops/audit', admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(result);
    expect(ops.listAudit).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      { action: undefined, resourceType: undefined }
    );
  });

  it('passes action and resourceType filters through', async () => {
    vi.mocked(ops.listAudit).mockResolvedValueOnce({ data: [], total: 0, page: 1, pageSize: 20 } as never);

    const res = await get('/api/v1/ops/audit?action=fee.created&resourceType=fee_record', admin());

    expect(res.status).toBe(200);
    expect(ops.listAudit).toHaveBeenCalledWith(
      ctxFor('admin'),
      { page: 1, pageSize: 20, q: undefined },
      { action: 'fee.created', resourceType: 'fee_record' }
    );
  });

  it('denies faculty access', async () => {
    const res = await get('/api/v1/ops/audit', faculty());

    expect(res.status).toBe(403);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'FORBIDDEN',
        message: 'Insufficient permissions',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(ops.listAudit).not.toHaveBeenCalled();
  });

  it('denies student access', async () => {
    const res = await get('/api/v1/ops/audit', student());

    expect(res.status).toBe(403);
    expect(ops.listAudit).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

describe('GET /api/v1/ops/dashboard', () => {
  it('returns the admin dashboard for admins', async () => {
    const dashboard = { metrics: { activeStudents: 10 }, recentCirculars: [], recentAudit: [] };
    vi.mocked(ops.adminDashboard).mockResolvedValueOnce(dashboard as never);

    const res = await get('/api/v1/ops/dashboard', admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ role: 'admin', ...dashboard });
    expect(ops.adminDashboard).toHaveBeenCalledWith(ctxFor('admin'));
  });

  it('returns the faculty dashboard for faculty with a profile', async () => {
    vi.mocked(scopeLib.facultyIdForUser).mockResolvedValueOnce(FACULTY_ID);
    const dashboard = { subjectIds: [], subjectCount: 0, subjects: [], todayClasses: [], pendingGrading: 0, draftResults: 0, upcomingAssignments: [], recentCirculars: [] };
    vi.mocked(ops.facultyDashboard).mockResolvedValueOnce(dashboard as never);

    const res = await get('/api/v1/ops/dashboard', faculty());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ role: 'faculty', ...dashboard });
    expect(scopeLib.facultyIdForUser).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
    expect(ops.facultyDashboard).toHaveBeenCalledWith(ctxFor('faculty'), FACULTY_ID);
  });

  it('returns the no-profile response for faculty without a profile', async () => {
    vi.mocked(scopeLib.facultyIdForUser).mockResolvedValue(null);

    const res = await get('/api/v1/ops/dashboard', faculty());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      role: 'faculty',
      subjectIds: [],
      subjectCount: 0,
      subjects: [],
      todayClasses: [],
      pendingGrading: 0,
      draftResults: 0,
      upcomingAssignments: [],
      recentCirculars: [],
      message: 'No faculty profile linked yet',
    });
    expect(ops.facultyDashboard).not.toHaveBeenCalled();
  });

  it('returns the student dashboard for students with a profile', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValueOnce(STUDENT_ID);
    const dashboard = { fees: [], totalDue: 0, totalPaid: 0, recentResults: [] };
    vi.mocked(ops.studentDashboard).mockResolvedValueOnce(dashboard as never);

    const res = await get('/api/v1/ops/dashboard', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ role: 'student', ...dashboard });
    expect(scopeLib.studentIdForUser).toHaveBeenCalledWith(getDbStub(), TEST_USER.id);
    expect(ops.studentDashboard).toHaveBeenCalledWith(ctxFor('student'), STUDENT_ID);
  });

  it('returns the no-profile response for students without a profile', async () => {
    vi.mocked(scopeLib.studentIdForUser).mockResolvedValue(null);

    const res = await get('/api/v1/ops/dashboard', student());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      role: 'student',
      message: 'No student profile linked yet',
      fees: [],
      totalDue: 0,
      totalPaid: 0,
      recentResults: [],
    });
    expect(ops.studentDashboard).not.toHaveBeenCalled();
  });
});

describe('GET /api/v1/ops/dashboard/reports', () => {
  it('returns the admin report data', async () => {
    const report = { studentsPerProgram: [], feeTotals: [], publishedResults: [] };
    vi.mocked(ops.reportData).mockResolvedValueOnce(report as never);

    const res = await get('/api/v1/ops/dashboard/reports', admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(report);
    expect(ops.reportData).toHaveBeenCalledWith(ctxFor('admin'));
  });

  it('denies faculty access', async () => {
    const res = await get('/api/v1/ops/dashboard/reports', faculty());

    expect(res.status).toBe(403);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'FORBIDDEN',
        message: 'Insufficient permissions',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(ops.reportData).not.toHaveBeenCalled();
  });

  it('denies student access', async () => {
    const res = await get('/api/v1/ops/dashboard/reports', student());

    expect(res.status).toBe(403);
    expect(ops.reportData).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

describe('GET /api/v1/ops/search', () => {
  it('returns an empty result set for queries shorter than two characters', async () => {
    const res = await get('/api/v1/ops/search?q=a', admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ results: [] });
    expect(ops.globalSearch).not.toHaveBeenCalled();
  });

  it('searches as admin', async () => {
    vi.mocked(ops.globalSearch).mockResolvedValueOnce([{ type: 'student', label: 'Ada Lovelace', detail: 'STU-1', to: '/students' }] as never);

    const res = await get('/api/v1/ops/search?q=ada', admin());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ results: [{ type: 'student', label: 'Ada Lovelace', detail: 'STU-1', to: '/students' }] });
    expect(ops.globalSearch).toHaveBeenCalledWith(ctxFor('admin'), 'ada');
  });

  it('searches as faculty', async () => {
    vi.mocked(ops.globalSearch).mockResolvedValueOnce([] as never);

    const res = await get('/api/v1/ops/search?q=ada', faculty());

    expect(res.status).toBe(200);
    expect(ops.globalSearch).toHaveBeenCalledWith(ctxFor('faculty'), 'ada');
  });

  it('searches as student', async () => {
    vi.mocked(ops.globalSearch).mockResolvedValueOnce([] as never);

    const res = await get('/api/v1/ops/search?q=ada', student());

    expect(res.status).toBe(200);
    expect(ops.globalSearch).toHaveBeenCalledWith(ctxFor('student'), 'ada');
  });

  it('trims and caps the query before passing it to the service', async () => {
    vi.mocked(ops.globalSearch).mockResolvedValueOnce([] as never);

    const res = await get('/api/v1/ops/search?q=' + 'x'.repeat(200), admin());

    expect(res.status).toBe(200);
    expect(ops.globalSearch).toHaveBeenCalledWith(ctxFor('admin'), 'x'.repeat(100));
  });
});

// ---------------------------------------------------------------------------
// Disabled-account enforcement and generic errors
// ---------------------------------------------------------------------------

describe('disabled-account enforcement', () => {
  it('blocks disabled admins at requireAuth', async () => {
    vi.mocked(isUserDisabled).mockResolvedValueOnce(true);

    const res = await get('/api/v1/ops/audit', admin());

    expect(res.status).toBe(403);
    expect(await readJson<ApiErrorBody>(res)).toEqual({
      error: {
        code: 'ACCOUNT_DISABLED',
        message: 'This account has been disabled. Contact an administrator.',
        requestId: expect.stringMatching(UUID_V4),
      },
    });
    expect(ops.listAudit).not.toHaveBeenCalled();
  });
});

describe('generic errors', () => {
  it('maps service failures to the generic 500 without leaking details', async () => {
    vi.mocked(ops.listCirculars).mockRejectedValueOnce(new Error('boom-internal-detail'));

    const res = await get('/api/v1/ops/circulars', admin());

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
