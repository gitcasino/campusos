// Repository tests for academic: courses (programs), subjects, offerings,
// faculty-subject assignments. The recording Neon HTTP client keeps real
// Drizzle in the loop so SQL, params, joins, and row mapping are asserted
// as production emits them (see recordingClient.ts).

import { describe, expect, it } from 'vitest';
import { ADVISORY_GLOBAL_NAMESPACE, FACULTY_SUBJECT_LOCK_KEY, OFFERING_LOCK_KEY } from '../db/offeringLock';
import { course, subject, subjectOffering } from '@campusos/db';
import type { AuditInput } from '../lib/audit';
import type { ListQuery } from '../lib/pagination';
import {
  countFacultySubjectTimetableEntries,
  countOfferingDependencies,
  deleteFacultySubject,
  deleteOffering,
  deleteOfferingAtomically,
  getCourseById,
  getFacultySubjectById,
  getOfferingById,
  getSubjectById,
  getUserEmailById,
  insertCourse,
  insertFacultySubject,
  insertOffering,
  insertSubject,
  listCourses,
  listFacultySubjects,
  listOfferings,
  listSubjects,
  subjectIdsForFaculty,
  subjectsForFaculty,
  updateCourse,
  updateSubject,
} from './academic';
import { countRow, createRecordingDb, oneRow, tableRow } from './recordingClient';

const page1: ListQuery = { page: 1, pageSize: 20 };
const page2: ListQuery = { page: 2, pageSize: 20 };
const isoDate = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const createdAt = new Date('2026-01-01T00:00:00.000Z');
const updatedAt = new Date('2026-02-01T00:00:00.000Z');

const courseRow = (overrides: Record<string, unknown> = {}) =>
  tableRow(course, {
    id: 'c1',
    code: 'CS',
    name: 'B.Tech CS',
    description: null,
    durationSemesters: 8,
    isActive: true,
    createdAt,
    updatedAt,
    ...overrides,
  });

describe('listCourses', () => {
  it('returns rows with total from the paired count query', async () => {
    const { db, queries } = createRecordingDb([[courseRow(), courseRow({ id: 'c2', code: 'EC' })], [countRow(12)]]);
    const result = await listCourses(db, page1);
    expect(result.rows).toHaveLength(2);
    expect(result.total).toBe(12);
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('from "course" order by "course"."code" asc limit $1');
    expect(queries[0].sql).not.toContain('offset');
    expect(queries[0].params).toEqual([20]);
    expect(queries[1].sql).toContain('select count(*) from "course"');
    expect(queries[1].params).toEqual([]);
  });

  it('applies the same isActive and search filters to both queries', async () => {
    const { db, queries } = createRecordingDb([[courseRow()], [countRow(1)]]);
    await listCourses(db, { ...page2, q: 'eng' }, { isActive: false });
    expect(queries[0].sql).toContain(
      'where ("course"."is_active" = $1 and ("course"."name" ilike $2 or "course"."code" ilike $3))'
    );
    expect(queries[0].sql).toContain('limit $4 offset $5');
    expect(queries[0].params).toEqual([false, '%eng%', '%eng%', 20, 20]);
    expect(queries[1].sql).toContain('where ("course"."is_active" = $1 and ("course"."name" ilike $2 or "course"."code" ilike $3))');
    expect(queries[1].params).toEqual([false, '%eng%', '%eng%']);
  });

  it('returns an empty page when nothing matches', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    const result = await listCourses(db, { ...page1, q: 'zzz' });
    expect(result).toEqual({ rows: [], total: 0 });
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('where ("course"."name" ilike $1 or "course"."code" ilike $2)');
    expect(queries[0].params).toEqual(['%zzz%', '%zzz%', 20]);
    expect(queries[1].sql).toContain('select count(*) from "course"');
    expect(queries[1].params).toEqual(['%zzz%', '%zzz%']);
  });
});

