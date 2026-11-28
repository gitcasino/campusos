// Service layer: student and faculty profiles, own profile.
// Business rules + authorization + audit chronology (spec.md 5.2/5.3/§3).

import { sql, type SQL } from 'drizzle-orm';
import { student, faculty, user, type Student, type Faculty } from '@campusos/db';
import * as repo from '../repositories/people';
import * as accountsRepo from '../repositories/accounts';
import { runAtomicBatch, type AtomicStatement } from '../db/batch';
import { auditFromContext, auditInsertStatement } from '../lib/audit';
import { type ListQuery } from '../lib/pagination';
import { business, notFound } from '../lib/errors';
import type { AuthCtx } from '../lib/auth-context';

// The authentication context is shared by every domain service; it is
// re-exported here for the modules that already import it from here.
export type { AuthCtx } from '../lib/auth-context';

// Students -------------------------------------------------------------------

export interface StudentPatchInput {
  firstName?: string;
  lastName?: string;
  dateOfBirth?: string;
  email?: string;
  phone?: string;
  programId?: string;
  currentSemester?: number;
  admissionYear?: number;
  enrollmentStatus?: 'active' | 'suspended' | 'graduated' | 'withdrawn' | 'archived';
}

export async function updateStudent(ctx: AuthCtx, id: string, patch: StudentPatchInput): Promise<Student> {
  const existing = await repo.getStudentById(ctx.db, id);
  if (!existing) throw notFound('Student');
  const archived = patch.enrollmentStatus === 'archived' && existing.student.enrollmentStatus !== 'archived';
  const audit = auditFromContext(ctx, {
    action: archived ? 'student.archived' : 'student.updated',
    resourceType: 'student',
    resourceId: id,
    metadata: { fields: Object.keys(patch) },
  });
  const updated = await repo.updateStudent(ctx.db, id, {
    firstName: patch.firstName ?? undefined,
    lastName: patch.lastName ?? undefined,
    email: patch.email ?? undefined,
    phone: patch.phone ?? undefined,
    dateOfBirth: patch.dateOfBirth ? new Date(patch.dateOfBirth) : undefined,
    programId: patch.programId,
    currentSemester: patch.currentSemester,
    admissionYear: patch.admissionYear,
    enrollmentStatus: patch.enrollmentStatus,
  }, audit);
  if (!updated) throw notFound('Student');
  return updated;
}

// Students cannot be physically deleted once academic records reference
// them; archival (enrollment_status = 'archived') is the supported flow.
export async function archiveStudent(ctx: AuthCtx, id: string): Promise<void> {
  const audit = auditFromContext(ctx, {
    action: 'student.archived',
    resourceType: 'student',
    resourceId: id,
  });
  const updated = await repo.updateStudent(ctx.db, id, { enrollmentStatus: 'archived' }, audit);
  if (!updated) throw notFound('Student');
}

