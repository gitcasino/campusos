// Database schema for CampusOS
// Core entities per spec.md section 9:
// users, sessions, students, faculty, courses, subjects,
// course_subjects / subject_offerings, faculty_subjects,
// timetable_entries, exam_entries, results, circulars,
// notes, assignments, submissions, fee_records, audit_events
//
// Conventions:
// - singular snake_case table names (matching the existing auth tables)
// - uuid primary keys (random UUIDs avoid trivial enumeration, spec.md §9)
// - created_at/updated_at timestamps with $onUpdate, matching auth tables
// - publication/assessment state via PostgreSQL enums
// - derived values (grade, overdue fee status) are NOT stored redundantly
//   beyond the state fields spec.md §5.8/§5.13 explicitly require

import {
  pgTable,
  uuid,
  text,
  timestamp,
  boolean,
  integer,
  smallint,
  time,
  date,
  numeric,
  jsonb,
  pgEnum,
  unique,
  uniqueIndex,
  index,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

// Enums
export const userRoleEnum = pgEnum('user_role', ['admin', 'faculty', 'student']);
export const enrollmentStatusEnum = pgEnum('enrollment_status', ['active', 'suspended', 'graduated', 'withdrawn', 'archived']);
export const employmentStatusEnum = pgEnum('employment_status', ['active', 'on_leave', 'terminated', 'retired']);
export const circularStateEnum = pgEnum('circular_state', ['draft', 'published', 'archived']);
export const publicationStateEnum = pgEnum('publication_state', ['draft', 'published', 'archived']);
export const submissionStatusEnum = pgEnum('submission_status', ['not_submitted', 'submitted', 'late', 'graded', 'returned']);
export const feeStatusEnum = pgEnum('fee_status', ['unpaid', 'partially_paid', 'paid', 'overdue']);
export const assessmentTypeEnum = pgEnum('assessment_type', ['exam', 'assignment', 'quiz', 'project', 'presentation']);

// Weekday names for class timetable rows (Mon..Sun)
export const weekdayEnum = pgEnum('weekday', [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
]);

// Better Auth core tables (email/password authentication with sessions)
export const user = pgTable('user', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').default(false).notNull(),
  image: text('image'),
  role: userRoleEnum('role').default('student').notNull(),
  bio: text('bio'),
  phone: text('phone'),
  disabledAt: timestamp('disabled_at', { mode: 'date' }),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  emailIdx: uniqueIndex('user_email_idx').on(table.email),
  roleIdx: index('user_role_idx').on(table.role),
}));

export const session = pgTable('session', {
  id: uuid('id').defaultRandom().primaryKey(),
  expiresAt: timestamp('expires_at', { mode: 'date' }).notNull(),
  token: text('token').notNull().unique(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull().$onUpdate(() => new Date()),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: uuid('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
}, (table) => ({
  tokenIdx: uniqueIndex('session_token_idx').on(table.token),
  userIdIdx: index('session_user_id_idx').on(table.userId),
  expiresAtIdx: index('session_expires_at_idx').on(table.expiresAt),
}));

export const account = pgTable('account', {
  id: uuid('id').defaultRandom().primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: uuid('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: timestamp('access_token_expires_at', { mode: 'date' }),
  refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { mode: 'date' }),
  scope: text('scope'),
  password: text('password'),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  userIdIdx: uniqueIndex('account_user_id_idx').on(table.userId),
  providerAccountIdx: uniqueIndex('account_provider_account_idx').on(table.providerId, table.accountId),
}));

export const verification = pgTable('verification', {
  id: uuid('id').defaultRandom().primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expires_at', { mode: 'date' }).notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  identifierIdx: uniqueIndex('verification_identifier_idx').on(table.identifier),
}));

// CampusOS core entity tables

// Academic programs (spec.md §5.4: unique code, name, description,
// duration in semesters, active/archived state). The pre-existing
// "course" table is the program entity; kept under its established name.
export const course = pgTable('course', {
  id: uuid('id').defaultRandom().primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  description: text('description'),
  durationSemesters: integer('duration_semesters').notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  isActiveIdx: index('course_is_active_idx').on(table.isActive),
}));

// Subjects (spec.md §5.5: unique code within the institution, state)
export const subject = pgTable('subject', {
  id: uuid('id').defaultRandom().primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  description: text('description'),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  isActiveIdx: index('subject_is_active_idx').on(table.isActive),
}));

