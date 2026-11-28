import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { eq } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { submission } from '@campusos/db';
import app from '../../src/index';
import { ASSIGNMENT_LOCK_KEY } from '../../src/db/offeringLock';
import {
  getSubmissionById,
  upsertSubmission as upsertSubmissionRepo,
} from '../../src/repositories/learning';
import { createAssignment, gradeSubmission, upsertOwnSubmission } from '../../src/services/learning';
import { jsonInit, readJson, sessionHeaders } from '../../src/test/http';
import { createSession, postgresUrl, withSessions, type LocalSession } from './db';
import { adminCtx, seedBase, studentCtx, type BaseFixture } from './fixtures';

vi.hoisted(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const harness = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock('../../src/auth/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/auth/config')>();
  const { getAuthStub } = await import('../../src/test/http');
  return {
    ...actual,
    createAuth: vi.fn(() => getAuthStub()) as unknown as typeof actual.createAuth,
  };
});

vi.mock('../../src/db/client', () => ({
  createDbClient: vi.fn(() => harness.db as never),
}));

interface ErrorResponse {
  error: { code: string; message?: string; details?: Record<string, unknown> };
}

interface SubmissionResponse {
  submission: { id: string; content: string | null; status: string };
}

let session: LocalSession | undefined;
let fixture: BaseFixture | undefined;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function errorCode(reason: unknown) {
  return typeof reason === 'object' && reason !== null && 'code' in reason
    ? String((reason as { code: unknown }).code)
    : undefined;
}

beforeAll(() => {
  process.env.DATABASE_URL = postgresUrl();
  process.env.BETTER_AUTH_SECRET = 'test-secret-that-is-at-least-32-characters!';
  process.env.BETTER_AUTH_URL = 'https://auth.api.test';
  process.env.CORS_ORIGIN = 'https://app.api.test';
  process.env.APP_ENV = 'test';
  session = createSession();
  harness.db = session.db;
});

afterAll(async () => {
  await session?.close();
  vi.restoreAllMocks();
});

beforeEach(async () => {
  vi.clearAllMocks();
  fixture = await seedBase(session!.db);
});

async function publishedAssignment() {
  return createAssignment(adminCtx(session!.db, fixture!), fixture!.adminUserId, {
    title: `Assignment ${randomUUID()}`,
    description: 'Submission integrity target',
    subjectId: fixture!.subjectId,
    courseId: fixture!.courseId,
    semester: fixture!.semester,
    issueDate: '2026-01-01',
    dueDate: '2099-12-31',
    maxMarks: 100,
    publicationState: 'published',
  });
}

async function submit(assignmentId: string, content: string, db = session!.db) {
  return upsertOwnSubmission(studentCtx(db, fixture!), fixture!.studentUserId, assignmentId, { content });
}

function postSubmission(assignmentId: string, content: string) {
  return app.request(
    '/api/v1/learning/submissions',
    jsonInit('POST', { assignmentId, content }, sessionHeaders({
      role: 'student',
      userId: fixture!.studentUserId,
    }))
  );
}

async function withBlockedAssignmentLock(run: (_release: () => Promise<void>) => Promise<void>) {
  const client = new Client({ connectionString: postgresUrl() });
  await client.connect();
  await client.query('begin');
  await client.query('select pg_advisory_xact_lock($1)', [ASSIGNMENT_LOCK_KEY]);
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    try {
      await client.query('commit');
    } finally {
      await client.end();
    }
  };
  try {
    await run(release);
  } catch (error) {
    if (!released) {
      await client.query('rollback');
      await client.end();
    }
    throw error;
  }
}

