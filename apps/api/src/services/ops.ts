// Service layer: circulars, fees (ledger), audit reading, dashboard.

import type { Circular, FeeRecord } from '@campusos/db';
import * as opsRepo from '../repositories/ops';
import * as learningRepo from '../repositories/learning';
import * as scheduleRepo from '../repositories/schedule';
import * as peopleRepo from '../repositories/people';
import * as academicRepo from '../repositories/academic';
import * as scopeLib from '../lib/scope';
import { subjectsForFaculty, subjectIdsForFaculty } from '../repositories/academic';
import { writeAudit } from '../lib/audit';
import { type ListQuery } from '../lib/pagination';
import { business, notFound } from '../lib/errors';
import type { AuthCtx } from './people';

// Circulars (spec 5.9) --------------------------------------------------------

export interface CircularInput {
  title: string;
  body: string;
  state?: 'draft' | 'published' | 'archived';
  publishedAt?: string;
  expiresAt?: string;
}

export async function createCircular(ctx: AuthCtx, input: CircularInput): Promise<Circular> {
  const created = await opsRepo.insertCircular(ctx.db, {
    title: input.title,
    body: input.body,
    authorId: ctx.actorUserId!,
    state: input.state ?? 'draft',
    publishedAt: input.state === 'published' && !input.publishedAt ? new Date() : input.publishedAt ? new Date(input.publishedAt) : undefined,
    expiresAt: input.expiresAt ? new Date(input.expiresAt) : undefined,
  });
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'circular.created',
    resourceType: 'circular',
    resourceId: created.id,
    requestId: ctx.requestId,
  });
  return created;
}

export async function updateCircular(ctx: AuthCtx, id: string, patch: Partial<CircularInput>): Promise<Circular> {
  const existing = await opsRepo.getCircularById(ctx.db, id);
  if (!existing) throw notFound('Circular');
  const updated = await opsRepo.updateCircular(ctx.db, id, {
    title: patch.title ?? undefined,
    body: patch.body ?? undefined,
    state: patch.state,
    publishedAt:
      patch.state === 'published' && !existing.publishedAt && !patch.publishedAt
        ? new Date()
        : patch.publishedAt ? new Date(patch.publishedAt) : undefined,
    expiresAt: patch.expiresAt ? new Date(patch.expiresAt) : undefined,
  });
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'circular.updated',
    resourceType: 'circular',
    resourceId: id,
    requestId: ctx.requestId,
    metadata: { state: updated?.state },
  });
  return updated!;
}

export async function deleteCircular(ctx: AuthCtx, id: string) {
  const existing = await opsRepo.getCircularById(ctx.db, id);
  if (!existing) throw notFound('Circular');
  await opsRepo.deleteCircular(ctx.db, id);
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'circular.deleted',
    resourceType: 'circular',
    resourceId: id,
    requestId: ctx.requestId,
  });
}

export async function listCirculars(ctx: AuthCtx, query: ListQuery, filter: opsRepo.CircularFilter) {
  const { rows, total } = await opsRepo.listCirculars(ctx.db, query, filter);
  return { data: rows, total, page: query.page, pageSize: query.pageSize };
}

// Fees (ledger, spec 5.13) ----------------------------------------------------

export interface FeeInput {
  studentId: string;
  feeType: string;
  academicTerm: string;
  amountDue: number;
  dueDate: string;
  paymentReference?: string;
}

export async function createFee(ctx: AuthCtx, input: FeeInput): Promise<FeeRecord> {
  if (input.amountDue < 0) throw business('INVALID_FEE_AMOUNT', 'Amount due cannot be negative');
  const created = await opsRepo.insertFee(ctx.db, {
    studentId: input.studentId,
    feeType: input.feeType,
    academicTerm: input.academicTerm,
    amountDue: input.amountDue.toFixed(2),
    amountPaid: '0',
    dueDate: input.dueDate,
    paymentReference: input.paymentReference,
    status: 'unpaid',
  });
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'fee.created',
    resourceType: 'fee_record',
    resourceId: created.id,
    requestId: ctx.requestId,
    metadata: { studentId: input.studentId, amountDue: input.amountDue },
  });
  return created;
}

export interface FeePatchInput {
  addPayment?: number;
  amountPaid?: number;
  paymentReference?: string;
  dueDate?: string;
}