// Students (spec.md §5.2: enrollment status, unique registration number,
// program association, current semester, admission year, account link)
export const student = pgTable('student', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().unique().references(() => user.id, { onDelete: 'cascade' }),
  registrationNumber: text('registration_number').notNull().unique(),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  dateOfBirth: timestamp('date_of_birth', { mode: 'date' }),
  email: text('email').notNull(),
  phone: text('phone'),
  programId: uuid('program_id').references(() => course.id, { onDelete: 'restrict' }),
  currentSemester: integer('current_semester'),
  admissionYear: integer('admission_year'),
  enrollmentStatus: enrollmentStatusEnum('enrollment_status').default('active').notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  programIdIdx: index('student_program_id_idx').on(table.programId),
  programSemesterIdx: index('student_program_semester_idx').on(table.programId, table.currentSemester),
  enrollmentStatusIdx: index('student_enrollment_status_idx').on(table.enrollmentStatus),
  admissionYearIdx: index('student_admission_year_idx').on(table.admissionYear),
  nameIdx: index('student_name_idx').on(table.lastName, table.firstName),
}));

// Faculty (spec.md §5.3: staff ID, department, employment status,
// account link; assigned to subjects via faculty_subject)
export const faculty = pgTable('faculty', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().unique().references(() => user.id, { onDelete: 'cascade' }),
  staffId: text('staff_id').notNull().unique(),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  email: text('email').notNull(),
  phone: text('phone'),
  department: text('department'),
  employmentStatus: employmentStatusEnum('employment_status').default('active').notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  departmentIdx: index('faculty_department_idx').on(table.department),
  nameIdx: index('faculty_name_idx').on(table.lastName, table.firstName),
}));

// Subject offerings (spec.md §5.4: programs connect to subjects through
// explicit offerings containing subject, semester, required/elective
// status, credits where applicable). Semester data lives here, not on
// the base subject, because a subject can be offered differently across
// programs/semesters.
export const subjectOffering = pgTable('subject_offering', {
  id: uuid('id').defaultRandom().primaryKey(),
  courseId: uuid('course_id').notNull().references(() => course.id, { onDelete: 'restrict' }),
  subjectId: uuid('subject_id').notNull().references(() => subject.id, { onDelete: 'restrict' }),
  semester: integer('semester').notNull(),
  isRequired: boolean('is_required').default(true).notNull(),
  credits: integer('credits'),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  offeringUnique: uniqueIndex('subject_offering_unique_idx').on(table.courseId, table.subjectId, table.semester),
  subjectIdIdx: index('subject_offering_subject_id_idx').on(table.subjectId),
  semesterCheck: check('subject_offering_semester_check', sql`${table.semester} >= 1`),
}));

// Faculty subject assignments (spec.md §5.3/§5.6: subjects can be taught
// by multiple faculty; faculty must be authorized for a subject)
export const facultySubject = pgTable('faculty_subject', {
  id: uuid('id').defaultRandom().primaryKey(),
  facultyId: uuid('faculty_id').notNull().references(() => faculty.id, { onDelete: 'cascade' }),
  subjectId: uuid('subject_id').notNull().references(() => subject.id, { onDelete: 'restrict' }),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
}, (table) => ({
  facultySubjectUnique: uniqueIndex('faculty_subject_unique_idx').on(table.facultyId, table.subjectId),
  subjectIdIdx: index('faculty_subject_subject_id_idx').on(table.subjectId),
}));

// Class timetable entries (spec.md §5.6: program, semester, subject,
// faculty, weekday, start/end time, room, academic term, optional
// section; end time > start time enforced at schema level; cohort
// conflict policy lives in the application service)
export const timetableEntry = pgTable('timetable_entry', {
  id: uuid('id').defaultRandom().primaryKey(),
  courseId: uuid('course_id').notNull().references(() => course.id, { onDelete: 'restrict' }),
  semester: integer('semester').notNull(),
  subjectId: uuid('subject_id').notNull().references(() => subject.id, { onDelete: 'restrict' }),
  facultyId: uuid('faculty_id').notNull().references(() => faculty.id, { onDelete: 'restrict' }),
  weekday: weekdayEnum('weekday').notNull(),
  startTime: time('start_time').notNull(),
  endTime: time('end_time').notNull(),
  room: text('room').notNull(),
  academicTerm: text('academic_term').notNull(),
  section: text('section'),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  cohortIdx: index('timetable_entry_cohort_idx').on(table.courseId, table.semester, table.academicTerm),
  facultyIdx: index('timetable_entry_faculty_idx').on(table.facultyId, table.academicTerm),
  subjectIdIdx: index('timetable_entry_subject_idx').on(table.subjectId),
  weekdayIdx: index('timetable_entry_weekday_idx').on(table.weekday),
  timeOrderCheck: check('timetable_entry_time_order_check', sql`${table.startTime} < ${table.endTime}`),
}));

