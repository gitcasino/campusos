CREATE TYPE "public"."assessment_type" AS ENUM('exam', 'assignment', 'quiz', 'project', 'presentation');--> statement-breakpoint
CREATE TYPE "public"."circular_state" AS ENUM('draft', 'published', 'archived');--> statement-breakpoint
CREATE TYPE "public"."employment_status" AS ENUM('active', 'on_leave', 'terminated', 'retired');--> statement-breakpoint
CREATE TYPE "public"."enrollment_status" AS ENUM('active', 'suspended', 'graduated', 'withdrawn', 'archived');--> statement-breakpoint
CREATE TYPE "public"."fee_status" AS ENUM('unpaid', 'partially_paid', 'paid', 'overdue');--> statement-breakpoint
CREATE TYPE "public"."publication_state" AS ENUM('draft', 'published', 'archived');--> statement-breakpoint
CREATE TYPE "public"."submission_status" AS ENUM('not_submitted', 'submitted', 'late', 'graded', 'returned');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('admin', 'faculty', 'student');--> statement-breakpoint
CREATE TYPE "public"."weekday" AS ENUM('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday');--> statement-breakpoint
CREATE TABLE "account" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp,
	"refresh_token_expires_at" timestamp,
	"scope" text,
	"password" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assignment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"course_id" uuid NOT NULL,
	"semester" integer NOT NULL,
	"issue_date" date NOT NULL,
	"due_date" date NOT NULL,
	"max_marks" numeric(6, 2) NOT NULL,
	"publication_state" "publication_state" DEFAULT 'draft' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "assignment_max_marks_check" CHECK ("assignment"."max_marks" > 0),
	CONSTRAINT "assignment_date_order_check" CHECK ("assignment"."due_date" >= "assignment"."issue_date")
);
--> statement-breakpoint
CREATE TABLE "audit_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_user_id" uuid,
	"action" text NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" text,
	"request_id" text,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "circular" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"author_id" uuid NOT NULL,
	"state" "circular_state" DEFAULT 'draft' NOT NULL,
	"published_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "course" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"duration_semesters" integer NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "course_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "exam_entry" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"course_id" uuid NOT NULL,
	"semester" integer NOT NULL,
	"subject_id" uuid NOT NULL,
	"exam_date" date NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	"venue" text NOT NULL,
	"academic_term" text NOT NULL,
	"publication_state" "publication_state" DEFAULT 'draft' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "exam_entry_time_order_check" CHECK ("exam_entry"."start_time" < "exam_entry"."end_time")
);
--> statement-breakpoint
CREATE TABLE "faculty" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"staff_id" text NOT NULL,
	"first_name" text NOT NULL,
	"last_name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text,
	"department" text,
	"employment_status" "employment_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "faculty_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "faculty_staff_id_unique" UNIQUE("staff_id")
);
--> statement-breakpoint
CREATE TABLE "faculty_subject" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"faculty_id" uuid NOT NULL,
	"subject_id" uuid NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fee_record" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"student_id" uuid NOT NULL,
	"fee_type" text NOT NULL,
	"academic_term" text NOT NULL,
	"amount_due" numeric(12, 2) NOT NULL,
	"amount_paid" numeric(12, 2) DEFAULT '0' NOT NULL,
	"due_date" date NOT NULL,
	"status" "fee_status" DEFAULT 'unpaid' NOT NULL,
	"payment_reference" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "fee_record_amount_bounds_check" CHECK ("fee_record"."amount_due" >= 0 AND "fee_record"."amount_paid" >= 0),
	CONSTRAINT "fee_record_paid_not_exceeds_check" CHECK ("fee_record"."amount_paid" <= "fee_record"."amount_due")
);
--> statement-breakpoint
CREATE TABLE "note" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"content" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"course_id" uuid NOT NULL,
	"semester" integer NOT NULL,
	"publication_state" "publication_state" DEFAULT 'draft' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "result" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"student_id" uuid NOT NULL,
	"subject_id" uuid NOT NULL,
	"academic_term" text NOT NULL,
	"assessment_type" "assessment_type" NOT NULL,
	"marks_obtained" numeric(6, 2) NOT NULL,
	"max_marks" numeric(6, 2) NOT NULL,
	"grade" text,
	"publication_state" "publication_state" DEFAULT 'draft' NOT NULL,
	"published_at" timestamp with time zone,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "result_marks_bounds_check" CHECK ("result"."marks_obtained" >= 0 AND "result"."marks_obtained" <= "result"."max_marks"),
	CONSTRAINT "result_max_marks_check" CHECK ("result"."max_marks" > 0)
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"expires_at" timestamp NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" uuid NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "student" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"registration_number" text NOT NULL,
	"first_name" text NOT NULL,
	"last_name" text NOT NULL,
	"date_of_birth" timestamp,
	"email" text NOT NULL,
	"phone" text,
	"program_id" uuid,
	"current_semester" integer,
	"admission_year" integer,
	"enrollment_status" "enrollment_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "student_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "student_registration_number_unique" UNIQUE("registration_number")
);
--> statement-breakpoint
CREATE TABLE "subject" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "subject_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "subject_offering" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"course_id" uuid NOT NULL,
	"subject_id" uuid NOT NULL,
	"semester" integer NOT NULL,
	"is_required" boolean DEFAULT true NOT NULL,
	"credits" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "subject_offering_semester_check" CHECK ("subject_offering"."semester" >= 1)
);
--> statement-breakpoint
CREATE TABLE "submission" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"assignment_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"content" text,
	"submitted_at" timestamp with time zone,
	"status" "submission_status" DEFAULT 'not_submitted' NOT NULL,
	"marks" numeric(6, 2),
	"feedback" text,
	"graded_at" timestamp with time zone,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "submission_marks_check" CHECK ("submission"."marks" >= 0),
	CONSTRAINT "submission_submitted_content_check" CHECK (("submission"."status" = 'not_submitted') OR ("submission"."content" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "timetable_entry" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"course_id" uuid NOT NULL,
	"semester" integer NOT NULL,
	"subject_id" uuid NOT NULL,
	"faculty_id" uuid NOT NULL,
	"weekday" "weekday" NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	"room" text NOT NULL,
	"academic_term" text NOT NULL,
	"section" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "timetable_entry_time_order_check" CHECK ("timetable_entry"."start_time" < "timetable_entry"."end_time")
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"role" "user_role" DEFAULT 'student' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment" ADD CONSTRAINT "assignment_subject_id_subject_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subject"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment" ADD CONSTRAINT "assignment_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment" ADD CONSTRAINT "assignment_course_id_course_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."course"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circular" ADD CONSTRAINT "circular_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exam_entry" ADD CONSTRAINT "exam_entry_course_id_course_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."course"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exam_entry" ADD CONSTRAINT "exam_entry_subject_id_subject_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subject"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "faculty" ADD CONSTRAINT "faculty_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "faculty_subject" ADD CONSTRAINT "faculty_subject_faculty_id_faculty_id_fk" FOREIGN KEY ("faculty_id") REFERENCES "public"."faculty"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "faculty_subject" ADD CONSTRAINT "faculty_subject_subject_id_subject_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subject"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fee_record" ADD CONSTRAINT "fee_record_student_id_student_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."student"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_subject_id_subject_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subject"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_course_id_course_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."course"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result" ADD CONSTRAINT "result_student_id_student_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."student"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result" ADD CONSTRAINT "result_subject_id_subject_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subject"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student" ADD CONSTRAINT "student_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student" ADD CONSTRAINT "student_program_id_course_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."course"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subject_offering" ADD CONSTRAINT "subject_offering_course_id_course_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."course"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subject_offering" ADD CONSTRAINT "subject_offering_subject_id_subject_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subject"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission" ADD CONSTRAINT "submission_assignment_id_assignment_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."assignment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission" ADD CONSTRAINT "submission_student_id_student_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."student"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timetable_entry" ADD CONSTRAINT "timetable_entry_course_id_course_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."course"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timetable_entry" ADD CONSTRAINT "timetable_entry_subject_id_subject_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subject"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timetable_entry" ADD CONSTRAINT "timetable_entry_faculty_id_faculty_id_fk" FOREIGN KEY ("faculty_id") REFERENCES "public"."faculty"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "account_user_id_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "account_provider_account_idx" ON "account" USING btree ("provider_id","account_id");--> statement-breakpoint
CREATE INDEX "assignment_subject_idx" ON "assignment" USING btree ("subject_id");--> statement-breakpoint
CREATE INDEX "assignment_scope_idx" ON "assignment" USING btree ("course_id","semester");--> statement-breakpoint
CREATE INDEX "assignment_author_idx" ON "assignment" USING btree ("author_id");--> statement-breakpoint
CREATE INDEX "assignment_due_date_idx" ON "assignment" USING btree ("due_date");--> statement-breakpoint
CREATE INDEX "assignment_publication_state_idx" ON "assignment" USING btree ("publication_state");--> statement-breakpoint
CREATE INDEX "audit_event_actor_idx" ON "audit_event" USING btree ("actor_user_id");--> statement-breakpoint
CREATE INDEX "audit_event_action_idx" ON "audit_event" USING btree ("action");--> statement-breakpoint
CREATE INDEX "audit_event_resource_idx" ON "audit_event" USING btree ("resource_type","resource_id");--> statement-breakpoint
CREATE INDEX "audit_event_created_at_idx" ON "audit_event" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "circular_state_idx" ON "circular" USING btree ("state","published_at");--> statement-breakpoint
CREATE INDEX "circular_expires_at_idx" ON "circular" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "circular_author_idx" ON "circular" USING btree ("author_id");--> statement-breakpoint
CREATE INDEX "course_is_active_idx" ON "course" USING btree ("is_active");--> statement-breakpoint
CREATE INDEX "exam_entry_cohort_idx" ON "exam_entry" USING btree ("course_id","semester","academic_term");--> statement-breakpoint
CREATE INDEX "exam_entry_subject_idx" ON "exam_entry" USING btree ("subject_id");--> statement-breakpoint
CREATE INDEX "exam_entry_exam_date_idx" ON "exam_entry" USING btree ("exam_date");--> statement-breakpoint
CREATE INDEX "exam_entry_publication_state_idx" ON "exam_entry" USING btree ("publication_state");--> statement-breakpoint
CREATE INDEX "faculty_department_idx" ON "faculty" USING btree ("department");--> statement-breakpoint
CREATE INDEX "faculty_name_idx" ON "faculty" USING btree ("last_name","first_name");--> statement-breakpoint
CREATE UNIQUE INDEX "faculty_subject_unique_idx" ON "faculty_subject" USING btree ("faculty_id","subject_id");--> statement-breakpoint
CREATE INDEX "faculty_subject_subject_id_idx" ON "faculty_subject" USING btree ("subject_id");--> statement-breakpoint
CREATE INDEX "fee_record_student_term_idx" ON "fee_record" USING btree ("student_id","academic_term");--> statement-breakpoint
CREATE INDEX "fee_record_status_idx" ON "fee_record" USING btree ("status");--> statement-breakpoint
CREATE INDEX "fee_record_due_date_idx" ON "fee_record" USING btree ("due_date");--> statement-breakpoint
CREATE INDEX "note_subject_idx" ON "note" USING btree ("subject_id");--> statement-breakpoint
CREATE INDEX "note_scope_idx" ON "note" USING btree ("course_id","semester");--> statement-breakpoint
CREATE INDEX "note_author_idx" ON "note" USING btree ("author_id");--> statement-breakpoint
CREATE INDEX "note_publication_state_idx" ON "note" USING btree ("publication_state");--> statement-breakpoint
CREATE INDEX "result_student_term_idx" ON "result" USING btree ("student_id","academic_term");--> statement-breakpoint
CREATE INDEX "result_subject_idx" ON "result" USING btree ("subject_id");--> statement-breakpoint
CREATE INDEX "result_publication_state_idx" ON "result" USING btree ("publication_state");--> statement-breakpoint
CREATE UNIQUE INDEX "session_token_idx" ON "session" USING btree ("token");--> statement-breakpoint
CREATE INDEX "session_user_id_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "session_expires_at_idx" ON "session" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "student_program_id_idx" ON "student" USING btree ("program_id");--> statement-breakpoint
CREATE INDEX "student_program_semester_idx" ON "student" USING btree ("program_id","current_semester");--> statement-breakpoint
CREATE INDEX "student_enrollment_status_idx" ON "student" USING btree ("enrollment_status");--> statement-breakpoint
CREATE INDEX "student_admission_year_idx" ON "student" USING btree ("admission_year");--> statement-breakpoint
CREATE INDEX "student_name_idx" ON "student" USING btree ("last_name","first_name");--> statement-breakpoint
CREATE INDEX "subject_is_active_idx" ON "subject" USING btree ("is_active");--> statement-breakpoint
CREATE UNIQUE INDEX "subject_offering_unique_idx" ON "subject_offering" USING btree ("course_id","subject_id","semester");--> statement-breakpoint
CREATE INDEX "subject_offering_subject_id_idx" ON "subject_offering" USING btree ("subject_id");--> statement-breakpoint
CREATE UNIQUE INDEX "submission_assignment_student_idx" ON "submission" USING btree ("assignment_id","student_id");--> statement-breakpoint
CREATE INDEX "submission_student_idx" ON "submission" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "submission_status_idx" ON "submission" USING btree ("assignment_id","status");--> statement-breakpoint
CREATE INDEX "timetable_entry_cohort_idx" ON "timetable_entry" USING btree ("course_id","semester","academic_term");--> statement-breakpoint
CREATE INDEX "timetable_entry_faculty_idx" ON "timetable_entry" USING btree ("faculty_id","academic_term");--> statement-breakpoint
CREATE INDEX "timetable_entry_subject_idx" ON "timetable_entry" USING btree ("subject_id");--> statement-breakpoint
CREATE INDEX "timetable_entry_weekday_idx" ON "timetable_entry" USING btree ("weekday");--> statement-breakpoint
CREATE UNIQUE INDEX "user_email_idx" ON "user" USING btree ("email");--> statement-breakpoint
CREATE INDEX "user_role_idx" ON "user" USING btree ("role");--> statement-breakpoint
CREATE UNIQUE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier");