// Repository tests: timetable and exam entries (list/find/CRUD).
//
// Product findings captured as current (not necessarily correct) behavior:
// 1. findTimetableConflicts' comment claims room conflicts, but the SQL has no
//    room condition (cohort OR faculty overlap only).
// 2. excludeId is applied client-side AFTER limit(10), so an excluded row still
//    consumes a limit slot and is never pushed into the SQL.

import { describe, expect, it } from 'vitest';
import { examEntry, timetableEntry } from '@campusos/db';
import { createRecordingDb, countRow, tableRow } from './recordingClient';
import {
  deleteExamEntry,
  deleteTimetableEntry,
  findExamConflicts,
  findTimetableConflicts,
  getExamEntryById,
  getTimetableEntryById,
  insertExamEntry,
  insertTimetableEntry,
  listExamEntries,
  listTimetableEntries,
  updateExamEntry,
  updateTimetableEntry,
} from './schedule';

const page1 = { page: 1, pageSize: 20 };

function timetableCells(overrides: Partial<Record<string, unknown>> = {}) {
  return tableRow(timetableEntry, {
    id: 'tt1',
    courseId: 'c1',
    semester: 3,
    subjectId: 's1',
    facultyId: 'fa1',
    weekday: 'monday',
    startTime: '09:00',
    endTime: '10:00',
    room: 'R1',
    academicTerm: '2026S',
    section: 'A',
    ...overrides,
  });
}

function examCells(overrides: Partial<Record<string, unknown>> = {}) {
  return tableRow(examEntry, {
    id: 'e1',
    courseId: 'c1',
    semester: 3,
    subjectId: 's1',
    examDate: '2026-05-01',
    startTime: '09:00',
    endTime: '11:00',
    venue: 'Hall A',
    academicTerm: '2026S',
    publicationState: 'draft',
    ...overrides,
  });
}

describe('listTimetableEntries', () => {
  it('maps joined rows, keeps the nested entry, and counts without joins', async () => {
    const { db, queries } = createRecordingDb([
      [[...timetableCells(), 'CS101', 'Intro to CS', 'CS101', 'Intro to CS', 'Ada Lovelace']],
      [countRow(7)],
    ]);
    const page = await listTimetableEntries(db, page1);

    expect(page.total).toBe(7);
    expect(page.rows).toHaveLength(1);
    const row = page.rows[0];
    expect(row.entry).toMatchObject({
      id: 'tt1',
      courseId: 'c1',
      semester: 3,
      weekday: 'monday',
      startTime: '09:00',
      room: 'R1',
      academicTerm: '2026S',
    });
    expect(row.courseCode).toBe('CS101');
    expect(row.courseName).toBe('Intro to CS');
    expect(row.subjectCode).toBe('CS101');
    expect(row.subjectName).toBe('Intro to CS');
    expect(row.facultyName).toBe('Ada Lovelace');

    // Row query joins three tables; the count query must not.
    expect(queries[0].sql).toContain('inner join "course"');
    expect(queries[0].sql).toContain('inner join "subject"');
    expect(queries[0].sql).toContain('inner join "faculty"');
    expect(queries[0].sql).toContain(
      'order by "timetable_entry"."weekday" asc, "timetable_entry"."start_time" asc limit $1'
    );
    expect(queries[0].params).toEqual([20]);
    expect(queries[1].sql).toBe(
      'select count(*) from "timetable_entry"'
    );
    expect(queries[1].params).toEqual([]);
  });

  it('applies filters including the weekday text cast and page offset', async () => {
    const { db, queries } = createRecordingDb([
      [],
      [countRow(0)],
    ]);
    const page = await listTimetableEntries(
      db,
      { page: 2, pageSize: 10 },
      {
        courseId: 'c1',
        semester: 3,
        facultyId: 'fa1',
        subjectId: 's1',
        academicTerm: '2026S',
        weekday: 'monday',
      }
    );

    expect(page).toEqual({ rows: [], total: 0 });
    expect(queries[0].sql).toContain(
      'where ("timetable_entry"."course_id" = $1 and "timetable_entry"."semester" = $2 and "timetable_entry"."faculty_id" = $3 and "timetable_entry"."subject_id" = $4 and "timetable_entry"."academic_term" = $5 and "timetable_entry"."weekday"::text = $6)'
    );
    expect(queries[0].sql).toContain('limit $7 offset $8');
    expect(queries[0].params).toEqual(['c1', 3, 'fa1', 's1', '2026S', 'monday', 10, 10]);
    expect(queries[1].params).toEqual(['c1', 3, 'fa1', 's1', '2026S', 'monday']);
  });

  it('returns an empty page when the fixture has no rows', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    const page = await listTimetableEntries(db, page1);
    expect(page).toEqual({ rows: [], total: 0 });
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain(
      'order by "timetable_entry"."weekday" asc, "timetable_entry"."start_time" asc limit $1'
    );
    expect(queries[0].params).toEqual([20]);
    expect(queries[1].sql).toBe('select count(*) from "timetable_entry"');
    expect(queries[1].params).toEqual([]);
  });
});