describe('submission immutability at the PostgreSQL boundary', () => {
  it('accepts an editable submission through the real HTTP/service/repository path', async () => {
    const assignment = await publishedAssignment();

    const res = await postSubmission(assignment.id, 'HTTP answer');

    expect(res.status).toBe(201);
    const body = await readJson<SubmissionResponse>(res);
    expect(body.submission).toMatchObject({ content: 'HTTP answer', status: 'submitted' });
    await expect(getSubmissionById(session!.db, body.submission.id)).resolves.toMatchObject({
      assignmentId: assignment.id,
      studentId: fixture!.studentId,
      content: 'HTTP answer',
      status: 'submitted',
    });
  });

  it('keeps graded content and timestamps unchanged when a student resubmits', async () => {
    const assignment = await publishedAssignment();
    const original = await submit(assignment.id, 'Original answer');
    const graded = await gradeSubmission(adminCtx(session!.db, fixture!), fixture!.adminUserId, original.id, {
      marks: 80,
      return: false,
    });

    const serviceAttempt = upsertOwnSubmission(
      studentCtx(session!.db, fixture!),
      fixture!.studentUserId,
      assignment.id,
      { content: 'Overwrite answer' },
    );
    await expect(serviceAttempt).rejects.toMatchObject({
      code: 'CONFLICT',
      details: { status: 'graded' },
    });

    const res = await postSubmission(assignment.id, 'HTTP overwrite');
    expect(res.status).toBe(409);
    await expect(readJson<ErrorResponse>(res)).resolves.toMatchObject({
      error: { code: 'CONFLICT', details: { status: 'graded' } },
    });

    const after = await getSubmissionById(session!.db, original.id);
    expect(after).toMatchObject({
      content: 'Original answer',
      status: 'graded',
      marks: '80.00',
      submittedAt: graded.submittedAt,
      updatedAt: graded.updatedAt,
    });
  });

  it('keeps returned content and timestamps unchanged when a student resubmits', async () => {
    const assignment = await publishedAssignment();
    const original = await submit(assignment.id, 'Returned answer');
    const returned = await gradeSubmission(adminCtx(session!.db, fixture!), fixture!.adminUserId, original.id, {
      marks: 70,
      feedback: 'Needs revision',
      return: true,
    });

    await expect(submit(assignment.id, 'Overwrite answer')).rejects.toMatchObject({
      code: 'CONFLICT',
      details: { status: 'returned' },
    });

    const after = await getSubmissionById(session!.db, original.id);
    expect(after).toMatchObject({
      content: 'Returned answer',
      status: 'returned',
      marks: '70.00',
      feedback: 'Needs revision',
      submittedAt: returned.submittedAt,
      updatedAt: returned.updatedAt,
    });
  });

  it('blocks a stale client that bypasses the service status check', async () => {
    const assignment = await publishedAssignment();
    const original = await submit(assignment.id, 'Graded answer');
    const graded = await gradeSubmission(adminCtx(session!.db, fixture!), fixture!.adminUserId, original.id, {
      marks: 90,
      return: false,
    });

    await expect(upsertSubmissionRepo(session!.db, {
      id: randomUUID(),
      assignmentId: assignment.id,
      studentId: fixture!.studentId,
      content: 'Stale overwrite',
      submittedAt: new Date('2026-02-01T00:00:00.000Z'),
      status: 'late',
    })).resolves.toBeNull();

    const after = await getSubmissionById(session!.db, original.id);
    expect(after).toMatchObject({
      content: 'Graded answer',
      status: 'graded',
      marks: '90.00',
      submittedAt: graded.submittedAt,
      updatedAt: graded.updatedAt,
    });
  });

  it('prevents a concurrent resubmission from overwriting a graded row', async () => {
    const assignment = await publishedAssignment();
    const original = await submit(assignment.id, 'Graded before race');

    let gradedRow: Awaited<ReturnType<typeof gradeSubmission>> | undefined;
    let submitFailure: unknown;
    await withBlockedAssignmentLock(async (release) => {
      await withSessions(2, async ([gradeSession, submitSession]) => {
        const gradePromise = gradeSubmission(
          adminCtx(gradeSession.db, fixture!, 'req-grade'),
          fixture!.adminUserId,
          original.id,
          { marks: 95, return: false },
        );
        await delay(25);
        const submitPromise = upsertOwnSubmission(
          studentCtx(submitSession.db, fixture!, 'req-submit'),
          fixture!.studentUserId,
          assignment.id,
          { content: 'Racing overwrite' },
        );
        await release();
        const outcomes = await Promise.allSettled([gradePromise, submitPromise]);
        expect(outcomes[0].status).toBe('fulfilled');
        expect(outcomes[1].status).toBe('rejected');
        if (outcomes[0].status === 'fulfilled') gradedRow = outcomes[0].value;
        if (outcomes[1].status === 'rejected') submitFailure = outcomes[1].reason;
      });
    });

    expect(errorCode(submitFailure)).toBe('CONFLICT');
    const after = await getSubmissionById(session!.db, original.id);
    expect(after).toMatchObject({
      content: 'Graded before race',
      status: 'graded',
      marks: '95.00',
      submittedAt: original.submittedAt,
      updatedAt: gradedRow!.updatedAt,
    });
  });

  it('handles concurrent duplicate submissions with one persisted row', async () => {
    const assignment = await publishedAssignment();

    await withBlockedAssignmentLock(async (release) => {
      await withSessions(2, async ([firstSession, secondSession]) => {
        const first = submit(assignment.id, 'First answer', firstSession.db);
        await delay(25);
        const second = submit(assignment.id, 'Second answer', secondSession.db);
        await release();
        const outcomes = await Promise.allSettled([first, second]);
        expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(2);
      });
    });

    const rows = await session!.db.select().from(submission).where(eq(submission.assignmentId, assignment.id));
    expect(rows).toHaveLength(1);
    expect(['First answer', 'Second answer']).toContain(rows[0].content);
    expect(rows[0].status).toBe('submitted');
  });

  it('preserves grading and return workflows', async () => {
    const gradedAssignment = await publishedAssignment();
    const returnedAssignment = await publishedAssignment();
    const gradedSubmission = await submit(gradedAssignment.id, 'Grade me');
    const returnedSubmission = await submit(returnedAssignment.id, 'Return me');

    const graded = await gradeSubmission(
      adminCtx(session!.db, fixture!),
      fixture!.adminUserId,
      gradedSubmission.id,
      { marks: 100, return: false },
    );
    const returned = await gradeSubmission(
      adminCtx(session!.db, fixture!),
      fixture!.adminUserId,
      returnedSubmission.id,
      { marks: 55, feedback: 'See comments', return: true },
    );

    expect(graded).toMatchObject({ status: 'graded', marks: '100.00' });
    expect(returned).toMatchObject({ status: 'returned', marks: '55.00', feedback: 'See comments' });
  });
});
