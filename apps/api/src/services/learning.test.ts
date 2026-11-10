// Batch 4D — service-layer tests for services/learning.ts.
// Repositories (learning + academic), lib/scope, and lib/audit are mocked;
// lib/errors, lib/grades.computeGrade (real derivation), and lib/pagination
// stay real; service logic stays real.
// Clock control: publication timestamps, submission cutoff status, and
// gradedAt use fake Date timers, restored after every test.
// Contracts asserted as current behavior:
// - assertCanManageSubject: admin bypasses scope entirely; non-admin resolves
//   the faculty profile then asserts subject assignment;
// - subject moves authorize source AND target (two scope round-trips);
// - updateResult forbids student/subject/assessmentType re-association;
// - grade: manual entry wins, else recomputed by real computeGrade;
// - upsertOwnSubmission resolves the authoritative student cohort and rejects
//   missing/mismatched program-semester pairs before reading submissions;
// - upsertOwnSubmission intentionally writes NO audit entry;
// - submission cutoff is inclusive: now <= dueDate T23:59:59.999Z.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../db/client';
import { writeAudit } from '../lib/audit';
import type { ListQuery } from '../lib/pagination';
import * as academicRepo from '../repositories/academic';
import * as learningRepo from '../repositories/learning';
import * as peopleRepo from '../repositories/people';
import * as scope from '../lib/scope';
import type { AuthCtx } from './people';
import {
  createAssignment,
  createNote,
  createResult,
  deleteAssignment,
  deleteNote,
  deleteResult,
  getOwnSubmission,
  gradeSubmission,
  listResultsForFaculty,
  marksForSubmission,
  publishResult,
  updateAssignment,
  updateNote,
  updateResult,
  upsertOwnSubmission,
  validateFacultyResultsScope,
  type AssignmentInput,
  type NoteInput,
  type ResultInput,
} from './learning';

vi.mock('../repositories/learning');
vi.mock('../repositories/academic');
vi.mock('../repositories/people');
vi.mock('../lib/scope');
vi.mock('../lib/audit');

const db = {} as Database;
const ctx: AuthCtx = { db, actorUserId: 'user-1', requestId: 'req-1' };
const adminCtx: AuthCtx = { ...ctx, role: 'admin' };
const facultyCtx: AuthCtx = { ...ctx, role: 'faculty' };
const studentCtx: AuthCtx = { ...ctx, role: 'student' };
const query: ListQuery = { page: 2, pageSize: 10 };
const FROZEN_NOW = '2026-06-10T12:00:00.000Z';

/** Assert mocks were invoked in the given order (strictly increasing). */
function expectSequence(...mocks: Array<{ mock: { invocationCallOrder: number[] } }>) {
  const orders = mocks.map((m) => m.mock.invocationCallOrder[0]);
  for (let i = 1; i < orders.length; i++) {
    expect(orders[i]).toBeGreaterThan(orders[i - 1]);
  }
}

function freezeClock(at = FROZEN_NOW) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(at));
}

function mockFacultyScope(facultyId = 'f-1') {
  vi.mocked(scope.requireFacultyIdForUser).mockResolvedValue(facultyId);
}