describe('findTimetableConflicts', () => {
  it('queries cohort OR faculty overlap with reversed time bounds and limit 10', async () => {
    const { db, queries } = createRecordingDb([[['tt2', 'c1', 3]]]);
    const rows = await findTimetableConflicts(db, {
      courseId: 'c1',
      semester: 3,
      facultyId: 'fa1',
      weekday: 'monday',
      startTime: '09:00',
      endTime: '10:00',
      academicTerm: '2026S',
    });

    expect(rows).toEqual([{ id: 'tt2', courseId: 'c1', semester: 3 }]);
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain(
      'where ((("timetable_entry"."course_id" = $1 and "timetable_entry"."semester" = $2 and "timetable_entry"."weekday"::text = $3 and "timetable_entry"."academic_term" = $4 and "timetable_entry"."start_time" < $5 and "timetable_entry"."end_time" > $6)) OR (("timetable_entry"."faculty_id" = $7 and "timetable_entry"."weekday"::text = $8 and "timetable_entry"."academic_term" = $9 and "timetable_entry"."start_time" < $10 and "timetable_entry"."end_time" > $11))) limit $12'
    );
    expect(queries[0].params).toEqual([
      'c1', 3, 'monday', '2026S', '10:00', '09:00',
      'fa1', 'monday', '2026S', '10:00', '09:00',
      10,
    ]);
    // Product finding 1: no room condition despite the doc comment.
    expect(queries[0].sql).not.toContain('room');
  });

  it('filters excludeId client-side without pushing it into the SQL', async () => {
    const { db, queries } = createRecordingDb([[['tt1', 'c1', 3]]]);
    const rows = await findTimetableConflicts(db, {
      courseId: 'c1',
      semester: 3,
      facultyId: 'fa1',
      weekday: 'monday',
      startTime: '09:00',
      endTime: '10:00',
      academicTerm: '2026S',
      excludeId: 'tt1',
    });

    // Product finding 2: the row is dropped after the query, not in SQL.
    expect(rows).toEqual([]);
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).not.toContain('tt1');
    expect(queries[0].params).not.toContain('tt1');
    expect(queries[0].sql).toContain('limit $12');
  });

  it('returns all rows when no excludeId is given', async () => {
    const { db, queries } = createRecordingDb([[['tt1', 'c1', 3], ['tt2', 'c1', 3]]]);
    const rows = await findTimetableConflicts(db, {
      courseId: 'c1',
      semester: 3,
      facultyId: 'fa1',
      weekday: 'monday',
      startTime: '09:00',
      endTime: '10:00',
      academicTerm: '2026S',
    });
    expect(rows.map((r) => r.id)).toEqual(['tt1', 'tt2']);
    expect(queries).toHaveLength(1);
  });
});