// Examination timetable entries (spec.md §5.7: program, semester,
// subject, date, start/end time, venue, academic term, publication
// state; only published schedules visible to students)
export const examEntry = pgTable('exam_entry', {
  id: uuid('id').defaultRandom().primaryKey(),
  courseId: uuid('course_id').notNull().references(() => course.id, { onDelete: 'restrict' }),
  semester: integer('semester').notNull(),
  subjectId: uuid('subject_id').notNull().references(() => subject.id, { onDelete: 'restrict' }),
  examDate: date('exam_date', { mode: 'string' }).notNull(),
  startTime: time('start_time').notNull(),
  endTime: time('end_time').notNull(),
  venue: text('venue').notNull(),
  academicTerm: text('academic_term').notNull(),
  publicationState: publicationStateEnum('publication_state').default('draft').notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  cohortIdx: index('exam_entry_cohort_idx').on(table.courseId, table.semester, table.academicTerm),
  subjectIdIdx: index('exam_entry_subject_idx').on(table.subjectId),
  examDateIdx: index('exam_entry_exam_date_idx').on(table.examDate),
  publicationStateIdx: index('exam_entry_publication_state_idx').on(table.publicationState),
  timeOrderCheck: check('exam_entry_time_order_check', sql`${table.startTime} < ${table.endTime}`),
}));

// Results (spec.md §5.8: student, subject, academic term, assessment
// type, marks, max marks, grade, publication state, publication
// timestamp; marks bounded; unpublished hidden from students)
export const result = pgTable('result', {
  id: uuid('id').defaultRandom().primaryKey(),
  studentId: uuid('student_id').notNull().references(() => student.id, { onDelete: 'cascade' }),
  subjectId: uuid('subject_id').notNull().references(() => subject.id, { onDelete: 'restrict' }),
  academicTerm: text('academic_term').notNull(),
  assessmentType: assessmentTypeEnum('assessment_type').notNull(),
  marksObtained: numeric('marks_obtained', { precision: 6, scale: 2 }).notNull(),
  maxMarks: numeric('max_marks', { precision: 6, scale: 2 }).notNull(),
  grade: text('grade'),
  publicationState: publicationStateEnum('publication_state').default('draft').notNull(),
  publishedAt: timestamp('published_at', { mode: 'date', withTimezone: true }),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  studentSubjectAssessmentUnique: unique('result_student_subject_assessment_unique').on(table.studentId, table.subjectId, table.assessmentType),
  studentTermIdx: index('result_student_term_idx').on(table.studentId, table.academicTerm),
  subjectIdx: index('result_subject_idx').on(table.subjectId),
  publicationStateIdx: index('result_publication_state_idx').on(table.publicationState),
  marksBoundsCheck: check('result_marks_bounds_check', sql`${table.marksObtained} >= 0 AND ${table.marksObtained} <= ${table.maxMarks}`),
  maxMarksCheck: check('result_max_marks_check', sql`${table.maxMarks} > 0`),
}));

// Circulars (spec.md §5.9: title, body, author, state, publish time,
// optional expiry; draft/published/archived)
export const circular = pgTable('circular', {
  id: uuid('id').defaultRandom().primaryKey(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  authorId: uuid('author_id').notNull().references(() => user.id, { onDelete: 'restrict' }),
  state: circularStateEnum('state').default('draft').notNull(),
  publishedAt: timestamp('published_at', { mode: 'date', withTimezone: true }),
  expiresAt: timestamp('expires_at', { mode: 'date', withTimezone: true }),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  stateIdx: index('circular_state_idx').on(table.state, table.publishedAt),
  expiresAtIdx: index('circular_expires_at_idx').on(table.expiresAt),
  authorIdx: index('circular_author_idx').on(table.authorId),
}));

// Notes (spec.md §5.10: title, content, subject, author,
// course/semester scope, publication state; textual records, not files)
export const note = pgTable('note', {
  id: uuid('id').defaultRandom().primaryKey(),
  title: text('title').notNull(),
  content: text('content').notNull(),
  subjectId: uuid('subject_id').notNull().references(() => subject.id, { onDelete: 'restrict' }),
  authorId: uuid('author_id').notNull().references(() => user.id, { onDelete: 'restrict' }),
  courseId: uuid('course_id').notNull().references(() => course.id, { onDelete: 'restrict' }),
  semester: integer('semester').notNull(),
  publicationState: publicationStateEnum('publication_state').default('draft').notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  subjectIdIdx: index('note_subject_idx').on(table.subjectId),
  scopeIdx: index('note_scope_idx').on(table.courseId, table.semester),
  authorIdx: index('note_author_idx').on(table.authorId),
  publicationStateIdx: index('note_publication_state_idx').on(table.publicationState),
}));