/** Records/administers ledger payments. Statuses are maintained here; 'overdue' is derived from dueDate + outstanding balance. */
export async function patchFee(ctx: AuthCtx, id: string, patch: FeePatchInput): Promise<FeeRecord> {
  const existing = await opsRepo.getFeeById(ctx.db, id);
  if (!existing) throw notFound('Fee record');

  const due = Number(existing.amountDue);
  let paid = Number(existing.amountPaid);

  if (patch.addPayment !== undefined) {
    if (patch.addPayment <= 0) throw business('INVALID_FEE_AMOUNT', 'Payment amount must be positive');
    paid += patch.addPayment;
  }
  if (patch.amountPaid !== undefined) {
    paid = patch.amountPaid;
  }
  if (paid < 0) throw business('INVALID_FEE_AMOUNT', 'Amount paid cannot be negative');
  if (paid > due) {
    throw business('PAID_EXCEEDS_DUE', 'Amount paid cannot exceed the amount due');
  }

  const dueDate = patch.dueDate ?? existing.dueDate;
  const outstanding = due - paid;
  const overdue = outstanding > 0 && new Date(`${dueDate}T23:59:59.999Z`).getTime() < Date.now();
  const status: 'unpaid' | 'partially_paid' | 'paid' | 'overdue' =
    outstanding <= 0 ? 'paid' : overdue ? 'overdue' : paid > 0 ? 'partially_paid' : 'unpaid';

  const updated = await opsRepo.updateFee(ctx.db, id, {
    amountPaid: paid.toFixed(2),
    paymentReference: patch.paymentReference ?? existing.paymentReference,
    dueDate,
    status,
  });
  if (!updated) throw notFound('Fee record');
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'fee.updated',
    resourceType: 'fee_record',
    resourceId: id,
    requestId: ctx.requestId,
    metadata: { paid, status },
  });
  return updated;
}

export async function deleteFee(ctx: AuthCtx, id: string) {
  const existing = await opsRepo.getFeeById(ctx.db, id);
  if (!existing) throw notFound('Fee record');
  if (existing.status !== 'unpaid' && Number(existing.amountPaid) > 0) {
    throw business('FEE_HAS_PAYMENTS', 'Fee records with recorded payments cannot be deleted');
  }
  await opsRepo.deleteFeeRecord(ctx.db, id);
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'fee.deleted',
    resourceType: 'fee_record',
    resourceId: id,
    requestId: ctx.requestId,
  });
}