describe('getCourseById', () => {
  it('returns the course row', async () => {
    const { db, queries } = createRecordingDb([[courseRow()]]);
    await expect(getCourseById(db, 'c1')).resolves.toMatchObject({ id: 'c1', code: 'CS' });
    expect(queries[0].sql).toContain('where "course"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['c1', 1]);
  });

  it('returns null when the course does not exist', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(getCourseById(db, 'missing')).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('where "course"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['missing', 1]);
  });
});

describe('insertCourse', () => {
  it('inserts and returns the full course row', async () => {
    const { db, queries } = createRecordingDb([[courseRow()]]);
    const row = await insertCourse(db, { code: 'CS', name: 'B.Tech CS', durationSemesters: 8 });
    expect(row).toMatchObject({ id: 'c1', code: 'CS', durationSemesters: 8 });
    expect(queries[0].sql).toContain('insert into "course"');
    expect(queries[0].sql).toContain('returning "id", "code", "name"');
    expect(queries[0].params).toEqual(['CS', 'B.Tech CS', 8]);
  });
});

describe('updateCourse', () => {
  it('updates the given fields and returns the row', async () => {
    const { db, queries } = createRecordingDb([[courseRow({ name: 'B.Tech CSE' })]]);
    const row = await updateCourse(db, 'c1', { name: 'B.Tech CSE' });
    expect(row?.name).toBe('B.Tech CSE');
    expect(queries[0].sql).toContain('update "course" set "name" = $1, "updated_at" = $2 where "course"."id" = $3');
    expect(queries[0].params[0]).toBe('B.Tech CSE');
    expect(String(queries[0].params[1])).toMatch(isoDate);
    expect(queries[0].params[2]).toBe('c1');
  });

  it('returns null when the update matches no course', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(updateCourse(db, 'missing', { name: 'X' })).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('update "course" set "name" = $1, "updated_at" = $2 where "course"."id" = $3');
    expect(queries[0].params[0]).toBe('X');
    expect(String(queries[0].params[1])).toMatch(isoDate);
    expect(queries[0].params[2]).toBe('missing');
  });
});

describe('listSubjects', () => {
  it('filters by isActive and search across rows and count', async () => {
    const subjectRow = tableRow(subject, {
      id: 's1',
      code: 'CS101',
      name: 'Intro',
      description: null,
      isActive: true,
      createdAt,
      updatedAt,
    });
    const { db, queries } = createRecordingDb([[subjectRow], [countRow(3)]]);
    const result = await listSubjects(db, { ...page1, q: 'chem' }, { isActive: true });
    expect(result.rows).toEqual([expect.objectContaining({ id: 's1', code: 'CS101' })]);
    expect(result.total).toBe(3);
    expect(queries[0].sql).toContain('from "subject"');
    expect(queries[0].sql).toContain('order by "subject"."code" asc');
    expect(queries[0].sql).toContain('where ("subject"."is_active" = $1 and ("subject"."name" ilike $2 or "subject"."code" ilike $3))');
    expect(queries[0].params).toEqual([true, '%chem%', '%chem%', 20]);
    expect(queries[1].sql).toContain('select count(*) from "subject"');
    expect(queries[1].params).toEqual([true, '%chem%', '%chem%']);
  });

  it('lists unfiltered subjects on page one', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    const result = await listSubjects(db, page1);
    expect(result).toEqual({ rows: [], total: 0 });
    expect(queries[0].sql).not.toContain('where');
    expect(queries[0].params).toEqual([20]);
  });
});

describe('getSubjectById', () => {
  it('returns the subject row', async () => {
    const { db, queries } = createRecordingDb([
      [tableRow(subject, { id: 's1', code: 'CS101', name: 'Intro', description: null, isActive: true, createdAt, updatedAt })],
    ]);
    await expect(getSubjectById(db, 's1')).resolves.toMatchObject({ id: 's1' });
    expect(queries[0].params).toEqual(['s1', 1]);
  });

  it('returns null when the subject does not exist', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(getSubjectById(db, 'missing')).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('where "subject"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['missing', 1]);
  });
});

describe('insertSubject', () => {
  it('inserts and returns the full subject row', async () => {
    const { db, queries } = createRecordingDb([
      [tableRow(subject, { id: 's1', code: 'CS101', name: 'Intro', description: null, isActive: true, createdAt, updatedAt })],
    ]);
    const row = await insertSubject(db, { code: 'CS101', name: 'Intro' });
    expect(row).toMatchObject({ id: 's1', code: 'CS101' });
    expect(queries[0].sql).toContain('insert into "subject"');
    expect(queries[0].params).toEqual(['CS101', 'Intro']);
  });
});

