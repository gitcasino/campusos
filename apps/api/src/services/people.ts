// Service layer: students, faculty profiles, admin user accounts.
// Business rules + authorization + audit chronology (spec.md 5.2/5.3/§3).

import { eq } from 'drizzle-orm';
import { hashPassword } from 'better-auth/crypto';
import {
  faculty,
  student,
  type Student,
  type Faculty,
} from '@campusos/db';
import type { Database } from '../db/client';
import * as repo from '../repositories/people';
import * as accountsRepo from '../repositories/accounts';
import { writeAudit } from '../lib/audit';
import { type ListQuery } from '../lib/pagination';
import { business, conflict, notFound } from '../lib/errors';

export interface AuthCtx {
  db: Database;
  actorUserId: string | null;
  requestId: string | null;
  /** Authenticated actor role — services use it for admin bypasses. */
  role?: 'admin' | 'faculty' | 'student' | null;
}

// Students -------------------------------------------------------------------

export interface StudentInput {
  userId: string;
  registrationNumber: string;
  firstName: string;
  lastName: string;
  dateOfBirth?: string;
  email: string;
  phone?: string;
  programId?: string;
  currentSemester?: number;
  admissionYear?: number;
  enrollmentStatus?: 'active' | 'suspended' | 'graduated' | 'withdrawn' | 'archived';
}

function toStudentInsert(input: StudentInput): typeof student.$inferInsert {
  return {
    userId: input.userId,
    registrationNumber: input.registrationNumber,
    firstName: input.firstName,
    lastName: input.lastName,
    dateOfBirth: input.dateOfBirth ? new Date(input.dateOfBirth) : undefined,
    email: input.email,
    phone: input.phone,
    programId: input.programId,
    currentSemester: input.currentSemester,
    admissionYear: input.admissionYear,
    enrollmentStatus: input.enrollmentStatus,
  };
}

export async function createStudent(ctx: AuthCtx, input: StudentInput): Promise<Student> {
  // student.user_id is NOT NULL UNIQUE: every student profile must be linked
  // to exactly one account (spec.md data model).
  const link = await repo.getStudentByUserId(ctx.db, input.userId);
  if (link) throw conflict('User already has a student profile');
  const account = await repo.getUserById(ctx.db, input.userId);
  if (!account) throw notFound('User');
  if (input.currentSemester !== undefined && input.currentSemester < 1) {
    throw business('INVALID_SEMESTER', 'Current semester must be at least 1');
  }
  const created = await repo.insertStudent(ctx.db, toStudentInsert(input));
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'student.created',
    resourceType: 'student',
    resourceId: created.id,
    requestId: ctx.requestId,
    metadata: { registrationNumber: created.registrationNumber },
  });
  return created;
}

export async function updateStudent(ctx: AuthCtx, id: string, patch: Partial<StudentInput>): Promise<Student> {
  const existing = await repo.getStudentById(ctx.db, id);
  if (!existing) throw notFound('Student');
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
  });
  if (!updated) throw notFound('Student');
  const archived = patch.enrollmentStatus === 'archived' && existing.student.enrollmentStatus !== 'archived';
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: archived ? 'student.archived' : 'student.updated',
    resourceType: 'student',
    resourceId: id,
    requestId: ctx.requestId,
    metadata: { fields: Object.keys(patch) },
  });
  return updated;
}

// Students cannot be physically deleted once academic records reference
// them; archival (enrollment_status = 'archived') is the supported flow.
export async function archiveStudent(ctx: AuthCtx, id: string): Promise<void> {
  const updated = await repo.updateStudent(ctx.db, id, { enrollmentStatus: 'archived' });
  if (!updated) throw notFound('Student');
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'student.archived',
    resourceType: 'student',
    resourceId: id,
    requestId: ctx.requestId,
  });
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

export interface FacultyInput {
  userId: string;
  staffId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone?: string;
  department?: string;
  employmentStatus?: 'active' | 'on_leave' | 'terminated' | 'retired';
}

