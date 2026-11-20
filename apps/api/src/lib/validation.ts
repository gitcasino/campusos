// Shared request-validation primitives (spec.md §6.2).
//
// The route modules and the service layer enforce the same domain rules —
// identifier shape, semester bounds, name/email/phone limits. When both
// layers spell a rule out with their own literals the two copies drift
// apart, so every shared rule is defined once here and referenced by both
// layers. The values are unchanged: they are the literals the routes and
// services used before.

import { z } from 'zod';

/** Identifier of a resource row (path parameter). */
export const uuidSchema = z.string().uuid('Invalid id');

/**
 * Identifier of a referenced resource row (request body). The default zod
 * message is kept here: it is the message the people routes have always
 * returned for a malformed body reference.
 */
export const uuidReferenceSchema = z.string().uuid();

/** Publication state of learning content (spec.md §5.8/§5.9). */
export const publicationStateSchema = z.enum(['draft', 'published', 'archived']);

/** Weekday of a timetable entry (spec.md §5.5). */
export const weekdaySchema = z.enum([
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
]);

/** Lowest accepted semester number. */
export const SEMESTER_MIN = 1;
/** Highest accepted semester number. */
export const SEMESTER_MAX = 20;

/** Semester of a program, subject offering, timetable entry or exam. */
export const semesterSchema = z.number().int().min(SEMESTER_MIN).max(SEMESTER_MAX);

/** Lowest accepted program duration in semesters. */
export const DURATION_SEMESTERS_MIN = 1;
/** Highest accepted program duration in semesters. */
export const DURATION_SEMESTERS_MAX = 20;

/** Duration of a program in semesters. */
export const durationSemestersSchema = z
  .number()
  .int()
  .min(DURATION_SEMESTERS_MIN)
  .max(DURATION_SEMESTERS_MAX);

/** First or last name of a person. */
export const nameSchema = z.string().min(1).max(100);

/** Email address of a person or account. */
export const emailSchema = z.string().email();

/** Optional phone number. */
export const phoneSchema = z.string().max(32).optional();