describe('updateSubject', () => {
  it('updates the given fields and returns the row', async () => {
    const { db, queries } = createRecordingDb([
      [tableRow(subject, { id: 's1', code: 'CS101', name: 'Intro II', description: null, isActive: false, createdAt, updatedAt })],
    ]);
    const row = await updateSubject(db, 's1', { name: 'Intro II', isActive: false });
    expect(row).toMatchObject({ name: 'Intro II', isActive: false });
    expect(queries[0].sql).toContain(
      'update "subject" set "name" = $1, "is_active" = $2, "updated_at" = $3 where "subject"."id" = $4'
    );
    expect(queries[0].params.slice(0, 2)).toEqual(['Intro II', false]);
    expect(queries[0].params[3]).toBe('s1');
  });

  it('returns null when the update matches no subject', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(updateSubject(db, 'missing', { name: 'X' })).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('update "subject" set "name" = $1, "updated_at" = $2 where "subject"."id" = $3');
    expect(queries[0].params[0]).toBe('X');
    expect(String(queries[0].params[1])).toMatch(isoDate);
    expect(queries[0].params[2]).toBe('missing');
  });
});

describe('listOfferings', () => {
  const offeringRow = oneRow('o1', 'c1', 'CS', 'B.Tech CS', 's1', 'CS101', 'Intro', 3, true, 4);

  it('joins course and subject with filters and pagination', async () => {
    const { db, queries } = createRecordingDb([[offeringRow], [countRow(5)]]);
    const result = await listOfferings(db, page2, { courseId: 'c1', semester: 3 });
    expect(result.rows).toEqual([
      {
        id: 'o1',
        courseId: 'c1',
        courseCode: 'CS',
        courseName: 'B.Tech CS',
        subjectId: 's1',
        subjectCode: 'CS101',
        subjectName: 'Intro',
        semester: 3,
        isRequired: true,
        credits: 4,
      },
    ]);
    expect(result.total).toBe(5);
    expect(queries[0].sql).toContain('inner join "course" on "course"."id" = "subject_offering"."course_id"');
    expect(queries[0].sql).toContain('inner join "subject" on "subject"."id" = "subject_offering"."subject_id"');
    expect(queries[0].sql).toContain(
      'where ("subject_offering"."course_id" = $1 and "subject_offering"."semester" = $2)'
    );
    expect(queries[0].sql).toContain(
      'order by "course"."code" asc, "subject_offering"."semester" asc, "subject"."code" asc limit $3 offset $4'
    );
    expect(queries[0].params).toEqual(['c1', 3, 20, 20]);
  });

  it('counts without the joins while rows query with them', async () => {
    const { db, queries } = createRecordingDb([[offeringRow], [countRow(5)]]);
    await listOfferings(db, page1, { subjectId: 's1' });
    expect(queries[0].sql).toContain('join');
    expect(queries[1].sql).toContain('select count(*) from "subject_offering"');
    expect(queries[1].sql).not.toContain('join');
    expect(queries[1].params).toEqual(['s1']);
    expect(queries[0].params).toEqual(['s1', 20]);
  });

  it('returns an empty page when no offerings match', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    const result = await listOfferings(db, page1, { semester: 9 });
    expect(result).toEqual({ rows: [], total: 0 });
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('where "subject_offering"."semester" = $1');
    expect(queries[0].params).toEqual([9, 20]);
    expect(queries[1].sql).toContain('select count(*) from "subject_offering"');
    expect(queries[1].sql).not.toContain('join');
    expect(queries[1].params).toEqual([9]);
  });
});

describe('getOfferingById', () => {
  it('returns the nested offering row', async () => {
    const { db, queries } = createRecordingDb([
      [tableRow(subjectOffering, { id: 'o1', courseId: 'c1', subjectId: 's1', semester: 3, isRequired: true, credits: 4, createdAt, updatedAt })],
    ]);
    const row = await getOfferingById(db, 'o1');
    expect(row).toEqual({
      id: 'o1',
      courseId: 'c1',
      subjectId: 's1',
      semester: 3,
      isRequired: true,
      credits: 4,
      createdAt,
      updatedAt,
    });
    expect(queries[0].sql).toContain('where "subject_offering"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['o1', 1]);
  });

  it('returns null when the offering does not exist', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(getOfferingById(db, 'missing')).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('where "subject_offering"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['missing', 1]);
  });
});

describe('insertOffering', () => {
  it('inserts and returns the full offering row', async () => {
    const { db, queries } = createRecordingDb([
      [tableRow(subjectOffering, { id: 'o1', courseId: 'c1', subjectId: 's1', semester: 3, isRequired: true, credits: null, createdAt, updatedAt })],
    ]);
    const row = await insertOffering(db, { courseId: 'c1', subjectId: 's1', semester: 3 });
    expect(row).toMatchObject({ id: 'o1', semester: 3 });
    expect(queries[0].sql).toContain('insert into "subject_offering"');
    expect(queries[0].params).toEqual(['c1', 's1', 3]);
  });
});

describe('deleteOffering', () => {
  it('emits only the delete statement', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await deleteOffering(db, 'o1');
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('delete from "subject_offering" where "subject_offering"."id" = $1');
    expect(queries[0].params).toEqual(['o1']);
  });
});

