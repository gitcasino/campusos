import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import {
  auditEvent,
  course,
  faculty,
  facultySubject,
  student,
  subject,
  subjectOffering,
  user,
} from '@campusos/db';
import type { AuthCtx } from '../../src/lib/auth-context';
import type { Database } from '../../src/db/client';

export interface BaseFixture {
  courseId: string;
  subjectId: string;
  secondSubjectId: string;
  offeringId: string;
  secondOfferingId: string;
  semester: number;
  academicTerm: string;
  adminUserId: string;
  facultyUserId: string;
  facultyId: string;
  facultySubjectId: string;
  secondFacultyUserId: string;
  secondFacultyId: string;
  secondFacultySubjectId: string;
  secondFacultySecondSubjectId: string;
  studentUserId: string;
  studentId: string;
  secondStudentUserId: string;
  secondStudentId: string;
}

function email(prefix: string) {
  return `${prefix}-${randomUUID()}@example.test`;
}

export function adminCtx(db: Database, fixture: BaseFixture, requestId: string = randomUUID()): AuthCtx {
  return { db, actorUserId: fixture.adminUserId, requestId, role: 'admin' };
}

export function studentCtx(db: Database, fixture: BaseFixture, requestId: string = randomUUID()): AuthCtx {
  return { db, actorUserId: fixture.studentUserId, requestId, role: 'student' };
}

export async function seedBase(db: Database): Promise<BaseFixture> {
  const courseId = randomUUID();
  const subjectId = randomUUID();
  const secondSubjectId = randomUUID();
  const offeringId = randomUUID();
  const secondOfferingId = randomUUID();
  const semester = 3;
  const academicTerm = `2026T${randomUUID().slice(0, 8)}`;
  const suffix = randomUUID().slice(0, 12);

  await db.insert(course).values({
    id: courseId,
    code: `PROG-${suffix}`,
    name: 'Integration Program',
    durationSemesters: 8,
    isActive: true,
  });

  await db.insert(subject).values([
    { id: subjectId, code: `CS-${suffix}-A`, name: 'Integration Subject A', isActive: true },
    { id: secondSubjectId, code: `CS-${suffix}-B`, name: 'Integration Subject B', isActive: true },
  ]);

  await db.insert(subjectOffering).values([
    { id: offeringId, courseId, subjectId, semester, isRequired: true, credits: 3 },
    { id: secondOfferingId, courseId, subjectId: secondSubjectId, semester, isRequired: true, credits: 3 },
  ]);

  const adminUserId = randomUUID();
  const facultyUserId = randomUUID();
  const secondFacultyUserId = randomUUID();
  const studentUserId = randomUUID();
  const secondStudentUserId = randomUUID();

  await db.insert(user).values([
    { id: adminUserId, name: 'Integration Admin', email: email('admin'), role: 'admin', emailVerified: true },
    { id: facultyUserId, name: 'Integration Faculty', email: email('faculty'), role: 'faculty', emailVerified: true },
    { id: secondFacultyUserId, name: 'Integration Faculty Two', email: email('faculty-two'), role: 'faculty', emailVerified: true },
    { id: studentUserId, name: 'Integration Student', email: email('student'), role: 'student', emailVerified: true },
    { id: secondStudentUserId, name: 'Integration Student Two', email: email('student-two'), role: 'student', emailVerified: true },
  ]);

  const facultyId = randomUUID();
  const secondFacultyId = randomUUID();
  await db.insert(faculty).values([
    {
      id: facultyId,
      userId: facultyUserId,
      staffId: `FAC-${suffix}-1`,
      firstName: 'Faculty',
      lastName: 'One',
      email: email('faculty-profile'),
      employmentStatus: 'active',
    },
    {
      id: secondFacultyId,
      userId: secondFacultyUserId,
      staffId: `FAC-${suffix}-2`,
      firstName: 'Faculty',
      lastName: 'Two',
      email: email('faculty-profile-two'),
      employmentStatus: 'active',
    },
  ]);

  const facultySubjectId = randomUUID();
  const secondFacultySubjectId = randomUUID();
  const secondFacultySecondSubjectId = randomUUID();
  await db.insert(facultySubject).values([
    { id: facultySubjectId, facultyId, subjectId },
    { id: secondFacultySubjectId, facultyId: secondFacultyId, subjectId },
    { id: secondFacultySecondSubjectId, facultyId: secondFacultyId, subjectId: secondSubjectId },
  ]);

  const studentId = randomUUID();
  const secondStudentId = randomUUID();
  await db.insert(student).values([
    {
      id: studentId,
      userId: studentUserId,
      registrationNumber: `REG-${suffix}-1`,
      firstName: 'Student',
      lastName: 'One',
      email: email('student-profile'),
      programId: courseId,
      currentSemester: semester,
      enrollmentStatus: 'active',
    },
    {
      id: secondStudentId,
      userId: secondStudentUserId,
      registrationNumber: `REG-${suffix}-2`,
      firstName: 'Student',
      lastName: 'Two',
      email: email('student-profile-two'),
      programId: courseId,
      currentSemester: semester,
      enrollmentStatus: 'active',
    },
  ]);

  return {
    courseId,
    subjectId,
    secondSubjectId,
    offeringId,
    secondOfferingId,
    semester,
    academicTerm,
    adminUserId,
    facultyUserId,
    facultyId,
    facultySubjectId,
    secondFacultyUserId,
    secondFacultyId,
    secondFacultySubjectId,
    secondFacultySecondSubjectId,
    studentUserId,
    studentId,
    secondStudentUserId,
    secondStudentId,
  };
}

export async function countAuditEvents(db: Database, action: string, resourceId?: string) {
  const rows = await db
    .select({ count: sql<string>`count(*)::text` })
    .from(auditEvent)
    .where(resourceId ? and(eq(auditEvent.action, action), eq(auditEvent.resourceId, resourceId)) : eq(auditEvent.action, action));
  return Number(rows[0]?.count ?? 0);
}