describe('getTimetableEntryById', () => {
  it('returns the full entry for one row', async () => {
    const { db, queries } = createRecordingDb([[timetableCells()]]);
    const entry = await getTimetableEntryById(db, 'tt1');
    expect(entry).toMatchObject({ id: 'tt1', courseId: 'c1', room: 'R1', section: 'A' });
    expect(queries[0].sql).toContain('from "timetable_entry" where "timetable_entry"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['tt1', 1]);
  });

  it('returns null when nothing matches', async () => {
    const { db, queries } = createRecordingDb([[]]);
    expect(await getTimetableEntryById(db, 'missing')).toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('from "timetable_entry" where "timetable_entry"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['missing', 1]);
  });
});

describe('insertTimetableEntry', () => {
  it('binds values in schema order and returns the inserted row', async () => {
    const { db, queries } = createRecordingDb([[timetableCells()]]);
    const row = await insertTimetableEntry(db, {
      courseId: 'c1',
      semester: 3,
      subjectId: 's1',
      facultyId: 'fa1',
      weekday: 'monday',
      startTime: '09:00',
      endTime: '10:00',
      room: 'R1',
      academicTerm: '2026S',
      section: 'A',
    });
    expect(row?.id).toBe('tt1');
    expect(queries[0].sql).toContain('insert into "timetable_entry"');
    expect(queries[0].sql).toContain('values (default, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, default, default)');
    expect(queries[0].params).toEqual(['c1', 3, 's1', 'fa1', 'monday', '09:00', '10:00', 'R1', '2026S', 'A']);
  });
});

describe('updateTimetableEntry', () => {
  it('orders the patch by schema position and appends updated_at', async () => {
    const { db, queries } = createRecordingDb([[timetableCells({ room: 'R2', startTime: '10:00', endTime: '11:00' })]]);
    const row = await updateTimetableEntry(db, 'tt1', {
      room: 'R2',
      startTime: '10:00',
      endTime: '11:00',
    });
    expect(row?.room).toBe('R2');
    // Patch object order (room first) is reordered to schema order.
    expect(queries[0].sql).toContain(
      'set "start_time" = $1, "end_time" = $2, "room" = $3, "updated_at" = $4 where "timetable_entry"."id" = $5'
    );
    expect(queries[0].params[0]).toBe('10:00');
    expect(queries[0].params[1]).toBe('11:00');
    expect(queries[0].params[2]).toBe('R2');
    expect(queries[0].params[3]).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(queries[0].params[4]).toBe('tt1');
  });

  it('returns null when the update misses', async () => {
    const { db, queries } = createRecordingDb([[]]);
    expect(await updateTimetableEntry(db, 'missing', { room: 'R9' })).toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain(
      'set "room" = $1, "updated_at" = $2 where "timetable_entry"."id" = $3'
    );
    expect(queries[0].params[0]).toBe('R9');
    expect(queries[0].params[2]).toBe('missing');
  });
});

describe('deleteTimetableEntry', () => {
  it('emits the delete with the id parameter', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(deleteTimetableEntry(db, 'tt1')).resolves.toBeUndefined();
    expect(queries[0].sql).toContain('delete from "timetable_entry" where "timetable_entry"."id" = $1');
    expect(queries[0].params).toEqual(['tt1']);
  });
});

describe('listExamEntries', () => {
  it('maps joined rows and counts without joins', async () => {
    const { db, queries } = createRecordingDb([
      [[...examCells(), 'CS101', 'CS101', 'Intro to CS']],
      [countRow(4)],
    ]);
    const page = await listExamEntries(db, page1, { publicationState: 'published' });

    expect(page.total).toBe(4);
    expect(page.rows[0].entry).toMatchObject({
      id: 'e1',
      examDate: '2026-05-01',
      venue: 'Hall A',
      publicationState: 'draft',
    });
    expect(page.rows[0].courseCode).toBe('CS101');
    expect(page.rows[0].subjectCode).toBe('CS101');
    expect(page.rows[0].subjectName).toBe('Intro to CS');

    expect(queries[0].sql).toContain('inner join "course"');
    expect(queries[0].sql).toContain('inner join "subject"');
    expect(queries[0].sql).toContain('where "exam_entry"."publication_state" = $1');
    expect(queries[0].sql).toContain(
      'order by "exam_entry"."exam_date" asc, "exam_entry"."start_time" asc limit $2'
    );
    expect(queries[0].params).toEqual(['published', 20]);
    expect(queries[1].sql).toBe('select count(*) from "exam_entry" where "exam_entry"."publication_state" = $1');
    expect(queries[1].params).toEqual(['published']);
  });

  it('filters by course and semester with page offset', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    const page = await listExamEntries(db, { page: 2, pageSize: 5 }, { courseId: 'c1', semester: 3 });
    expect(page).toEqual({ rows: [], total: 0 });
    expect(queries[0].sql).toContain(
      'where ("exam_entry"."course_id" = $1 and "exam_entry"."semester" = $2)'
    );
    expect(queries[0].sql).toContain('limit $3 offset $4');
    expect(queries[0].params).toEqual(['c1', 3, 5, 5]);
    expect(queries[1].params).toEqual(['c1', 3]);
  });

  it('returns an empty page when nothing matches', async () => {
    const { db, queries } = createRecordingDb([[], [countRow(0)]]);
    expect(await listExamEntries(db, page1)).toEqual({ rows: [], total: 0 });
    expect(queries).toHaveLength(2);
    expect(queries[0].sql).toContain(
      'order by "exam_entry"."exam_date" asc, "exam_entry"."start_time" asc limit $1'
    );
    expect(queries[0].params).toEqual([20]);
    expect(queries[1].sql).toBe('select count(*) from "exam_entry"');
    expect(queries[1].params).toEqual([]);
  });
});