describe('countOfferingDependencies', () => {
  it('counts every dependent record kind for the offering tuple', async () => {
    const { db, queries } = createRecordingDb([[oneRow('1', '2', '3', '4', '5', '6')]]);

    const counts = await countOfferingDependencies(db, { courseId: 'c1', subjectId: 's1', semester: 3 });

    expect(counts).toEqual({
      notes: 1,
      assignments: 2,
      submissions: 3,
      timetableEntries: 4,
      examEntries: 5,
      results: 6,
    });
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('from "note" as dependent_note');
    expect(queries[0].sql).toContain('from "assignment" as dependent_assignment');
    expect(queries[0].sql).toContain('from "submission" as dependent_submission');
    expect(queries[0].sql).toContain('from "timetable_entry" as dependent_timetable');
    expect(queries[0].sql).toContain('from "exam_entry" as dependent_exam');
    expect(queries[0].sql).toContain('from "result" as dependent_result');
  });
});

describe('deleteOfferingAtomically', () => {
  it('takes the shared offering lock and deletes only when no dependent exists', async () => {
    const { db, queries } = createRecordingDb([[], [oneRow('o1')]]);

    await expect(deleteOfferingAtomically(db, 'o1')).resolves.toBe(true);

    expect(queries).toHaveLength(2);
    expect(queries[0].params).toEqual([ADVISORY_GLOBAL_NAMESPACE, OFFERING_LOCK_KEY]);
    expect(queries[1].sql).toContain('delete from "subject_offering" as target');
    expect(queries[1].sql).toContain('exists (select 1 from "note"');
    expect(queries[1].sql).toContain('from "exam_entry"');
    expect(queries[1].sql).toContain('from "result"');
    expect(queries[1].params).toContain('o1');
  });

  it('returns false when the guarded delete matches no row', async () => {
    const { db } = createRecordingDb([[], []]);

    await expect(deleteOfferingAtomically(db, 'o1')).resolves.toBe(false);
  });
});

describe('listFacultySubjects', () => {
  const fsRow = oneRow('fs1', 'fa1', 'Ada Lovelace', 'STAFF-9', 's1', 'CS101', 'Intro', createdAt);

  it('joins faculty and subject and computes the display name', async () => {
    const { db, queries } = createRecordingDb([[fsRow], [countRow(4)]]);
    const result = await listFacultySubjects(db, page1, { facultyId: 'fa1', subjectId: 's1' });
    expect(result.rows).toEqual([
      {
        id: 'fs1',
        facultyId: 'fa1',
        facultyName: 'Ada Lovelace',
        staffId: 'STAFF-9',
        subjectId: 's1',
        subjectCode: 'CS101',
        subjectName: 'Intro',
        createdAt,
      },
    ]);
    expect(result.total).toBe(4);
    expect(queries[0].sql).toContain(`"faculty"."first_name" || ' ' || "faculty"."last_name"`);
    expect(queries[0].sql).toContain(
      'where ("faculty_subject"."faculty_id" = $1 and "faculty_subject"."subject_id" = $2)'
    );
    expect(queries[0].sql).toContain('order by "subject"."code" asc limit $3');
    expect(queries[0].params).toEqual(['fa1', 's1', 20]);
  });

  it('counts from faculty_subject without the joins', async () => {
    const { db, queries } = createRecordingDb([[fsRow], [countRow(1)]]);
    await listFacultySubjects(db, page1, { subjectId: 's1' });
    expect(queries[1].sql).toContain('select count(*) from "faculty_subject"');
    expect(queries[1].sql).not.toContain('join');
    expect(queries[1].params).toEqual(['s1']);
    expect(queries[0].params).toEqual(['s1', 20]);
  });

  it('returns an empty page when nothing matches', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    const result = await listFacultySubjects(db, page1, { facultyId: 'none' });
    expect(result).toEqual({ rows: [], total: 0 });
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('where "faculty_subject"."faculty_id" = $1');
    expect(queries[0].params).toEqual(['none', 20]);
    expect(queries[1].sql).toContain('select count(*) from "faculty_subject"');
    expect(queries[1].sql).not.toContain('join');
    expect(queries[1].params).toEqual(['none']);
  });
});