export async function createFaculty(ctx: AuthCtx, input: FacultyInput): Promise<Faculty> {
  // faculty.user_id is NOT NULL UNIQUE: every faculty profile must be linked
  // to exactly one account (spec.md data model).
  const link = await ctx.db
    .select({ id: faculty.id })
    .from(faculty)
    .where(eq(faculty.userId, input.userId))
    .limit(1);
  if (link[0]) throw conflict('User already has a faculty profile');
  const account = await repo.getUserById(ctx.db, input.userId);
  if (!account) throw notFound('User');
  const created = await repo.insertFaculty(ctx.db, input);
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'faculty.created',
    resourceType: 'faculty',
    resourceId: created.id,
    requestId: ctx.requestId,
    metadata: { staffId: created.staffId },
  });
  return created;
}

export async function updateFaculty(ctx: AuthCtx, id: string, patch: Partial<FacultyInput>): Promise<Faculty> {
  const updated = await repo.updateFaculty(ctx.db, id, patch);
  if (!updated) throw notFound('Faculty');
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'faculty.updated',
    resourceType: 'faculty',
    resourceId: id,
    requestId: ctx.requestId,
  });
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

// Admin user accounts --------------------------------------------------------

export async function listAdminUsers(
  ctx: AuthCtx,
  query: ListQuery,
  filter: { role?: 'admin' | 'faculty' | 'student' }
) {
  const { rows, total } = await repo.listAdminUsers(ctx.db, query, filter);
  return { data: rows, total, page: query.page, pageSize: query.pageSize };
}

export async function setUserRole(
  ctx: AuthCtx,
  userId: string,
  role: 'admin' | 'faculty' | 'student'
) {
  const existing = await repo.getUserById(ctx.db, userId);
  if (!existing) throw notFound('User');
  const updated = await repo.updateUserRole(ctx.db, userId, role);
  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'user.role_updated',
    resourceType: 'user',
    resourceId: userId,
    requestId: ctx.requestId,
    metadata: { from: existing.role, to: role },
  });
  return updated;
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
  const link = profile.student ?? profile.faculty;

  // Names: keep the auth display name and the profile row in sync.
  if (patch.firstName !== undefined || patch.lastName !== undefined) {
    const [currentFirst, ...rest] = profile.name.trim().split(/\s+/);
    const first = patch.firstName ?? link?.firstName ?? currentFirst ?? '';
    const last = patch.lastName ?? link?.lastName ?? rest.join(' ') ?? '';
    const displayName = [first, last].filter(Boolean).join(' ');
    await accountsRepo.updateUserProfileFields(ctx.db, userId, { name: displayName });
    if (profile.student) {
      await accountsRepo.updateStudentProfileFields(ctx.db, profile.student.id, { firstName: first, lastName: last });
    } else if (profile.faculty) {
      await accountsRepo.updateFacultyProfileFields(ctx.db, profile.faculty.id, { firstName: first, lastName: last });
    }
    touched.push('name');
  }

  if (patch.bio !== undefined) {
    await accountsRepo.updateUserProfileFields(ctx.db, userId, { bio: patch.bio.trim() });
    touched.push('bio');
  }

  if (patch.phone !== undefined) {
    if (profile.student) {
      await accountsRepo.updateStudentProfileFields(ctx.db, profile.student.id, { phone: patch.phone || null });
    } else if (profile.faculty) {
      await accountsRepo.updateFacultyProfileFields(ctx.db, profile.faculty.id, { phone: patch.phone || null });
    } else {
      await accountsRepo.updateUserProfileFields(ctx.db, userId, { phone: patch.phone || null });
    }
    touched.push('phone');
  }

  if (patch.dateOfBirth !== undefined) {
    if (!profile.student) {
      throw business('NOT_APPLICABLE', 'Date of birth is only stored on student profiles');
    }
    await accountsRepo.updateStudentProfileFields(ctx.db, profile.student.id, {
      dateOfBirth: patch.dateOfBirth ? new Date(patch.dateOfBirth) : null,
    });
    touched.push('dateOfBirth');
  }

  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'profile.updated',
    resourceType: 'user',
    resourceId: userId,
    requestId: ctx.requestId,
    metadata: { fields: touched },
  });

  return getOwnProfile(ctx, userId);
}