export async function listFees(ctx: AuthCtx, query: ListQuery, filter: { studentId?: string; status?: 'unpaid' | 'partially_paid' | 'paid' | 'overdue'; academicTerm?: string }) {
  const { rows, total } = await opsRepo.listFees(ctx.db, query, filter);
  return {
    data: rows,
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function getOwnFees(ctx: AuthCtx, studentId: string, query: ListQuery) {
  return listFees(ctx, query, { studentId });
}

// Audit (read-only) -----------------------------------------------------------

export async function listAudit(ctx: AuthCtx, query: ListQuery, filter: { action?: string; resourceType?: string }) {
  const { rows, total } = await opsRepo.listAuditEvents(ctx.db, query, filter);
  return { data: rows, total, page: query.page, pageSize: query.pageSize };
}

// Dashboard -------------------------------------------------------------------

export async function adminDashboard(ctx: AuthCtx) {
  const metrics = await opsRepo.dashboardMetrics(ctx.db);
  const recentCirculars = await opsRepo.listCirculars(ctx.db, { page: 1, pageSize: 5, q: undefined }, { state: 'published' });
  const recentAudit = await opsRepo.listAuditEvents(ctx.db, { page: 1, pageSize: 8, q: undefined }, {});
  return {
    metrics,
    recentCirculars: recentCirculars.rows,
    recentAudit: recentAudit.rows,
  };
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

export async function facultyDashboard(ctx: AuthCtx, facultyId: string) {
  const subjectIds = await subjectIdsForFaculty(ctx.db, facultyId);
  const subjects = await subjectsForFaculty(ctx.db, facultyId);

  const weekday = WEEKDAYS[new Date().getDay()];
  const classes = subjectIds.length
    ? await scheduleRepo.listTimetableEntries(ctx.db, { page: 1, pageSize: 10, q: undefined }, { facultyId, weekday })
    : null;
  const pendingGrading = await opsRepo.pendingGradingCount(ctx.db, subjectIds);
  const draftResults = await opsRepo.draftResultCount(ctx.db, subjectIds);
  const upcoming = await opsRepo.upcomingAssignmentsForSubjects(ctx.db, subjectIds, 5);
  const circulars = await opsRepo.listCirculars(ctx.db, { page: 1, pageSize: 5, q: undefined }, { state: 'published' });

  return {
    subjectIds,
    subjects,
    todayClasses: (classes?.rows ?? []).map((r) => ({
      id: r.entry.id,
      startTime: r.entry.startTime,
      endTime: r.entry.endTime,
      room: r.entry.room,
      weekday: r.entry.weekday,
      semester: r.entry.semester,
      courseCode: r.courseCode,
      subjectCode: r.subjectCode,
      subjectName: r.subjectName,
    })),
    pendingGrading,
    draftResults,
    upcomingAssignments: upcoming,
    recentCirculars: circulars.rows,
  };
}

export async function studentDashboard(ctx: AuthCtx, studentId: string) {
  const fees = await opsRepo.listFees(ctx.db, { page: 1, pageSize: 10, q: undefined }, { studentId });
  const results = await learningRepo.listResults(ctx.db, { page: 1, pageSize: 10, q: undefined }, { studentId, publicationState: 'published' });
  return {
    fees: fees.rows,
    totalDue: fees.rows.reduce((sum, f) => sum + Number(f.amountDue), 0),
    totalPaid: fees.rows.reduce((sum, f) => sum + Number(f.amountPaid), 0),
    recentResults: results.rows,
  };
}

export async function reportData(ctx: AuthCtx) {
  return opsRepo.reportAggregates(ctx.db);
}

// Global navbar search (spec.md §4.2: search box wired to the API) ------------

export interface SearchRow {
  type: 'student' | 'faculty' | 'program' | 'subject' | 'assignment' | 'note' | 'circular';
  label: string;
  detail: string;
  to: string;
}

export async function globalSearch(ctx: AuthCtx, q: string): Promise<SearchRow[]> {
  const role = ctx.role ?? 'student';
  const query = { page: 1, pageSize: 4, q };
  const results: SearchRow[] = [];

  if (role === 'admin' || role === 'faculty') {
    const students = await peopleRepo.listStudents(ctx.db, query, {});
    for (const row of students.rows) {
      results.push({
        type: 'student',
        label: `${row.student.firstName} ${row.student.lastName}`,
        detail: row.student.registrationNumber,
        to: '/students',
      });
    }

    const facultyRows = await peopleRepo.listFaculty(ctx.db, query, {});
    for (const row of facultyRows.rows) {
      results.push({
        type: 'faculty',
        label: `${row.firstName} ${row.lastName}`,
        detail: row.staffId,
        to: '/faculty',
      });
    }
  }

  if (role === 'admin') {
    const programs = await academicRepo.listCourses(ctx.db, query, {});
    for (const row of programs.rows) {
      results.push({ type: 'program', label: row.name, detail: row.code, to: '/programs' });
    }
    const subjects = await academicRepo.listSubjects(ctx.db, query, {});
    for (const row of subjects.rows) {
      results.push({ type: 'subject', label: row.name, detail: row.code, to: '/subjects' });
    }
    const assignments = await learningRepo.listAssignments(ctx.db, query, {});
    for (const row of assignments.rows) {
      results.push({
        type: 'assignment',
        label: row.title,
        detail: row.subjectCode,
        to: '/assignments',
      });
    }
  }

  if (role === 'faculty') {
    const facultyId = await scopeLib.requireFacultyIdForUser(ctx.db, ctx.actorUserId!);
    const subjectIds = await academicRepo.subjectIdsForFaculty(ctx.db, facultyId);
    const subjects = await academicRepo.subjectsForFaculty(ctx.db, facultyId);
    const term = q.toLowerCase();
    for (const row of subjects.filter((s) => s.subjectCode.toLowerCase().includes(term) || s.subjectName.toLowerCase().includes(term)).slice(0, 4)) {
      results.push({ type: 'subject', label: row.subjectName, detail: row.subjectCode, to: '/notes' });
    }
    if (subjectIds.length) {
      const assignments = await learningRepo.listAssignments(ctx.db, { page: 1, pageSize: 4, q }, { subjectIds });
      for (const row of assignments.rows) {
        results.push({ type: 'assignment', label: row.title, detail: row.subjectCode, to: '/assignments' });
      }
    }
  }

  if (role === 'student') {
    const studentId = await scopeLib.studentIdForUser(ctx.db, ctx.actorUserId!);
    const own = studentId ? await peopleRepo.getStudentById(ctx.db, studentId) : null;
    if (own?.student.programId && own.student.currentSemester) {
      const cohort = { courseId: own.student.programId, semester: own.student.currentSemester };
      const assignments = await learningRepo.listAssignments(ctx.db, { page: 1, pageSize: 4, q }, { ...cohort, publicationState: 'published' });
      for (const row of assignments.rows) {
        results.push({ type: 'assignment', label: row.title, detail: row.subjectCode, to: '/assignments' });
      }
      const notes = await learningRepo.listNotes(ctx.db, { page: 1, pageSize: 4, q }, { ...cohort, publicationState: 'published' });
      for (const row of notes.rows) {
        results.push({ type: 'note', label: row.title, detail: row.subjectCode, to: '/notes' });
      }
    }
  }

  // Everyone sees currently valid published circulars (admin: any state).
  const circulars = await opsRepo.listCirculars(
    ctx.db,
    { page: 1, pageSize: 4, q },
    role === 'admin' ? {} : { currentlyValidPublished: true }
  );
  for (const row of circulars.rows) {
    results.push({ type: 'circular', label: row.title, detail: row.state, to: '/circulars' });
  }

  return results.slice(0, 12);
}
