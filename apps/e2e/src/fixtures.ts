import { randomBytes } from 'node:crypto';
import { getTableName, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { hashPassword } from 'better-auth/crypto';
import { Pool } from 'pg';
import {
  account,
  assignment,
  circular,
  course,
  examEntry,
  faculty,
  facultySubject,
  feeRecord,
  note,
  result,
  schema,
  student,
  subject,
  subjectOffering,
  submission,
  timetableEntry,
  user,
} from '@campusos/db';
import type { E2eRuntime } from './runtime';

export interface E2eFixture {
  adminUserId: string;
  facultyUserId: string;
  facultyId: string;
  studentUserId: string;
  studentId: string;
  courseId: string;
  subjectId: string;
  semester: number;
  academicTerm: string;
  assignmentId: string;
  assignmentTitle: string;
  submissionId: string;
  submissionContent: string;
  circularTitle: string;
  timetableRoom: string;
  examVenue: string;
  resultMarks: string;
  feeType: string;
  noteTitle: string;
}

function requireRow<T>(rows: T[]): T {
  const row = rows[0];
  if (!row) throw new Error('E2E fixture insert returned no rows');
  return row;
}

export async function resetAndSeed(databaseUrl: string, runtime: E2eRuntime): Promise<E2eFixture> {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const db = drizzle(pool, { schema });
  const now = new Date();
  const suffix = randomBytes(6).toString('hex');

  try {
    const tables = Object.values(schema) as Array<Parameters<typeof getTableName>[0]>;
    const tableNames = tables.map((table) => `"${getTableName(table)}"`).join(', ');
    await db.execute(sql.raw(`truncate table ${tableNames} restart identity cascade`));

    const insertedUsers = await db
      .insert(user)
      .values([
        {
          name: runtime.identities.admin.name,
          email: runtime.identities.admin.email,
          emailVerified: true,
          role: 'admin',
        },
        {
          name: runtime.identities.faculty.name,
          email: runtime.identities.faculty.email,
          emailVerified: true,
          role: 'faculty',
        },
        {
          name: runtime.identities.student.name,
          email: runtime.identities.student.email,
          emailVerified: true,
          role: 'student',
        },
      ])
      .returning({ id: user.id });

    const adminUser = requireRow(insertedUsers.slice(0, 1));
    const facultyUser = requireRow(insertedUsers.slice(1, 2));
    const studentUser = requireRow(insertedUsers.slice(2, 3));

    await db.insert(account).values([
      {
        accountId: adminUser.id,
        providerId: 'credential',
        userId: adminUser.id,
        password: await hashPassword(runtime.identities.admin.password),
        createdAt: now,
        updatedAt: now,
      },
      {
        accountId: facultyUser.id,
        providerId: 'credential',
        userId: facultyUser.id,
        password: await hashPassword(runtime.identities.faculty.password),
        createdAt: now,
        updatedAt: now,
      },
      {
        accountId: studentUser.id,
        providerId: 'credential',
        userId: studentUser.id,
        password: await hashPassword(runtime.identities.student.password),
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const program = requireRow(
      await db
        .insert(course)
        .values({
          code: `E2E-${suffix}`,
          name: 'E2E Program',
          description: 'Disposable E2E program',
          durationSemesters: 8,
          isActive: true,
        })
        .returning({ id: course.id }),
    );

    const e2eSubject = requireRow(
      await db
        .insert(subject)
        .values({
          code: `E2E-CS-${suffix}`,
          name: 'E2E Computing',
          description: 'Disposable E2E subject',
          isActive: true,
        })
        .returning({ id: subject.id }),
    );

    const semester = 3;
    await db.insert(subjectOffering).values({
      courseId: program.id,
      subjectId: e2eSubject.id,
      semester,
      isRequired: true,
      credits: 3,
    });

    const facultyProfile = requireRow(
      await db
        .insert(faculty)
        .values({
          userId: facultyUser.id,
          staffId: `E2E-FAC-${suffix}`,
          firstName: 'E2E',
          lastName: 'Faculty',
          email: `faculty-profile-${suffix}@campusos.test`,
          department: 'Computing',
          employmentStatus: 'active',
        })
        .returning({ id: faculty.id }),
    );

    const studentProfile = requireRow(
      await db
        .insert(student)
        .values({
          userId: studentUser.id,
          registrationNumber: `E2E-REG-${suffix}`,
          firstName: 'E2E',
          lastName: 'Student',
          email: `student-profile-${suffix}@campusos.test`,
          programId: program.id,
          currentSemester: semester,
          admissionYear: 2026,
          enrollmentStatus: 'active',
        })
        .returning({ id: student.id }),
    );

    await db.insert(facultySubject).values({
      facultyId: facultyProfile.id,
      subjectId: e2eSubject.id,
    });

    const academicTerm = '2029/2030 E2E Term';
    const timetableRoom = `E2E-${suffix}`;
    await db.insert(timetableEntry).values({
      courseId: program.id,
      semester,
      subjectId: e2eSubject.id,
      facultyId: facultyProfile.id,
      weekday: 'monday',
      startTime: '09:00:00',
      endTime: '10:00:00',
      room: timetableRoom,
      academicTerm,
      section: 'A',
    });

    const examVenue = `E2E Hall ${suffix}`;
    await db.insert(examEntry).values({
      courseId: program.id,
      semester,
      subjectId: e2eSubject.id,
      examDate: '2030-02-15',
      startTime: '11:00:00',
      endTime: '13:00:00',
      venue: examVenue,
      academicTerm,
      publicationState: 'published',
    });

    await db.insert(result).values({
      studentId: studentProfile.id,
      subjectId: e2eSubject.id,
      academicTerm,
      assessmentType: 'exam',
      marksObtained: '88.00',
      maxMarks: '100.00',
      grade: 'A',
      publicationState: 'published',
      publishedAt: now,
    });

    const circularTitle = `E2E Orientation Notice ${suffix}`;
    await db.insert(circular).values({
      title: circularTitle,
      body: 'Read the E2E orientation notice before classes begin.',
      authorId: adminUser.id,
      state: 'published',
      publishedAt: now,
    });

    const noteTitle = `E2E Lecture Notes ${suffix}`;
    await db.insert(note).values({
      title: noteTitle,
      content: 'E2E note content',
      subjectId: e2eSubject.id,
      authorId: facultyUser.id,
      courseId: program.id,
      semester,
      publicationState: 'published',
    });

    const assignmentTitle = `E2E Assignment ${suffix}`;
    const createdAssignment = requireRow(
      await db
        .insert(assignment)
        .values({
          title: assignmentTitle,
          description: 'Submit the E2E workflow exercise.',
          subjectId: e2eSubject.id,
          authorId: facultyUser.id,
          courseId: program.id,
          semester,
          issueDate: '2029-12-01',
          dueDate: '2030-01-15',
          maxMarks: '100.00',
          publicationState: 'published',
        })
        .returning({ id: assignment.id }),
    );

    const submissionContent = 'Seeded E2E submission content';
    const createdSubmission = requireRow(
      await db
        .insert(submission)
        .values({
          assignmentId: createdAssignment.id,
          studentId: studentProfile.id,
          content: submissionContent,
          submittedAt: now,
          status: 'submitted',
        })
        .returning({ id: submission.id }),
    );

    const feeType = `E2E Tuition ${suffix}`;
    await db.insert(feeRecord).values({
      studentId: studentProfile.id,
      feeType,
      academicTerm,
      amountDue: '1000.00',
      amountPaid: '250.00',
      dueDate: '2030-03-01',
      status: 'partially_paid',
    });

    return {
      adminUserId: adminUser.id,
      facultyUserId: facultyUser.id,
      facultyId: facultyProfile.id,
      studentUserId: studentUser.id,
      studentId: studentProfile.id,
      courseId: program.id,
      subjectId: e2eSubject.id,
      semester,
      academicTerm,
      assignmentId: createdAssignment.id,
      assignmentTitle,
      submissionId: createdSubmission.id,
      submissionContent,
      circularTitle,
      timetableRoom,
      examVenue,
      resultMarks: '88.00',
      feeType,
      noteTitle,
    };
  } finally {
    await pool.end();
  }
}