describe('insertFacultySubject', () => {
  it('inserts and returns the assignment row', async () => {
    const { db, queries } = createRecordingDb([[oneRow('fs1', 'fa1', 's1', createdAt)]]);
    const row = await insertFacultySubject(db, { facultyId: 'fa1', subjectId: 's1' });
    expect(row).toMatchObject({ id: 'fs1', facultyId: 'fa1', subjectId: 's1' });
    expect(queries[0].sql).toContain('insert into "faculty_subject"');
    expect(queries[0].params).toEqual(['fa1', 's1']);
  });
});

describe('getFacultySubjectById', () => {
  it('returns the assignment row', async () => {
    const { db, queries } = createRecordingDb([[oneRow('fs1', 'fa1', 's1', createdAt)]]);

    await expect(getFacultySubjectById(db, 'fs1')).resolves.toMatchObject({
      id: 'fs1',
      facultyId: 'fa1',
      subjectId: 's1',
    });
    expect(queries[0].sql).toContain('from "faculty_subject" where "faculty_subject"."id" = $1');
  });
});

describe('countFacultySubjectTimetableEntries', () => {
  it('counts timetable entries for the faculty/subject pair', async () => {
    const { db, queries } = createRecordingDb([[countRow(3)]]);

    await expect(countFacultySubjectTimetableEntries(db, 'fs1')).resolves.toBe(3);
    expect(queries[0].sql).toContain('count(*)::text');
    expect(queries[0].params).toEqual(['fs1']);
  });
});

describe('deleteFacultySubject', () => {
  it('guards the delete under the offering and faculty-subject locks', async () => {
    const { db, queries } = createRecordingDb([[], [], [oneRow('fs1')]]);

    await expect(deleteFacultySubject(db, 'fs1')).resolves.toBe(true);
    expect(queries).toHaveLength(3);
    expect(queries[0].params).toEqual([ADVISORY_GLOBAL_NAMESPACE, OFFERING_LOCK_KEY]);
    expect(queries[1].params).toEqual([ADVISORY_GLOBAL_NAMESPACE, FACULTY_SUBJECT_LOCK_KEY]);
    expect(queries[2].sql).toContain('delete from "faculty_subject" as target');
    expect(queries[2].sql).toContain('"timetable_entry" as dependent_entry');
  });
});

describe('subjectIdsForFaculty', () => {
  it('maps rows to subject ids', async () => {
    const { db, queries } = createRecordingDb([[oneRow('s1'), oneRow('s2')]]);
    await expect(subjectIdsForFaculty(db, 'fa1')).resolves.toEqual(['s1', 's2']);
    expect(queries[0].sql).toContain('select "subject_id" from "faculty_subject"');
    expect(queries[0].sql).toContain('where "faculty_subject"."faculty_id" = $1');
    expect(queries[0].params).toEqual(['fa1']);
  });

  it('returns an empty array when the faculty has no assignments', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(subjectIdsForFaculty(db, 'fa1')).resolves.toEqual([]);
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('select "subject_id" from "faculty_subject"');
    expect(queries[0].sql).toContain('where "faculty_subject"."faculty_id" = $1');
    expect(queries[0].params).toEqual(['fa1']);
  });
});

describe('subjectsForFaculty', () => {
  it('returns assigned subjects ordered by code', async () => {
    const { db, queries } = createRecordingDb([[oneRow('s1', 'CS101', 'Intro'), oneRow('s2', 'MA101', 'Maths')]]);
    const rows = await subjectsForFaculty(db, 'fa1');
    expect(rows).toEqual([
      { subjectId: 's1', subjectCode: 'CS101', subjectName: 'Intro' },
      { subjectId: 's2', subjectCode: 'MA101', subjectName: 'Maths' },
    ]);
    expect(queries[0].sql).toContain('inner join "subject" on "subject"."id" = "faculty_subject"."subject_id"');
    expect(queries[0].sql).toContain('order by "subject"."code" asc');
    expect(queries[0].params).toEqual(['fa1']);
  });

  it('returns an empty array when nothing is assigned', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(subjectsForFaculty(db, 'fa1')).resolves.toEqual([]);
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('inner join "subject" on "subject"."id" = "faculty_subject"."subject_id"');
    expect(queries[0].sql).toContain('order by "subject"."code" asc');
    expect(queries[0].params).toEqual(['fa1']);
  });
});