// Assignments (spec.md §5.11: title, description, subject, author,
// course/semester scope, issue date, due date, max marks, publication
// state; due date cannot precede issue date)
export const assignment = pgTable('assignment', {
  id: uuid('id').defaultRandom().primaryKey(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  subjectId: uuid('subject_id').notNull().references(() => subject.id, { onDelete: 'restrict' }),
  authorId: uuid('author_id').notNull().references(() => user.id, { onDelete: 'restrict' }),
  courseId: uuid('course_id').notNull().references(() => course.id, { onDelete: 'restrict' }),
  semester: integer('semester').notNull(),
  issueDate: date('issue_date', { mode: 'string' }).notNull(),
  dueDate: date('due_date', { mode: 'string' }).notNull(),
  maxMarks: numeric('max_marks', { precision: 6, scale: 2 }).notNull(),
  publicationState: publicationStateEnum('publication_state').default('draft').notNull(),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  subjectIdIdx: index('assignment_subject_idx').on(table.subjectId),
  scopeIdx: index('assignment_scope_idx').on(table.courseId, table.semester),
  authorIdx: index('assignment_author_idx').on(table.authorId),
  dueDateIdx: index('assignment_due_date_idx').on(table.dueDate),
  publicationStateIdx: index('assignment_publication_state_idx').on(table.publicationState),
  maxMarksCheck: check('assignment_max_marks_check', sql`${table.maxMarks} > 0`),
  dateOrderCheck: check('assignment_date_order_check', sql`${table.dueDate} >= ${table.issueDate}`),
}));

// Assignment submissions (spec.md §5.12: assignment, student, textual
// content, submitted timestamp, status, marks, feedback, graded
// timestamp; one submission per student per assignment; marks bounded
// by the assignment's max marks are validated in the grading service)
export const submission = pgTable('submission', {
  id: uuid('id').defaultRandom().primaryKey(),
  assignmentId: uuid('assignment_id').notNull().references(() => assignment.id, { onDelete: 'cascade' }),
  studentId: uuid('student_id').notNull().references(() => student.id, { onDelete: 'cascade' }),
  content: text('content'),
  submittedAt: timestamp('submitted_at', { mode: 'date', withTimezone: true }),
  status: submissionStatusEnum('status').default('not_submitted').notNull(),
  marks: numeric('marks', { precision: 6, scale: 2 }),
  feedback: text('feedback'),
  gradedAt: timestamp('graded_at', { mode: 'date', withTimezone: true }),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  assignmentStudentUnique: uniqueIndex('submission_assignment_student_idx').on(table.assignmentId, table.studentId),
  studentIdIdx: index('submission_student_idx').on(table.studentId),
  statusIdx: index('submission_status_idx').on(table.assignmentId, table.status),
  marksCheck: check('submission_marks_check', sql`${table.marks} >= 0`),
  submittedContentCheck: check('submission_submitted_content_check', sql`(${table.status} = 'not_submitted') OR (${table.content} IS NOT NULL)`),
}));

// Fee records (spec.md §5.13: ledger, not a payment gateway; student,
// fee type, academic term, amount due, amount paid, due date, status,
// manual payment/reference data; paid cannot exceed due)
export const feeRecord = pgTable('fee_record', {
  id: uuid('id').defaultRandom().primaryKey(),
  studentId: uuid('student_id').notNull().references(() => student.id, { onDelete: 'cascade' }),
  feeType: text('fee_type').notNull(),
  academicTerm: text('academic_term').notNull(),
  amountDue: numeric('amount_due', { precision: 12, scale: 2 }).notNull(),
  amountPaid: numeric('amount_paid', { precision: 12, scale: 2 }).default('0').notNull(),
  dueDate: date('due_date', { mode: 'string' }).notNull(),
  status: feeStatusEnum('status').default('unpaid').notNull(),
  paymentReference: text('payment_reference'),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  studentTypeTermUnique: unique('fee_student_type_term_unique').on(table.studentId, table.feeType, table.academicTerm),
  studentTermIdx: index('fee_record_student_term_idx').on(table.studentId, table.academicTerm),
  statusIdx: index('fee_record_status_idx').on(table.status),
  dueDateIdx: index('fee_record_due_date_idx').on(table.dueDate),
  amountBoundsCheck: check('fee_record_amount_bounds_check', sql`${table.amountDue} >= 0 AND ${table.amountPaid} >= 0`),
  paidNotExceedsCheck: check('fee_record_paid_not_exceeds_check', sql`${table.amountPaid} <= ${table.amountDue}`),
}));