beforeEach(() => {
  vi.resetAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

// Results ----------------------------------------------------------------------

describe('createResult', () => {
  const input: ResultInput = {
    studentId: 'stu-1',
    subjectId: 's-1',
    academicTerm: '2026-S1',
    assessmentType: 'exam',
    marksObtained: 84,
    maxMarks: 100,
  };

  it('rejects maxMarks <= 0 before negative marks (validation order) without inserting', async () => {
    await expect(
      createResult(adminCtx, { ...input, maxMarks: 0, marksObtained: -1 }),
    ).rejects.toMatchObject({
      code: 'INVALID_MAX_MARKS',
      status: 422,
      message: 'Maximum marks must be greater than 0',
    });
    expect(learningRepo.insertResult).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects negative marks without inserting', async () => {
    await expect(createResult(adminCtx, { ...input, marksObtained: -1 })).rejects.toMatchObject({
      code: 'INVALID_MARKS',
      status: 422,
      message: 'Marks cannot be negative',
    });
    expect(learningRepo.insertResult).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects marks above the maximum without inserting', async () => {
    await expect(createResult(adminCtx, { ...input, marksObtained: 101 })).rejects.toMatchObject({
      code: 'MARKS_EXCEED_MAXIMUM',
      status: 422,
      message: 'Marks obtained cannot exceed maximum marks',
    });
    expect(learningRepo.insertResult).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('derives the grade with the real computeGrade and inserts as draft, then audits', async () => {
    const created = { id: 'res-1' };
    vi.mocked(learningRepo.insertResult).mockResolvedValue(created as never);

    const out = await createResult(adminCtx, input);

    expect(out).toEqual(created);
    // 84/100 = 84% → band B from the real lib/grades scale.
    expect(learningRepo.insertResult).toHaveBeenCalledWith(db, {
      ...input,
      marksObtained: '84',
      maxMarks: '100',
      grade: 'B',
      publicationState: 'draft',
    });
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'result.created',
      resourceType: 'result',
      resourceId: 'res-1',
      requestId: 'req-1',
      metadata: { studentId: 'stu-1', subjectId: 's-1' },
    });
    expectSequence(vi.mocked(learningRepo.insertResult), vi.mocked(writeAudit));
  });

  it('keeps a manually entered grade instead of deriving one', async () => {
    vi.mocked(learningRepo.insertResult).mockResolvedValue({ id: 'res-1' } as never);

    await createResult(adminCtx, { ...input, grade: 'A+' });

    expect(learningRepo.insertResult).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ grade: 'A+' }),
    );
  });

  it('propagates insert failures without auditing', async () => {
    const err = new Error('db down');
    vi.mocked(learningRepo.insertResult).mockRejectedValue(err);

    await expect(createResult(adminCtx, input)).rejects.toBe(err);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('updateResult', () => {
  const existing = (over: Partial<Record<string, unknown>> = {}) => ({
    id: 'res-1',
    studentId: 'stu-1',
    subjectId: 's-1',
    academicTerm: '2026-S1',
    assessmentType: 'exam',
    marksObtained: '80.00',
    maxMarks: '100.00',
    grade: 'B',
    publicationState: 'draft',
    publishedAt: null,
    ...over,
  });

  it('throws NOT_FOUND for a missing result before any association check', async () => {
    vi.mocked(learningRepo.getResultById).mockResolvedValue(null as never);

    await expect(updateResult(adminCtx, 'missing', { marksObtained: 90 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Result not found',
    });
    expect(learningRepo.updateResult).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it.each([
    { key: 'studentId', patch: { studentId: 'stu-2' } },
    { key: 'subjectId', patch: { subjectId: 's-2' } },
    { key: 'assessmentType', patch: { assessmentType: 'quiz' as const } },
  ])('forbids changing $key on an existing result', async ({ patch }) => {
    vi.mocked(learningRepo.getResultById).mockResolvedValue(existing() as never);

    await expect(updateResult(adminCtx, 'res-1', patch)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
      message: 'Student/subject/type association cannot be changed on an existing result',
    });
    expect(learningRepo.updateResult).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('recomputes the grade from merged marks when marks change', async () => {
    freezeClock();
    vi.mocked(learningRepo.getResultById).mockResolvedValue(existing() as never);
    vi.mocked(learningRepo.updateResult).mockResolvedValue(existing({ marksObtained: '91.00', grade: 'A' }) as never);

    const out = await updateResult(adminCtx, 'res-1', { marksObtained: 91 });

    expect(out).toEqual(existing({ marksObtained: '91.00', grade: 'A' }));
    // 91/100 → A from the real grade scale; existing strings normalized via Number.
    expect(learningRepo.updateResult).toHaveBeenCalledWith(db, 'res-1', {
      academicTerm: undefined,
      marksObtained: '91',
      maxMarks: '100',
      grade: 'A',
      publicationState: undefined,
      publishedAt: null,
    });
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'result.updated',
      resourceType: 'result',
      resourceId: 'res-1',
      requestId: 'req-1',
      metadata: { published: undefined },
    });
    expectSequence(
      vi.mocked(learningRepo.getResultById),
      vi.mocked(learningRepo.updateResult),
      vi.mocked(writeAudit),
    );
  });

  it('a manual grade patch wins even when marks also change', async () => {
    vi.mocked(learningRepo.getResultById).mockResolvedValue(existing() as never);
    vi.mocked(learningRepo.updateResult).mockResolvedValue(existing({ grade: 'P' }) as never);

    await updateResult(adminCtx, 'res-1', { marksObtained: 50, grade: 'P' });

    expect(learningRepo.updateResult).toHaveBeenCalledWith(
      db,
      'res-1',
      expect.objectContaining({ marksObtained: '50', grade: 'P' }),
    );
  });

  it('passes the existing grade through when neither grade nor marks are patched', async () => {
    vi.mocked(learningRepo.getResultById).mockResolvedValue(existing() as never);
    vi.mocked(learningRepo.updateResult).mockResolvedValue(existing() as never);

    await updateResult(adminCtx, 'res-1', { academicTerm: '2026-S2' });

    expect(learningRepo.updateResult).toHaveBeenCalledWith(db, 'res-1', {
      academicTerm: '2026-S2',
      marksObtained: '80',
      maxMarks: '100',
      grade: 'B',
      publicationState: undefined,
      publishedAt: null,
    });
  });

  it('sends grade as undefined when the existing grade is null and nothing is patched', async () => {
    vi.mocked(learningRepo.getResultById).mockResolvedValue(existing({ grade: null }) as never);
    vi.mocked(learningRepo.updateResult).mockResolvedValue(existing({ grade: null }) as never);

    await updateResult(adminCtx, 'res-1', {});

    expect(learningRepo.updateResult).toHaveBeenCalledWith(
      db,
      'res-1',
      expect.objectContaining({ grade: undefined }),
    );
  });

  it('first publish stamps publishedAt with now and audits metadata.published = true', async () => {
    freezeClock();
    vi.mocked(learningRepo.getResultById).mockResolvedValue(existing() as never);
    vi.mocked(learningRepo.updateResult).mockResolvedValue(
      existing({ publicationState: 'published', publishedAt: new Date(FROZEN_NOW) }) as never,
    );

    const out = await updateResult(adminCtx, 'res-1', { publicationState: 'published' });

    expect(out.publicationState).toBe('published');
    expect(learningRepo.updateResult).toHaveBeenCalledWith(db, 'res-1', {
      academicTerm: undefined,
      marksObtained: '80',
      maxMarks: '100',
      grade: 'B',
      publicationState: 'published',
      publishedAt: new Date(FROZEN_NOW),
    });
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { published: true } }),
    );
  });

  it('republishing an already-published result preserves publishedAt and does not re-flag metadata', async () => {
    const stamped = new Date('2026-05-01T00:00:00.000Z');
    vi.mocked(learningRepo.getResultById).mockResolvedValue(
      existing({ publicationState: 'published', publishedAt: stamped }) as never,
    );
    vi.mocked(learningRepo.updateResult).mockResolvedValue(
      existing({ publicationState: 'published', publishedAt: stamped }) as never,
    );

    await updateResult(adminCtx, 'res-1', { publicationState: 'published' });

    expect(learningRepo.updateResult).toHaveBeenCalledWith(
      db,
      'res-1',
      expect.objectContaining({ publishedAt: stamped }),
    );
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { published: undefined } }),
    );
  });

  it('unpublishing (archived) preserves the original publishedAt', async () => {
    const stamped = new Date('2026-05-01T00:00:00.000Z');
    vi.mocked(learningRepo.getResultById).mockResolvedValue(
      existing({ publicationState: 'published', publishedAt: stamped }) as never,
    );
    vi.mocked(learningRepo.updateResult).mockResolvedValue(
      existing({ publicationState: 'archived', publishedAt: stamped }) as never,
    );

    await updateResult(adminCtx, 'res-1', { publicationState: 'archived' });

    expect(learningRepo.updateResult).toHaveBeenCalledWith(
      db,
      'res-1',
      expect.objectContaining({ publicationState: 'archived', publishedAt: stamped }),
    );
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { published: undefined } }),
    );
  });

  it('validates merged marks against merged maxMarks (patch can break an existing valid row)', async () => {
    vi.mocked(learningRepo.getResultById).mockResolvedValue(existing() as never);

    await expect(updateResult(adminCtx, 'res-1', { marksObtained: 150 })).rejects.toMatchObject({
      code: 'MARKS_EXCEED_MAXIMUM',
      status: 422,
      message: 'Marks obtained cannot exceed maximum marks',
    });
    expect(learningRepo.updateResult).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('throws NOT_FOUND when the update matches no row and skips the audit', async () => {
    vi.mocked(learningRepo.getResultById).mockResolvedValue(existing() as never);
    vi.mocked(learningRepo.updateResult).mockResolvedValue(null as never);

    await expect(updateResult(adminCtx, 'res-1', { marksObtained: 90 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Result not found',
    });
    expect(learningRepo.updateResult).toHaveBeenCalledTimes(1);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('publishResult', () => {
  it('delegates to updateResult with publicationState published and stamps publishedAt', async () => {
    freezeClock();
    vi.mocked(learningRepo.getResultById).mockResolvedValue({
      id: 'res-1',
      studentId: 'stu-1',
      subjectId: 's-1',
      academicTerm: '2026-S1',
      assessmentType: 'exam',
      marksObtained: '80.00',
      maxMarks: '100.00',
      grade: 'B',
      publicationState: 'draft',
      publishedAt: null,
    } as never);
    vi.mocked(learningRepo.updateResult).mockResolvedValue({
      id: 'res-1',
      publicationState: 'published',
      publishedAt: new Date(FROZEN_NOW),
    } as never);

    const out = await publishResult(adminCtx, 'res-1');

    expect(out.publicationState).toBe('published');
    expect(learningRepo.updateResult).toHaveBeenCalledWith(
      db,
      'res-1',
      expect.objectContaining({ publicationState: 'published', publishedAt: new Date(FROZEN_NOW) }),
    );
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { published: true } }),
    );
  });
});

describe('deleteResult', () => {
  it('reads, deletes, then audits result.deleted in order', async () => {
    vi.mocked(learningRepo.getResultById).mockResolvedValue({ id: 'res-1' } as never);

    await deleteResult(adminCtx, 'res-1');

    expect(learningRepo.deleteResult).toHaveBeenCalledWith(db, 'res-1');
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'result.deleted',
      resourceType: 'result',
      resourceId: 'res-1',
      requestId: 'req-1',
    });
    expectSequence(
      vi.mocked(learningRepo.getResultById),
      vi.mocked(learningRepo.deleteResult),
      vi.mocked(writeAudit),
    );
  });

  it('throws NOT_FOUND without deleting or auditing', async () => {
    vi.mocked(learningRepo.getResultById).mockResolvedValue(null as never);

    await expect(deleteResult(adminCtx, 'missing')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Result not found',
    });
    expect(learningRepo.deleteResult).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('validateFacultyResultsScope', () => {
  it('returns the faculty id unchanged (identity contract)', () => {
    expect(validateFacultyResultsScope('f-1')).toBe('f-1');
    expect(validateFacultyResultsScope(null)).toBeNull();
  });
});

describe('listResultsForFaculty', () => {
  it('resolves the faculty profile, narrows to their subjects, and returns the envelope', async () => {
    mockFacultyScope();
    vi.mocked(academicRepo.subjectIdsForFaculty).mockResolvedValue(['s-1', 's-2']);
    const rows = [{ id: 'res-1' }];
    vi.mocked(learningRepo.listResults).mockResolvedValue({ rows: rows as never, total: 5 });
    const filter = { academicTerm: '2026-S1' };

    const out = await listResultsForFaculty(facultyCtx, 'user-1', query, filter);

    expect(out).toEqual({ data: rows, total: 5, page: 2, pageSize: 10 });
    expect(scope.requireFacultyIdForUser).toHaveBeenCalledWith(db, 'user-1');
    expect(academicRepo.subjectIdsForFaculty).toHaveBeenCalledWith(db, 'f-1');
    expect(learningRepo.listResults).toHaveBeenCalledWith(db, query, {
      subjectIds: ['s-1', 's-2'],
      academicTerm: '2026-S1',
    });
    expectSequence(
      vi.mocked(scope.requireFacultyIdForUser),
      vi.mocked(academicRepo.subjectIdsForFaculty),
      vi.mocked(learningRepo.listResults),
    );
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('stops after a scope failure without querying results', async () => {
    const err = new Error('Faculty profile for this account');
    vi.mocked(scope.requireFacultyIdForUser).mockRejectedValue(err);

    await expect(
      listResultsForFaculty(facultyCtx, 'user-1', query, {}),
    ).rejects.toBe(err);
    expect(academicRepo.subjectIdsForFaculty).not.toHaveBeenCalled();
    expect(learningRepo.listResults).not.toHaveBeenCalled();
  });
});

// Notes ------------------------------------------------------------------------

describe('createNote', () => {
  const input: NoteInput = {
    title: 'Lecture 1',
    content: 'Notes body',
    subjectId: 's-1',
    courseId: 'c-1',
    semester: 3,
  };

  it('admin bypasses subject scope entirely and defaults to draft', async () => {
    const created = { id: 'n-1' };
    vi.mocked(learningRepo.insertNote).mockResolvedValue(created as never);

    const out = await createNote(adminCtx, 'user-1', input);

    expect(out).toEqual(created);
    expect(scope.requireFacultyIdForUser).not.toHaveBeenCalled();
    expect(scope.assertFacultyAssigned).not.toHaveBeenCalled();
    expect(learningRepo.insertNote).toHaveBeenCalledWith(db, {
      ...input,
      authorId: 'user-1',
      publicationState: 'draft',
    });
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'note.created',
      resourceType: 'note',
      resourceId: 'n-1',
      requestId: 'req-1',
    });
    expectSequence(vi.mocked(learningRepo.insertNote), vi.mocked(writeAudit));
  });

  it('non-admin resolves the faculty profile and asserts subject assignment in order', async () => {
    mockFacultyScope();
    vi.mocked(learningRepo.insertNote).mockResolvedValue({ id: 'n-1' } as never);

    await createNote(facultyCtx, 'user-1', { ...input, publicationState: 'published' });

    expect(scope.requireFacultyIdForUser).toHaveBeenCalledWith(db, 'user-1');
    expect(scope.assertFacultyAssigned).toHaveBeenCalledWith(db, 'f-1', 's-1');
    expectSequence(
      vi.mocked(scope.requireFacultyIdForUser),
      vi.mocked(scope.assertFacultyAssigned),
      vi.mocked(learningRepo.insertNote),
      vi.mocked(writeAudit),
    );
    expect(learningRepo.insertNote).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ publicationState: 'published', authorId: 'user-1' }),
    );
  });

  it('scope failure (e.g. student account) stops before the insert and audit', async () => {
    const err = new Error('Faculty profile for this account');
    vi.mocked(scope.requireFacultyIdForUser).mockRejectedValue(err);

    await expect(createNote(studentCtx, 'user-1', input)).rejects.toBe(err);
    expect(learningRepo.insertNote).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('updateNote', () => {
  const existing = { id: 'n-1', subjectId: 's-1', title: 'Old' };

  it('throws NOT_FOUND for a missing note before any authorization', async () => {
    vi.mocked(learningRepo.getNoteById).mockResolvedValue(null as never);

    await expect(updateNote(adminCtx, 'user-1', 'missing', { title: 'X' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Note not found',
    });
    expect(scope.requireFacultyIdForUser).not.toHaveBeenCalled();
    expect(learningRepo.updateNote).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('authorizes the source subject once for a patch without a subject move', async () => {
    mockFacultyScope();
    vi.mocked(learningRepo.getNoteById).mockResolvedValue(existing as never);
    vi.mocked(learningRepo.updateNote).mockResolvedValue({ ...existing, title: 'New' } as never);
    const patch = { title: 'New' };

    const out = await updateNote(facultyCtx, 'user-1', 'n-1', patch);

    expect(out).toEqual({ ...existing, title: 'New' });
    expect(scope.requireFacultyIdForUser).toHaveBeenCalledTimes(1);
    expect(scope.assertFacultyAssigned).toHaveBeenCalledTimes(1);
    expect(scope.assertFacultyAssigned).toHaveBeenCalledWith(db, 'f-1', 's-1');
    expect(learningRepo.updateNote).toHaveBeenCalledWith(db, 'n-1', patch);
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'note.updated',
      resourceType: 'note',
      resourceId: 'n-1',
      requestId: 'req-1',
    });
    expectSequence(
      vi.mocked(learningRepo.getNoteById),
      vi.mocked(scope.requireFacultyIdForUser),
      vi.mocked(scope.assertFacultyAssigned),
      vi.mocked(learningRepo.updateNote),
      vi.mocked(writeAudit),
    );
  });

  it('a subject move authorizes both the source and the destination subject', async () => {
    mockFacultyScope();
    vi.mocked(learningRepo.getNoteById).mockResolvedValue(existing as never);
    vi.mocked(learningRepo.updateNote).mockResolvedValue({ ...existing, subjectId: 's-2' } as never);
    const patch = { subjectId: 's-2' };

    await updateNote(facultyCtx, 'user-1', 'n-1', patch);

    expect(scope.requireFacultyIdForUser).toHaveBeenCalledTimes(2);
    expect(scope.assertFacultyAssigned).toHaveBeenCalledTimes(2);
    expect(scope.assertFacultyAssigned).toHaveBeenNthCalledWith(1, db, 'f-1', 's-1');
    expect(scope.assertFacultyAssigned).toHaveBeenNthCalledWith(2, db, 'f-1', 's-2');
    expect(learningRepo.updateNote).toHaveBeenCalledWith(db, 'n-1', patch);
  });

  it('a failing destination authorization stops before the update and audit', async () => {
    mockFacultyScope();
    vi.mocked(learningRepo.getNoteById).mockResolvedValue(existing as never);
    const err = new Error('Not assigned to this subject');
    vi.mocked(scope.assertFacultyAssigned)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(err);

    await expect(
      updateNote(facultyCtx, 'user-1', 'n-1', { subjectId: 's-2' }),
    ).rejects.toBe(err);
    expect(learningRepo.updateNote).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('throws NOT_FOUND when the update matches no row and skips the audit', async () => {
    vi.mocked(learningRepo.getNoteById).mockResolvedValue(existing as never);
    vi.mocked(learningRepo.updateNote).mockResolvedValue(null as never);

    await expect(updateNote(adminCtx, 'user-1', 'n-1', { title: 'New' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Note not found',
    });
    expect(learningRepo.updateNote).toHaveBeenCalledTimes(1);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('propagates repository failures without auditing', async () => {
    vi.mocked(learningRepo.getNoteById).mockResolvedValue(existing as never);
    const err = new Error('db down');
    vi.mocked(learningRepo.updateNote).mockRejectedValue(err);

    await expect(updateNote(adminCtx, 'user-1', 'n-1', { title: 'New' })).rejects.toBe(err);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('deleteNote', () => {
  const existing = { id: 'n-1', subjectId: 's-1' };

  it('throws NOT_FOUND for a missing note without deleting or auditing', async () => {
    vi.mocked(learningRepo.getNoteById).mockResolvedValue(null as never);

    await expect(deleteNote(adminCtx, 'user-1', 'missing')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Note not found',
    });
    expect(learningRepo.deleteNote).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('scope failure stops before the delete and audit', async () => {
    vi.mocked(learningRepo.getNoteById).mockResolvedValue(existing as never);
    const err = new Error('Not assigned to this subject');
    vi.mocked(scope.requireFacultyIdForUser).mockResolvedValue('f-1');
    vi.mocked(scope.assertFacultyAssigned).mockRejectedValue(err);

    await expect(deleteNote(facultyCtx, 'user-1', 'n-1')).rejects.toBe(err);
    expect(learningRepo.deleteNote).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('reads, authorizes, deletes, then audits note.deleted in order', async () => {
    vi.mocked(learningRepo.getNoteById).mockResolvedValue(existing as never);

    await deleteNote(adminCtx, 'user-1', 'n-1');

    expect(learningRepo.deleteNote).toHaveBeenCalledWith(db, 'n-1');
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'note.deleted',
      resourceType: 'note',
      resourceId: 'n-1',
      requestId: 'req-1',
    });
    expectSequence(
      vi.mocked(learningRepo.getNoteById),
      vi.mocked(learningRepo.deleteNote),
      vi.mocked(writeAudit),
    );
    expect(scope.requireFacultyIdForUser).not.toHaveBeenCalled();
  });
});

// Assignments ------------------------------------------------------------------

describe('createAssignment', () => {
  const input: AssignmentInput = {
    title: 'HW1',
    description: 'Exercises',
    subjectId: 's-1',
    courseId: 'c-1',
    semester: 3,
    issueDate: '2026-06-01',
    dueDate: '2026-06-15',
    maxMarks: 80,
  };

  it('rejects maxMarks <= 0 before authorization', async () => {
    await expect(
      createAssignment(adminCtx, 'user-1', { ...input, maxMarks: 0 }),
    ).rejects.toMatchObject({
      code: 'INVALID_MAX_MARKS',
      status: 422,
      message: 'Maximum marks must be greater than 0',
    });
    expect(scope.requireFacultyIdForUser).not.toHaveBeenCalled();
    expect(learningRepo.insertAssignment).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects a due date before the issue date before authorization', async () => {
    await expect(
      createAssignment(adminCtx, 'user-1', { ...input, issueDate: '2026-06-15', dueDate: '2026-06-01' }),
    ).rejects.toMatchObject({
      code: 'DUE_BEFORE_ISSUE',
      status: 422,
      message: 'Due date cannot precede the issue date',
    });
    expect(scope.requireFacultyIdForUser).not.toHaveBeenCalled();
    expect(learningRepo.insertAssignment).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('accepts dueDate === issueDate (string-compare boundary)', async () => {
    vi.mocked(learningRepo.insertAssignment).mockResolvedValue({ id: 'asg-1' } as never);

    await createAssignment(adminCtx, 'user-1', { ...input, dueDate: '2026-06-01' });

    expect(learningRepo.insertAssignment).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ issueDate: '2026-06-01', dueDate: '2026-06-01' }),
    );
  });

  it('validates, authorizes (admin bypass), inserts with string maxMarks/draft default, and audits', async () => {
    const created = { id: 'asg-1' };
    vi.mocked(learningRepo.insertAssignment).mockResolvedValue(created as never);

    const out = await createAssignment(adminCtx, 'user-1', input);

    expect(out).toEqual(created);
    expect(scope.requireFacultyIdForUser).not.toHaveBeenCalled();
    expect(learningRepo.insertAssignment).toHaveBeenCalledWith(db, {
      ...input,
      maxMarks: '80',
      authorId: 'user-1',
      publicationState: 'draft',
    });
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'assignment.created',
      resourceType: 'assignment',
      resourceId: 'asg-1',
      requestId: 'req-1',
      metadata: { subjectId: 's-1', courseId: 'c-1', semester: 3 },
    });
    expectSequence(vi.mocked(learningRepo.insertAssignment), vi.mocked(writeAudit));
  });
});

describe('updateAssignment', () => {
  const existing = (over: Partial<Record<string, unknown>> = {}) => ({
    id: 'asg-1',
    subjectId: 's-1',
    courseId: 'c-1',
    semester: 3,
    title: 'HW1',
    description: 'Exercises',
    issueDate: '2026-06-01',
    dueDate: '2026-06-15',
    maxMarks: '80',
    publicationState: 'published',
    ...over,
  });

  it('throws NOT_FOUND for a missing assignment before authorization', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(null as never);

    await expect(
      updateAssignment(adminCtx, 'user-1', 'missing', { title: 'X' }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Assignment not found',
    });
    expect(scope.requireFacultyIdForUser).not.toHaveBeenCalled();
    expect(learningRepo.updateAssignment).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('authorizes the source once, validates merged dates, updates, and audits', async () => {
    mockFacultyScope();
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(existing() as never);
    vi.mocked(learningRepo.updateAssignment).mockResolvedValue(
      existing({ title: 'HW1 renamed' }) as never,
    );
    const patch = { title: 'HW1 renamed' };

    const out = await updateAssignment(facultyCtx, 'user-1', 'asg-1', patch);

    expect(out).toEqual(existing({ title: 'HW1 renamed' }));
    expect(scope.requireFacultyIdForUser).toHaveBeenCalledTimes(1);
    expect(scope.assertFacultyAssigned).toHaveBeenCalledWith(db, 'f-1', 's-1');
    expect(learningRepo.updateAssignment).toHaveBeenCalledWith(db, 'asg-1', {
      ...patch,
      maxMarks: undefined,
    });
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'assignment.updated',
      resourceType: 'assignment',
      resourceId: 'asg-1',
      requestId: 'req-1',
    });
    expectSequence(
      vi.mocked(learningRepo.getAssignmentById),
      vi.mocked(scope.requireFacultyIdForUser),
      vi.mocked(scope.assertFacultyAssigned),
      vi.mocked(learningRepo.updateAssignment),
      vi.mocked(writeAudit),
    );
  });

  it('a subject move authorizes source and destination, and stringifies a patched maxMarks', async () => {
    mockFacultyScope();
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(existing() as never);
    vi.mocked(learningRepo.updateAssignment).mockResolvedValue(
      existing({ subjectId: 's-2', maxMarks: '50' }) as never,
    );
    const patch = { subjectId: 's-2', maxMarks: 50 };

    await updateAssignment(facultyCtx, 'user-1', 'asg-1', patch);

    expect(scope.requireFacultyIdForUser).toHaveBeenCalledTimes(2);
    expect(scope.assertFacultyAssigned).toHaveBeenNthCalledWith(1, db, 'f-1', 's-1');
    expect(scope.assertFacultyAssigned).toHaveBeenNthCalledWith(2, db, 'f-1', 's-2');
    expect(learningRepo.updateAssignment).toHaveBeenCalledWith(db, 'asg-1', {
      ...patch,
      maxMarks: '50',
    });
  });

  it('a failing destination authorization stops before the update and audit', async () => {
    mockFacultyScope();
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(existing() as never);
    const err = new Error('Not assigned to this subject');
    vi.mocked(scope.assertFacultyAssigned)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(err);

    await expect(
      updateAssignment(facultyCtx, 'user-1', 'asg-1', { subjectId: 's-2' }),
    ).rejects.toBe(err);
    expect(learningRepo.updateAssignment).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('validates merged dates: a patched due date before the existing issue date is rejected', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(existing() as never);

    await expect(
      updateAssignment(adminCtx, 'user-1', 'asg-1', { dueDate: '2026-05-01' }),
    ).rejects.toMatchObject({
      code: 'DUE_BEFORE_ISSUE',
      status: 422,
      message: 'Due date cannot precede the issue date',
    });
    expect(learningRepo.updateAssignment).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('validates a patched maxMarks of zero against merged state', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(existing() as never);

    await expect(
      updateAssignment(adminCtx, 'user-1', 'asg-1', { maxMarks: 0 }),
    ).rejects.toMatchObject({
      code: 'INVALID_MAX_MARKS',
      status: 422,
      message: 'Maximum marks must be greater than 0',
    });
    expect(learningRepo.updateAssignment).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('throws NOT_FOUND when the update matches no row and skips the audit', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(existing() as never);
    vi.mocked(learningRepo.updateAssignment).mockResolvedValue(null as never);

    await expect(
      updateAssignment(adminCtx, 'user-1', 'asg-1', { title: 'X' }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Assignment not found',
    });
    expect(learningRepo.updateAssignment).toHaveBeenCalledTimes(1);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('deleteAssignment', () => {
  const existing = { id: 'asg-1', subjectId: 's-1' };

  it('throws NOT_FOUND for a missing assignment without deleting or auditing', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(null as never);

    await expect(deleteAssignment(adminCtx, 'user-1', 'missing')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Assignment not found',
    });
    expect(learningRepo.deleteAssignment).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('scope failure stops before the delete and audit', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(existing as never);
    const err = new Error('Not assigned to this subject');
    vi.mocked(scope.requireFacultyIdForUser).mockRejectedValue(err);

    await expect(deleteAssignment(studentCtx, 'user-1', 'asg-1')).rejects.toBe(err);
    expect(learningRepo.deleteAssignment).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('reads, authorizes, deletes, then audits assignment.deleted in order', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(existing as never);

    await deleteAssignment(adminCtx, 'user-1', 'asg-1');

    expect(learningRepo.deleteAssignment).toHaveBeenCalledWith(db, 'asg-1');
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'assignment.deleted',
      resourceType: 'assignment',
      resourceId: 'asg-1',
      requestId: 'req-1',
    });
    expectSequence(
      vi.mocked(learningRepo.getAssignmentById),
      vi.mocked(learningRepo.deleteAssignment),
      vi.mocked(writeAudit),
    );
    expect(scope.requireFacultyIdForUser).not.toHaveBeenCalled();
  });
});

// Submissions ------------------------------------------------------------------

describe('upsertOwnSubmission', () => {
  const assignment = (over: Partial<Record<string, unknown>> = {}) => ({
    id: 'asg-1',
    subjectId: 's-1',
    courseId: 'c-1',
    semester: 3,
    dueDate: '2026-06-15',
    maxMarks: '80',
    publicationState: 'published',
    ...over,
  });

  beforeEach(() => {
    freezeClock();
    vi.mocked(peopleRepo.getStudentById).mockResolvedValue({
      student: { programId: 'c-1', currentSemester: 3 },
      programName: 'Course',
    } as never);
  });

  it('throws NOT_FOUND for a missing assignment before resolving the student', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(null as never);

    await expect(
      upsertOwnSubmission(studentCtx, 'user-1', 'missing', { content: 'hello' }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Assignment not found',
    });
    expect(scope.requireStudentIdForUser).not.toHaveBeenCalled();
    expect(peopleRepo.getStudentById).not.toHaveBeenCalled();
    expect(learningRepo.upsertSubmission).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects submissions to unpublished assignments before resolving the student', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(
      assignment({ publicationState: 'draft' }) as never,
    );

    await expect(
      upsertOwnSubmission(studentCtx, 'user-1', 'asg-1', { content: 'hello' }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
      message: 'Assignment is not published',
    });
    expect(scope.requireStudentIdForUser).not.toHaveBeenCalled();
    expect(peopleRepo.getStudentById).not.toHaveBeenCalled();
    expect(learningRepo.upsertSubmission).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it.each([
    { case: 'no student profile row', row: null },
    {
      case: 'no program',
      row: { student: { programId: null, currentSemester: 3 }, programName: null },
    },
    {
      case: 'no current semester',
      row: { student: { programId: 'c-1', currentSemester: null }, programName: 'Course' },
    },
    {
      case: 'a non-positive semester',
      row: { student: { programId: 'c-1', currentSemester: 0 }, programName: 'Course' },
    },
  ])('fails closed with $case before reading or writing a submission', async ({ row }) => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(assignment() as never);
    vi.mocked(scope.requireStudentIdForUser).mockResolvedValue('stu-1');
    vi.mocked(peopleRepo.getStudentById).mockResolvedValue(row as never);

    await expect(
      upsertOwnSubmission(studentCtx, 'user-1', 'asg-1', { content: 'hello' }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
      message: 'Student cohort is not configured',
    });
    expect(peopleRepo.getStudentById).toHaveBeenCalledWith(db, 'stu-1');
    expect(learningRepo.getSubmissionForStudent).not.toHaveBeenCalled();
    expect(learningRepo.upsertSubmission).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it.each([
    {
      case: 'a different program',
      row: { student: { programId: 'c-2', currentSemester: 3 }, programName: 'Other' },
    },
    {
      case: 'a different semester',
      row: { student: { programId: 'c-1', currentSemester: 4 }, programName: 'Course' },
    },
  ])('rejects $case as not found before reading or writing a submission', async ({ row }) => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(assignment() as never);
    vi.mocked(scope.requireStudentIdForUser).mockResolvedValue('stu-1');
    vi.mocked(peopleRepo.getStudentById).mockResolvedValue(row as never);

    await expect(
      upsertOwnSubmission(studentCtx, 'user-1', 'asg-1', { content: 'hello' }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Assignment not found',
    });
    expect(learningRepo.getSubmissionForStudent).not.toHaveBeenCalled();
    expect(learningRepo.upsertSubmission).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it.each(['graded', 'returned'] as const)(
    'conflicts when the existing submission is already %s',
    async (status) => {
      vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(assignment() as never);
      vi.mocked(scope.requireStudentIdForUser).mockResolvedValue('stu-1');
      vi.mocked(learningRepo.getSubmissionForStudent).mockResolvedValue({
        id: 'sub-1',
        status,
      } as never);

      await expect(
        upsertOwnSubmission(studentCtx, 'user-1', 'asg-1', { content: 'hello' }),
      ).rejects.toMatchObject({
        code: 'CONFLICT',
        status: 409,
        message: 'Submission already graded and cannot be changed',
        details: { status },
      });
      expect(learningRepo.upsertSubmission).not.toHaveBeenCalled();
      expect(writeAudit).not.toHaveBeenCalled();
    },
  );

  it('the locked check wins over an empty body (precedence)', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(assignment() as never);
    vi.mocked(scope.requireStudentIdForUser).mockResolvedValue('stu-1');
    vi.mocked(learningRepo.getSubmissionForStudent).mockResolvedValue({
      id: 'sub-1',
      status: 'graded',
    } as never);

    await expect(
      upsertOwnSubmission(studentCtx, 'user-1', 'asg-1', { content: '' }),
    ).rejects.toMatchObject({ code: 'CONFLICT', status: 409 });
    expect(learningRepo.upsertSubmission).not.toHaveBeenCalled();
  });

  it('rejects empty content after the lock check', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(assignment() as never);
    vi.mocked(scope.requireStudentIdForUser).mockResolvedValue('stu-1');
    vi.mocked(learningRepo.getSubmissionForStudent).mockResolvedValue(null as never);

    await expect(
      upsertOwnSubmission(studentCtx, 'user-1', 'asg-1', { content: '' }),
    ).rejects.toMatchObject({
      code: 'SUBMISSION_EMPTY',
      status: 422,
      message: 'Submission content is required',
    });
    expect(learningRepo.upsertSubmission).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects whitespace-only content', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(assignment() as never);
    vi.mocked(scope.requireStudentIdForUser).mockResolvedValue('stu-1');
    vi.mocked(learningRepo.getSubmissionForStudent).mockResolvedValue(null as never);

    await expect(
      upsertOwnSubmission(studentCtx, 'user-1', 'asg-1', { content: '   ' }),
    ).rejects.toMatchObject({ code: 'SUBMISSION_EMPTY', status: 422 });
    expect(learningRepo.upsertSubmission).not.toHaveBeenCalled();
  });

  it.each([
    {
      case: 'exactly at end of due date (inclusive → submitted)',
      now: '2026-06-15T23:59:59.999Z',
      status: 'submitted',
    },
    {
      case: 'one ms after end of due date (→ late)',
      now: '2026-06-16T00:00:00.000Z',
      status: 'late',
    },
  ] as const)('cutoff boundary: $case → $status', async ({ now, status }) => {
    vi.setSystemTime(new Date(now));
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(assignment() as never);
    vi.mocked(scope.requireStudentIdForUser).mockResolvedValue('stu-1');
    vi.mocked(learningRepo.getSubmissionForStudent).mockResolvedValue(null as never);
    vi.mocked(learningRepo.upsertSubmission).mockResolvedValue({ id: 'sub-1', status } as never);

    await upsertOwnSubmission(studentCtx, 'user-1', 'asg-1', { content: 'answers' });

    expect(learningRepo.upsertSubmission).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ status, submittedAt: new Date(now) }),
    );
  });

  it('upserts the own submission after verifying the student cohort, intentionally without audit', async () => {
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(assignment() as never);
    vi.mocked(scope.requireStudentIdForUser).mockResolvedValue('stu-1');
    vi.mocked(learningRepo.getSubmissionForStudent).mockResolvedValue(null as never);
    vi.mocked(learningRepo.upsertSubmission).mockResolvedValue({
      id: 'sub-1',
      status: 'submitted',
    } as never);

    const out = await upsertOwnSubmission(studentCtx, 'user-1', 'asg-1', { content: 'answers' });

    expect(out).toEqual({ id: 'sub-1', status: 'submitted' });
    expect(scope.requireStudentIdForUser).toHaveBeenCalledWith(db, 'user-1');
    expect(peopleRepo.getStudentById).toHaveBeenCalledWith(db, 'stu-1');
    expect(learningRepo.getSubmissionForStudent).toHaveBeenCalledWith(db, 'asg-1', 'stu-1');
    expect(learningRepo.upsertSubmission).toHaveBeenCalledWith(db, {
      assignmentId: 'asg-1',
      studentId: 'stu-1',
      content: 'answers',
      submittedAt: new Date(FROZEN_NOW),
      status: 'submitted',
    });
    expectSequence(
      vi.mocked(learningRepo.getAssignmentById),
      vi.mocked(scope.requireStudentIdForUser),
      vi.mocked(peopleRepo.getStudentById),
      vi.mocked(learningRepo.getSubmissionForStudent),
      vi.mocked(learningRepo.upsertSubmission),
    );
    // Intentional: own-submission writes carry no audit entry.
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('gradeSubmission', () => {
  const submission = (over: Partial<Record<string, unknown>> = {}) => ({
    id: 'sub-1',
    assignmentId: 'asg-1',
    studentId: 'stu-1',
    status: 'submitted',
    marks: null,
    feedback: null,
    ...over,
  });
  const assignment = { id: 'asg-1', subjectId: 's-1', maxMarks: '80', publicationState: 'published' };

  beforeEach(() => {
    freezeClock();
  });

  it('throws NOT_FOUND for a missing submission before loading the assignment', async () => {
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValue(null as never);

    await expect(
      gradeSubmission(adminCtx, 'user-1', 'missing', { marks: 50, return: false }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Submission not found',
    });
    expect(learningRepo.getAssignmentById).not.toHaveBeenCalled();
    expect(learningRepo.updateSubmission).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('throws NOT_FOUND when the submission points at a missing assignment', async () => {
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValue(submission() as never);
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(null as never);

    await expect(
      gradeSubmission(adminCtx, 'user-1', 'sub-1', { marks: 50, return: false }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Assignment not found',
    });
    expect(learningRepo.updateSubmission).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('scope failure stops before marks validation and the update', async () => {
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValue(submission() as never);
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(assignment as never);
    const err = new Error('Not assigned to this subject');
    vi.mocked(scope.requireFacultyIdForUser).mockResolvedValue('f-1');
    vi.mocked(scope.assertFacultyAssigned).mockRejectedValue(err);

    await expect(
      gradeSubmission(facultyCtx, 'user-1', 'sub-1', { marks: -1, return: false }),
    ).rejects.toBe(err);
    expect(learningRepo.updateSubmission).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('admin grades at exactly the maximum with feedback, status graded, and audits', async () => {
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValue(submission() as never);
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(assignment as never);
    vi.mocked(learningRepo.updateSubmission).mockResolvedValue(
      submission({ status: 'graded', marks: '80' }) as never,
    );

    const out = await gradeSubmission(adminCtx, 'user-1', 'sub-1', {
      marks: 80,
      feedback: 'Solid work',
      return: false,
    });

    expect(out).toEqual(submission({ status: 'graded', marks: '80' }));
    expect(scope.requireFacultyIdForUser).not.toHaveBeenCalled();
    expect(learningRepo.updateSubmission).toHaveBeenCalledWith(db, 'sub-1', {
      marks: '80',
      feedback: 'Solid work',
      gradedAt: new Date(FROZEN_NOW),
      status: 'graded',
    });
    expect(writeAudit).toHaveBeenCalledWith(db, {
      actorUserId: 'user-1',
      action: 'submission.graded',
      resourceType: 'submission',
      resourceId: 'sub-1',
      requestId: 'req-1',
      metadata: { marks: 80, returned: false },
    });
    expectSequence(
      vi.mocked(learningRepo.getSubmissionById),
      vi.mocked(learningRepo.getAssignmentById),
      vi.mocked(learningRepo.updateSubmission),
      vi.mocked(writeAudit),
    );
  });

  it('faculty grading with return: true marks the submission returned and omits feedback when absent', async () => {
    mockFacultyScope();
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValue(submission() as never);
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(assignment as never);
    vi.mocked(learningRepo.updateSubmission).mockResolvedValue(
      submission({ status: 'returned', marks: '70' }) as never,
    );

    await gradeSubmission(facultyCtx, 'user-1', 'sub-1', { marks: 70, return: true });

    expect(scope.assertFacultyAssigned).toHaveBeenCalledWith(db, 'f-1', 's-1');
    expect(learningRepo.updateSubmission).toHaveBeenCalledWith(db, 'sub-1', {
      marks: '70',
      feedback: undefined,
      gradedAt: new Date(FROZEN_NOW),
      status: 'returned',
    });
    expect(writeAudit).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ metadata: { marks: 70, returned: true } }),
    );
  });

  it('rejects negative marks after authorization', async () => {
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValue(submission() as never);
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(assignment as never);

    await expect(
      gradeSubmission(adminCtx, 'user-1', 'sub-1', { marks: -1, return: false }),
    ).rejects.toMatchObject({
      code: 'INVALID_MARKS',
      status: 422,
      message: 'Marks cannot be negative',
    });
    expect(learningRepo.updateSubmission).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('rejects marks above the assignment maximum with the max in the message', async () => {
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValue(submission() as never);
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(assignment as never);

    await expect(
      gradeSubmission(adminCtx, 'user-1', 'sub-1', { marks: 90, return: false }),
    ).rejects.toMatchObject({
      code: 'MARKS_EXCEED_MAXIMUM',
      status: 422,
      message: 'Marks cannot exceed the assignment maximum of 80',
    });
    expect(learningRepo.updateSubmission).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('refuses to grade a not_submitted record', async () => {
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValue(
      submission({ status: 'not_submitted' }) as never,
    );
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(assignment as never);

    await expect(
      gradeSubmission(adminCtx, 'user-1', 'sub-1', { marks: 50, return: false }),
    ).rejects.toMatchObject({
      code: 'SUBMISSION_NOT_SUBMITTED',
      status: 422,
      message: 'Cannot grade a submission that has no content yet',
    });
    expect(learningRepo.updateSubmission).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('throws NOT_FOUND when the update matches no row and skips the audit', async () => {
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValue(submission() as never);
    vi.mocked(learningRepo.getAssignmentById).mockResolvedValue(assignment as never);
    vi.mocked(learningRepo.updateSubmission).mockResolvedValue(null as never);

    await expect(
      gradeSubmission(adminCtx, 'user-1', 'sub-1', { marks: 50, return: false }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Submission not found',
    });
    expect(learningRepo.updateSubmission).toHaveBeenCalledTimes(1);
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('getOwnSubmission', () => {
  it('throws NOT_FOUND for a missing submission before resolving the student', async () => {
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValue(null as never);

    await expect(getOwnSubmission(studentCtx, 'user-1', 'missing')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: 'Submission not found',
    });
    expect(scope.requireStudentIdForUser).not.toHaveBeenCalled();
  });

  it("forbids reading another student's submission", async () => {
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValue({
      id: 'sub-1',
      studentId: 'stu-2',
    } as never);
    vi.mocked(scope.requireStudentIdForUser).mockResolvedValue('stu-1');

    await expect(getOwnSubmission(studentCtx, 'user-1', 'sub-1')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
      message: 'Not your submission',
    });
    expect(scope.requireStudentIdForUser).toHaveBeenCalledWith(db, 'user-1');
  });

  it('returns the submission when the student matches', async () => {
    const row = { id: 'sub-1', studentId: 'stu-1', status: 'submitted' };
    vi.mocked(learningRepo.getSubmissionById).mockResolvedValue(row as never);
    vi.mocked(scope.requireStudentIdForUser).mockResolvedValue('stu-1');

    const out = await getOwnSubmission(studentCtx, 'user-1', 'sub-1');

    expect(out).toEqual(row);
    expectSequence(
      vi.mocked(learningRepo.getSubmissionById),
      vi.mocked(scope.requireStudentIdForUser),
    );
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe('marksForSubmission', () => {
  it('converts string marks to a number', () => {
    expect(marksForSubmission({ marks: '85.5' } as never)).toEqual({ marks: 85.5 });
  });

  it('maps null and undefined marks to null', () => {
    expect(marksForSubmission({ marks: null } as never)).toEqual({ marks: null });
    expect(marksForSubmission({} as never)).toEqual({ marks: null });
  });
});