export async function searchStudents(ctx: AuthCtx, query: ListQuery, filter: repo.StudentFilter) {
  const { rows, total } = await repo.listStudents(ctx.db, query, filter);
  return {
    data: rows.map((r) => ({ ...r.student, programName: r.programName })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function getStudent(ctx: AuthCtx, id: string) {
  const row = await repo.getStudentById(ctx.db, id);
  if (!row) throw notFound('Student');
  return { ...row.student, programName: row.programName };
}

export async function getOwnStudent(ctx: AuthCtx, userId: string) {
  const row = await repo.getStudentByUserId(ctx.db, userId);
  if (!row) throw notFound('Student profile for this account');
  return { ...row.student, programName: row.programName };
}

// Faculty --------------------------------------------------------------------

export interface FacultyPatchInput {
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  department?: string;
  employmentStatus?: 'active' | 'on_leave' | 'terminated' | 'retired';
}

export async function updateFaculty(ctx: AuthCtx, id: string, patch: FacultyPatchInput): Promise<Faculty> {
  const audit = auditFromContext(ctx, {
    action: 'faculty.updated',
    resourceType: 'faculty',
    resourceId: id,
  });
  const updated = await repo.updateFaculty(ctx.db, id, patch, audit);
  if (!updated) throw notFound('Faculty');
  return updated;
}

export async function listFaculty(ctx: AuthCtx, query: ListQuery, filter: { department?: string; employmentStatus?: 'active' | 'on_leave' | 'terminated' | 'retired' }) {
  const { rows, total } = await repo.listFaculty(ctx.db, query, filter);
  return { data: rows, total, page: query.page, pageSize: query.pageSize };
}

export async function getFaculty(ctx: AuthCtx, id: string): Promise<Faculty> {
  const row = await repo.getFacultyById(ctx.db, id);
  if (!row) throw notFound('Faculty');
  return row;
}

// Own profile (spec.md §4.3: profile update API + Settings persistence) --------

export interface ProfilePatchInput {
  firstName?: string;
  lastName?: string;
  phone?: string;
  /** YYYY-MM-DD, or '' to clear (students only). */
  dateOfBirth?: string;
  bio?: string;
}

export async function getOwnProfile(ctx: AuthCtx, userId: string) {
  const profile = await accountsRepo.getProfileByUserId(ctx.db, userId);
  if (!profile) throw notFound('Profile');
  return {
    ...profile,
    // Display phone: profile-row value first, account-level fallback.
    phone: profile.student?.phone ?? profile.faculty?.phone ?? profile.phone ?? null,
  };
}

export async function updateOwnProfile(ctx: AuthCtx, userId: string, patch: ProfilePatchInput) {
  const profile = await accountsRepo.getProfileByUserId(ctx.db, userId);
  if (!profile) throw notFound('Profile');

  const touched: string[] = [];
  const studentLink = profile.student;
  const facultyLink = profile.faculty;
  const link = studentLink ?? facultyLink;

  // Applicability is decided before the first write: an inapplicable field
  // must not leave the profile half-updated.
  if (patch.dateOfBirth !== undefined && !studentLink) {
    throw business('NOT_APPLICABLE', 'Date of birth is only stored on student profiles');
  }

  const userPatch: { name?: string; bio?: string; phone?: string | null } = {};
  const studentPatch: {
    firstName?: string;
    lastName?: string;
    phone?: string | null;
    dateOfBirth?: Date | null;
  } = {};
  const facultyPatch: { firstName?: string; lastName?: string; phone?: string | null } = {};

  // Names: keep the auth display name and the profile row in sync.
  if (patch.firstName !== undefined || patch.lastName !== undefined) {
    const [currentFirst, ...rest] = profile.name.trim().split(/\s+/);
    const first = patch.firstName ?? link?.firstName ?? currentFirst ?? '';
    const last = patch.lastName ?? link?.lastName ?? rest.join(' ') ?? '';
    userPatch.name = [first, last].filter(Boolean).join(' ');
    if (studentLink) {
      studentPatch.firstName = first;
      studentPatch.lastName = last;
    } else if (facultyLink) {
      facultyPatch.firstName = first;
      facultyPatch.lastName = last;
    }
    touched.push('name');
  }

  if (patch.bio !== undefined) {
    userPatch.bio = patch.bio.trim();
    touched.push('bio');
  }

  if (patch.phone !== undefined) {
    const phone = patch.phone || null;
    if (studentLink) {
      studentPatch.phone = phone;
    } else if (facultyLink) {
      facultyPatch.phone = phone;
    } else {
      userPatch.phone = phone;
    }
    touched.push('phone');
  }

  if (patch.dateOfBirth !== undefined && studentLink) {
    studentPatch.dateOfBirth = patch.dateOfBirth ? new Date(patch.dateOfBirth) : null;
    touched.push('dateOfBirth');
  }

  // One atomic write: the account row and the profile row are updated
  // together or not at all. The Neon HTTP batch is a single server-side
  // transaction, so a failing statement rolls the whole profile update back.
  const statements: AtomicStatement[] = [];
  const auditGuards: SQL[] = [];
  if (Object.keys(userPatch).length > 0) {
    statements.push(accountsRepo.userProfileUpdateStatement(ctx.db, userId, userPatch));
    auditGuards.push(sql`
      exists (select 1 from ${user} where ${user.id} = ${userId} and ${user}."xmin" = pg_current_xact_id()::xid)
    `);
  }
  if (Object.keys(studentPatch).length > 0 && studentLink) {
    statements.push(
      accountsRepo.studentProfileUpdateStatement(ctx.db, studentLink.id, studentPatch)
    );
    auditGuards.push(sql`
      exists (select 1 from ${student} where ${student.id} = ${studentLink.id} and ${student}."xmin" = pg_current_xact_id()::xid)
    `);
  }
  if (Object.keys(facultyPatch).length > 0 && facultyLink) {
    statements.push(
      accountsRepo.facultyProfileUpdateStatement(ctx.db, facultyLink.id, facultyPatch)
    );
    auditGuards.push(sql`
      exists (select 1 from ${faculty} where ${faculty.id} = ${facultyLink.id} and ${faculty}."xmin" = pg_current_xact_id()::xid)
    `);
  }
  if (statements.length > 0) {
    statements.push(
      auditInsertStatement(
        ctx.db,
        auditFromContext(ctx, {
          action: 'profile.updated',
          resourceType: 'user',
          resourceId: userId,
          metadata: { fields: touched },
        }),
        sql`(${sql.join(auditGuards, sql` or `)})`
      )
    );
    await runAtomicBatch(ctx.db, statements);
  }

  return getOwnProfile(ctx, userId);
}