describe('getUserEmailById', () => {
  it('returns the email for the user', async () => {
    const { db, queries } = createRecordingDb([[oneRow('ada@example.com')]]);
    await expect(getUserEmailById(db, 'u1')).resolves.toBe('ada@example.com');
    expect(queries[0].sql).toContain('select "email" from "user" where "user"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['u1', 1]);
  });

  it('returns null when the user does not exist', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(getUserEmailById(db, 'missing')).resolves.toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('select "email" from "user" where "user"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['missing', 1]);
  });
});

describe('audited atomic writes', () => {
  function audit(action: string, resourceType: string, resourceId: string): AuditInput {
    return {
      actorUserId: 'user-1',
      action,
      resourceType,
      resourceId,
      requestId: 'req-1',
      outcome: 'success',
    };
  }

  it('appends an exists-guarded audit insert to a course insert', async () => {
    const { db, queries } = createRecordingDb([[courseRow({ id: 'c1' })], []]);

    const row = await insertCourse(db, {
      id: 'c1',
      code: 'CS',
      name: 'B.Tech CS',
      durationSemesters: 8,
    }, audit('course.created', 'course', 'c1'));

    expect(row).toMatchObject({ id: 'c1', code: 'CS' });
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('insert into "course"');
    expect(queries[1].sql).toContain('insert into "audit_event"');
    expect(queries[1].sql).toContain('where exists (select 1 from "course" where "course"."id" = $');
    expect(queries[1].sql).toContain('on conflict ("id") do nothing');
  });

  it('appends an exists-guarded audit insert to a subject update', async () => {
    const { db, queries } = createRecordingDb([
      [tableRow(subject, { id: 's1', code: 'CS101', name: 'Renamed', description: null, isActive: true, createdAt, updatedAt })],
      [],
    ]);

    const row = await updateSubject(db, 's1', { name: 'Renamed' }, audit('subject.updated', 'subject', 's1'));

    expect(row).toMatchObject({ id: 's1', name: 'Renamed' });
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain('update "subject"');
    expect(queries[1].sql).toContain('where exists (select 1 from "subject" where "subject"."id" = $');
  });

  it('appends a not-exists-guarded audit insert after the offering delete', async () => {
    const { db, queries } = createRecordingDb([[], [oneRow('o1')], []]);

    await expect(deleteOfferingAtomically(db, 'o1', audit('offering.deleted', 'subject_offering', 'o1'))).resolves.toBe(true);

    expect(queries).toHaveLength(3);
    expect(queries[1].sql).toContain('delete from "subject_offering" as target');
    expect(queries[2].sql).toContain('insert into "audit_event"');
    expect(queries[2].sql).toContain('where not exists (select 1 from "subject_offering" where "subject_offering"."id" = $');
  });

  it('appends a not-exists-guarded audit insert after the faculty-subject delete', async () => {
    const { db, queries } = createRecordingDb([[], [], [oneRow('fs1')], []]);

    await expect(deleteFacultySubject(db, 'fs1', audit('faculty_subject.deleted', 'faculty_subject', 'fs1'))).resolves.toBe(true);

    expect(queries).toHaveLength(4);
    expect(queries[2].sql).toContain('delete from "faculty_subject" as target');
    expect(queries[3].sql).toContain('where not exists (select 1 from "faculty_subject" where "faculty_subject"."id" = $');
  });

  it('propagates an audit statement failure instead of returning the inserted row', async () => {
    const failure = new Error('audit insert failed');
    const { db } = createRecordingDb([[courseRow({ id: 'c1' })], failure]);

    await expect(insertCourse(db, {
      id: 'c1',
      code: 'CS',
      name: 'B.Tech CS',
      durationSemesters: 8,
    }, audit('course.created', 'course', 'c1'))).rejects.toBe(failure);
  });
});