// Audit events (spec.md §6: append-only; actor, action, resource type
// and id, timestamp, request/correlation id, safe metadata; actor is
// preserved (SET NULL) so audit history survives account removal;
// secrets must never be written here)
export const auditEvent = pgTable('audit_event', {
  id: uuid('id').defaultRandom().primaryKey(),
  actorUserId: uuid('actor_user_id').references(() => user.id, { onDelete: 'set null' }),
  action: text('action').notNull(),
  resourceType: text('resource_type').notNull(),
  resourceId: text('resource_id'),
  requestId: text('request_id'),
  metadata: jsonb('metadata'),
  createdAt: timestamp('created_at', { mode: 'date', withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  actorIdx: index('audit_event_actor_idx').on(table.actorUserId),
  actionIdx: index('audit_event_action_idx').on(table.action),
  resourceIdx: index('audit_event_resource_idx').on(table.resourceType, table.resourceId),
  createdAtIdx: index('audit_event_created_at_idx').on(table.createdAt),
}));

// Fixed-window rate-limit counters shared by all API instances. Rows are
// keyed by endpoint + trusted client identity and reset in place.
export const rateLimitCounter = pgTable('rate_limit_counter', {
  key: text('key').primaryKey(),
  count: integer('count').default(1).notNull(),
  resetAt: timestamp('reset_at', { mode: 'date', withTimezone: true }).notNull(),
}, (table) => ({
  resetAtIdx: index('rate_limit_counter_reset_at_idx').on(table.resetAt),
}));

// Schema export for Drizzle
export const schema = {
  user,
  session,
  account,
  verification,
  student,
  faculty,
  course,
  subject,
  subjectOffering,
  facultySubject,
  timetableEntry,
  examEntry,
  result,
  circular,
  note,
  assignment,
  submission,
  feeRecord,
  auditEvent,
  rateLimitCounter,
};

// Type exports
export type User = typeof user.$inferSelect;
export type NewUser = typeof user.$inferInsert;
export type Session = typeof session.$inferSelect;
export type NewSession = typeof session.$inferInsert;
export type Account = typeof account.$inferSelect;
export type NewAccount = typeof account.$inferInsert;
export type Verification = typeof verification.$inferSelect;
export type NewVerification = typeof verification.$inferInsert;
export type Student = typeof student.$inferSelect;
export type NewStudent = typeof student.$inferInsert;
export type Faculty = typeof faculty.$inferSelect;
export type NewFaculty = typeof faculty.$inferInsert;
export type Course = typeof course.$inferSelect;
export type NewCourse = typeof course.$inferInsert;
export type Subject = typeof subject.$inferSelect;
export type NewSubject = typeof subject.$inferInsert;
export type SubjectOffering = typeof subjectOffering.$inferSelect;
export type NewSubjectOffering = typeof subjectOffering.$inferInsert;
export type FacultySubject = typeof facultySubject.$inferSelect;
export type NewFacultySubject = typeof facultySubject.$inferInsert;
export type TimetableEntry = typeof timetableEntry.$inferSelect;
export type NewTimetableEntry = typeof timetableEntry.$inferInsert;
export type ExamEntry = typeof examEntry.$inferSelect;
export type NewExamEntry = typeof examEntry.$inferInsert;
export type Result = typeof result.$inferSelect;
export type NewResult = typeof result.$inferInsert;
export type Circular = typeof circular.$inferSelect;
export type NewCircular = typeof circular.$inferInsert;
export type Note = typeof note.$inferSelect;
export type NewNote = typeof note.$inferInsert;
export type Assignment = typeof assignment.$inferSelect;
export type NewAssignment = typeof assignment.$inferInsert;
export type Submission = typeof submission.$inferSelect;
export type NewSubmission = typeof submission.$inferInsert;
export type FeeRecord = typeof feeRecord.$inferSelect;
export type NewFeeRecord = typeof feeRecord.$inferInsert;
export type AuditEvent = typeof auditEvent.$inferSelect;
export type NewAuditEvent = typeof auditEvent.$inferInsert;
export type RateLimitCounter = typeof rateLimitCounter.$inferSelect;
export type NewRateLimitCounter = typeof rateLimitCounter.$inferInsert;
