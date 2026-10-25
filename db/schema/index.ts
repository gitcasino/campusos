// Database schema placeholder - tables will be defined per spec.md requirements
// Core entities per spec.md section 9:
// users, sessions, students, faculty, courses, subjects,
// course_subjects / subject_offerings, faculty_subjects,
// timetable_entries, exam_entries, results, circulars,
// notes, assignments, submissions, fee_records, audit_events

import { pgTable, uuid, text, timestamp, boolean, integer, pgEnum, uniqueIndex } from 'drizzle-orm/pg-core';

// Enums
export const userRoleEnum = pgEnum('user_role', ['admin', 'faculty', 'student']);
export const enrollmentStatusEnum = pgEnum('enrollment_status', ['active', 'suspended', 'graduated', 'withdrawn', 'archived']);
export const employmentStatusEnum = pgEnum('employment_status', ['active', 'on_leave', 'terminated', 'retired']);
export const circularStateEnum = pgEnum('circular_state', ['draft', 'published', 'archived']);
export const publicationStateEnum = pgEnum('publication_state', ['draft', 'published', 'archived']);
export const submissionStatusEnum = pgEnum('submission_status', ['not_submitted', 'submitted', 'late', 'graded', 'returned']);
export const feeStatusEnum = pgEnum('fee_status', ['unpaid', 'partially_paid', 'paid', 'overdue']);
export const assessmentTypeEnum = pgEnum('assessment_type', ['exam', 'assignment', 'quiz', 'project', 'presentation']);

// Tables will be implemented in subsequent steps per spec.md
// This file establishes the foundation for Drizzle + PostgreSQL/Neon

export const schema = {
  // Placeholder - actual tables to be created during implementation
};