describe('findExamConflicts', () => {
  it('queries cohort overlap on the exam date with limit 10', async () => {
    const { db, queries } = createRecordingDb([[['e2']]]);
    const rows = await findExamConflicts(db, {
      courseId: 'c1',
      semester: 3,
      examDate: '2026-05-01',
      startTime: '09:00',
      endTime: '11:00',
      academicTerm: '2026S',
    });

    expect(rows).toEqual([{ id: 'e2' }]);
    expect(queries[0].sql).toContain(
      'where ("exam_entry"."course_id" = $1 and "exam_entry"."semester" = $2 and "exam_entry"."exam_date" = $3 and "exam_entry"."academic_term" = $4 and "exam_entry"."start_time" < $5 and "exam_entry"."end_time" > $6) limit $7'
    );
    expect(queries[0].params).toEqual(['c1', 3, '2026-05-01', '2026S', '11:00', '09:00', 10]);
  });

  it('filters excludeId client-side without touching the SQL', async () => {
    const { db, queries } = createRecordingDb([[['e1']]]);
    const rows = await findExamConflicts(db, {
      courseId: 'c1',
      semester: 3,
      examDate: '2026-05-01',
      startTime: '09:00',
      endTime: '11:00',
      academicTerm: '2026S',
      excludeId: 'e1',
    });
    expect(rows).toEqual([]);
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).not.toContain('e1');
    expect(queries[0].params).not.toContain('e1');
  });

  it('returns all rows when no excludeId is given', async () => {
    const { db, queries } = createRecordingDb([[['e1'], ['e2']]]);
    const rows = await findExamConflicts(db, {
      courseId: 'c1',
      semester: 3,
      examDate: '2026-05-01',
      startTime: '09:00',
      endTime: '11:00',
      academicTerm: '2026S',
    });
    expect(rows.map((r) => r.id)).toEqual(['e1', 'e2']);
    expect(queries).toHaveLength(1);
  });
});

describe('getExamEntryById', () => {
  it('returns the full entry for one row', async () => {
    const { db, queries } = createRecordingDb([[examCells()]]);
    const entry = await getExamEntryById(db, 'e1');
    expect(entry).toMatchObject({ id: 'e1', examDate: '2026-05-01', venue: 'Hall A' });
    expect(queries[0].sql).toContain('from "exam_entry" where "exam_entry"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['e1', 1]);
  });

  it('returns null when nothing matches', async () => {
    const { db, queries } = createRecordingDb([[]]);
    expect(await getExamEntryById(db, 'missing')).toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('from "exam_entry" where "exam_entry"."id" = $1 limit $2');
    expect(queries[0].params).toEqual(['missing', 1]);
  });
});

describe('insertExamEntry', () => {
  it('binds values in schema order and returns the inserted row', async () => {
    const { db, queries } = createRecordingDb([[examCells()]]);
    const row = await insertExamEntry(db, {
      courseId: 'c1',
      semester: 3,
      subjectId: 's1',
      examDate: '2026-05-01',
      startTime: '09:00',
      endTime: '11:00',
      venue: 'Hall A',
      academicTerm: '2026S',
      publicationState: 'draft',
    });
    expect(row?.id).toBe('e1');
    expect(queries[0].sql).toContain('insert into "exam_entry"');
    expect(queries[0].sql).toContain(
      'values (default, $1, $2, $3, $4, $5, $6, $7, $8, $9, default, default)'
    );
    expect(queries[0].params).toEqual([
      'c1', 3, 's1', '2026-05-01', '09:00', '11:00', 'Hall A', '2026S', 'draft',
    ]);
  });
});

describe('updateExamEntry', () => {
  it('orders the patch by schema position and appends updated_at', async () => {
    const { db, queries } = createRecordingDb([[examCells({ venue: 'Hall B', startTime: '10:00' })]]);
    const row = await updateExamEntry(db, 'e1', { venue: 'Hall B', startTime: '10:00' });
    expect(row?.venue).toBe('Hall B');
    expect(queries[0].sql).toContain(
      'set "start_time" = $1, "venue" = $2, "updated_at" = $3 where "exam_entry"."id" = $4'
    );
    expect(queries[0].params[0]).toBe('10:00');
    expect(queries[0].params[1]).toBe('Hall B');
    expect(queries[0].params[2]).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(queries[0].params[3]).toBe('e1');
  });

  it('returns null when the update misses', async () => {
    const { db, queries } = createRecordingDb([[]]);
    expect(await updateExamEntry(db, 'missing', { venue: 'Z' })).toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('set "venue" = $1, "updated_at" = $2 where "exam_entry"."id" = $3');
    expect(queries[0].params[0]).toBe('Z');
    expect(queries[0].params[2]).toBe('missing');
  });
});

describe('deleteExamEntry', () => {
  it('emits the delete with the id parameter', async () => {
    const { db, queries } = createRecordingDb([[]]);
    await expect(deleteExamEntry(db, 'e1')).resolves.toBeUndefined();
    expect(queries[0].sql).toContain('delete from "exam_entry" where "exam_entry"."id" = $1');
    expect(queries[0].params).toEqual(['e1']);
  });
});