// Account provisioning / lifecycle (spec.md §4.3 staff provisioning) -----------

export interface AccountCreateInput {
  name: string;
  email: string;
  password: string;
  role: 'admin' | 'faculty' | 'student';
  staffId?: string;
  department?: string;
}

function splitName(name: string): { firstName: string; lastName: string } {
  const parts = name.trim().split(/\s+/);
  return { firstName: parts[0] || name.trim(), lastName: parts.slice(1).join(' ') };
}

/** Admin creates an account with a chosen role + matching profile row. */
export async function createAccount(ctx: AuthCtx, input: AccountCreateInput) {
  const existing = await repo.getUserByEmail(ctx.db, input.email);
  if (existing) throw conflict('An account with this email already exists');

  const hashedPassword = await hashPassword(input.password);
  const { firstName, lastName } = splitName(input.name);
  const local = input.email.split('@')[0].toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);

  const created = await accountsRepo.insertUserWithCredential(ctx.db, {
    name: input.name.trim(),
    email: input.email,
    role: input.role,
    hashedPassword,
    emailVerified: true,
  });

  try {
    if (input.role === 'faculty') {
      await createFaculty(ctx, {
        userId: created.id,
        staffId: input.staffId?.trim() || `STF-${local}`,
        firstName,
        lastName,
        email: input.email,
        department: input.department || undefined,
      });
    } else if (input.role === 'student') {
      await createStudent(ctx, {
        userId: created.id,
        registrationNumber: `STU-${local}`,
        firstName,
        lastName,
        email: input.email,
        currentSemester: 1,
      });
    }
  } catch (err) {
    // Profile conflict must not leave a half-provisioned account behind.
    await accountsRepo.deleteUserById(ctx.db, created.id);
    if (err && typeof err === 'object' && 'code' in err) throw err;
    throw conflict('Could not create the profile for this account');
  }

  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'user.created',
    resourceType: 'user',
    resourceId: created.id,
    requestId: ctx.requestId,
    metadata: { email: created.email, role: created.role },
  });

  return {
    id: created.id,
    name: created.name,
    email: created.email,
    role: created.role,
    emailVerified: created.emailVerified,
    createdAt: created.createdAt,
    hasStudentProfile: input.role === 'student',
    hasFacultyProfile: input.role === 'faculty',
  };
}

/** Disable: blocks login + existing sessions (spec.md §4.3). */
export async function setAccountDisabled(ctx: AuthCtx, userId: string, disabled: boolean) {
  if (disabled && ctx.actorUserId === userId) {
    throw business('SELF_DISABLE_BLOCKED', 'You cannot disable your own account');
  }
  const existing = await repo.getUserById(ctx.db, userId);
  if (!existing) throw notFound('User');

  const updated = await accountsRepo.setUserDisabled(ctx.db, userId, disabled);
  if (disabled) {
    await accountsRepo.deleteSessionsForUser(ctx.db, userId);
  }

  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: disabled ? 'user.disabled' : 'user.enabled',
    resourceType: 'user',
    resourceId: userId,
    requestId: ctx.requestId,
    metadata: { email: existing.email },
  });
  return updated;
}

/** Hard delete (admin account management); blocked when rows depend on the user. */
export async function deleteAccount(ctx: AuthCtx, userId: string) {
  if (ctx.actorUserId === userId) {
    throw business('SELF_DELETE_BLOCKED', 'You cannot delete your own account');
  }
  const existing = await repo.getUserById(ctx.db, userId);
  if (!existing) throw notFound('User');

  try {
    await accountsRepo.deleteUserById(ctx.db, userId);
  } catch {
    throw conflict('This account has records that prevent deletion; disable it instead');
  }

  await writeAudit(ctx.db, {
    actorUserId: ctx.actorUserId,
    action: 'user.deleted',
    resourceType: 'user',
    resourceId: userId,
    requestId: ctx.requestId,
    metadata: { email: existing.email, role: existing.role },
  });
}

