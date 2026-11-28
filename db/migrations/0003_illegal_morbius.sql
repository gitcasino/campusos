DO $$
DECLARE violations bigint;
BEGIN
  SELECT count(*) INTO violations FROM (
    SELECT 1 FROM result
    GROUP BY student_id, subject_id, assessment_type
    HAVING count(*) > 1
  ) duplicates;
  IF violations > 0 THEN
    RAISE EXCEPTION 'db04 preflight failed: % duplicate result business keys exist', violations;
  END IF;

  SELECT count(*) INTO violations FROM (
    SELECT 1 FROM fee_record
    GROUP BY student_id, fee_type, academic_term
    HAVING count(*) > 1
  ) duplicates;
  IF violations > 0 THEN
    RAISE EXCEPTION 'db04 preflight failed: % duplicate fee business keys exist', violations;
  END IF;

  SELECT count(*) INTO violations FROM (
    SELECT 1
    FROM timetable_entry a
    JOIN timetable_entry b
      ON a.id::text < b.id::text
     AND a.faculty_id = b.faculty_id
     AND a.weekday = b.weekday
     AND a.academic_term = b.academic_term
     AND a.start_time < b.end_time
     AND b.start_time < a.end_time
  ) conflicts;
  IF violations > 0 THEN
    RAISE EXCEPTION 'db04 preflight failed: % faculty timetable overlaps exist', violations;
  END IF;

  SELECT count(*) INTO violations FROM (
    SELECT 1
    FROM timetable_entry a
    JOIN timetable_entry b
      ON a.id::text < b.id::text
     AND a.room = b.room
     AND a.weekday = b.weekday
     AND a.academic_term = b.academic_term
     AND a.start_time < b.end_time
     AND b.start_time < a.end_time
  ) conflicts;
  IF violations > 0 THEN
    RAISE EXCEPTION 'db04 preflight failed: % room timetable overlaps exist', violations;
  END IF;

  SELECT count(*) INTO violations FROM (
    SELECT 1
    FROM timetable_entry a
    JOIN timetable_entry b
      ON a.id::text < b.id::text
     AND a.course_id = b.course_id
     AND a.semester = b.semester
     AND a.section IS NOT DISTINCT FROM b.section
     AND a.weekday = b.weekday
     AND a.academic_term = b.academic_term
     AND a.start_time < b.end_time
     AND b.start_time < a.end_time
  ) conflicts;
  IF violations > 0 THEN
    RAISE EXCEPTION 'db04 preflight failed: % cohort timetable overlaps exist', violations;
  END IF;

  SELECT count(*) INTO violations FROM (
    SELECT 1
    FROM exam_entry a
    JOIN exam_entry b
      ON a.id::text < b.id::text
     AND a.publication_state = 'published'
     AND b.publication_state = 'published'
     AND a.course_id = b.course_id
     AND a.semester = b.semester
     AND a.exam_date = b.exam_date
     AND a.academic_term = b.academic_term
     AND a.start_time < b.end_time
     AND b.start_time < a.end_time
  ) conflicts;
  IF violations > 0 THEN
    RAISE EXCEPTION 'db04 preflight failed: % published exam overlaps exist', violations;
  END IF;
END $$;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint
ALTER TABLE "timetable_entry" ADD CONSTRAINT "timetable_faculty_no_overlap" EXCLUDE USING gist ("faculty_id" WITH =, "weekday" WITH =, "academic_term" WITH =, tsrange('2000-01-01'::timestamp + "start_time", '2000-01-01'::timestamp + "end_time", '[)') WITH &&);--> statement-breakpoint
ALTER TABLE "timetable_entry" ADD CONSTRAINT "timetable_room_no_overlap" EXCLUDE USING gist ("room" WITH =, "weekday" WITH =, "academic_term" WITH =, tsrange('2000-01-01'::timestamp + "start_time", '2000-01-01'::timestamp + "end_time", '[)') WITH &&);--> statement-breakpoint
ALTER TABLE "timetable_entry" ADD CONSTRAINT "timetable_cohort_null_no_overlap" EXCLUDE USING gist ("course_id" WITH =, "semester" WITH =, "weekday" WITH =, "academic_term" WITH =, tsrange('2000-01-01'::timestamp + "start_time", '2000-01-01'::timestamp + "end_time", '[)') WITH &&) WHERE ("section" IS NULL);--> statement-breakpoint
ALTER TABLE "timetable_entry" ADD CONSTRAINT "timetable_cohort_section_no_overlap" EXCLUDE USING gist ("course_id" WITH =, "semester" WITH =, "weekday" WITH =, "academic_term" WITH =, "section" WITH =, tsrange('2000-01-01'::timestamp + "start_time", '2000-01-01'::timestamp + "end_time", '[)') WITH &&) WHERE ("section" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "exam_entry" ADD CONSTRAINT "exam_published_no_overlap" EXCLUDE USING gist ("course_id" WITH =, "semester" WITH =, "exam_date" WITH =, "academic_term" WITH =, tsrange("exam_date" + "start_time", "exam_date" + "end_time", '[)') WITH &&) WHERE ("publication_state" = 'published');--> statement-breakpoint
ALTER TABLE "fee_record" ADD CONSTRAINT "fee_student_type_term_unique" UNIQUE("student_id","fee_type","academic_term");--> statement-breakpoint
ALTER TABLE "result" ADD CONSTRAINT "result_student_subject_assessment_unique" UNIQUE("student_id","subject_id","assessment_type");
