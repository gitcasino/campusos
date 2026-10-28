// AI assistant implementation (spec.md section 7).
// Flow: authorized user -> role-scoped tool selection -> server executes
// tool queries -> minimal structured data replayed to OpenRouter for a
// grounded answer. The model NEVER receives arbitrary SQL.

import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  student,
  faculty,
  feeRecord,
  result,
  circular,
  note,
  submission,
  assignment,
  timetableEntry,
  examEntry,
  subject,
  course,
} from '@campusos/db';
import type { Database } from '../db/client';
import { facultyIdForUser, studentIdForUser } from '../lib/scope';
import { subjectIdsForFaculty } from '../repositories/academic';

export type Role = 'admin' | 'faculty' | 'student';

export interface AssistantContext {
  apiKey: string;
  model: string;
  db: Database;
  user: { id: string; role: Role; name: string };
  question: string;
  requestId: string;
}

interface ToolResult {
  tool: string;
  rows: Array<Record<string, unknown>>;
}

type Outcome =
  | { ok: true; answer: string; tool: string | null }
  | { ok: false; code: string; message: string };

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

const listCircularsName = 'get_my_feeds';

// ---------------------------------------------------------------------------
// Server-side tools (fixed, role-authorized; no SQL from the model)
// ---------------------------------------------------------------------------

interface ToolDef {
  name: string;
  scope: Role[];
  description: string;
  args: string;
  run: (ctx: AssistantContext, args: Record<string, string>) => Promise<ToolResult>;
}

const tools: ToolDef[] = [
  {
    name: 'search_students',
    scope: ['admin', 'faculty'],
    description: 'Search students by name, registration number or email.',
    args: 'q (student name or registration number, max 3 results)',
    run: async (ctx, args) => {
      const term = `%${args.q ?? ''}%`;
      const rows = await ctx.db
        .select({
          registrationNumber: student.registrationNumber,
          name: sql<string>`${student.firstName} || ' ' || ${student.lastName}`,
          email: student.email,
          enrollmentStatus: student.enrollmentStatus,
        })
        .from(student)
        .where(sql`(${student.firstName} ilike ${term} or ${student.lastName} ilike ${term} or ${student.registrationNumber} ilike ${term})`)
        .limit(3);
      return { tool: 'search_students', rows };
    },
  },
  {
    name: 'get_student_fee_status',
    scope: ['admin'],
    description: 'Get fee ledger status for one student by registration number.',
    args: 'registrationNumber (student registration number)',
    run: async (ctx, args) => {
      const rows = await ctx.db
        .select({
          student: sql<string>`${student.firstName} || ' ' || ${student.lastName}`,
          feeType: feeRecord.feeType,
          academicTerm: feeRecord.academicTerm,
          amountDue: feeRecord.amountDue,
          amountPaid: feeRecord.amountPaid,
          status: feeRecord.status,
          dueDate: feeRecord.dueDate,
        })
        .from(feeRecord)
        .innerJoin(student, eq(student.id, feeRecord.studentId))
        .where(eq(student.registrationNumber, args.registrationNumber ?? ''))
        .limit(10);
      return { tool: 'get_student_fee_status', rows };
    },
  },
  {
    name: 'get_my_fee_status',
    scope: ['student'],
    description: "Get the authenticated student's own fee ledger.",
    args: 'none',
    run: async (ctx) => {
      const studentId = await studentIdForUser(ctx.db, ctx.user.id);
      if (!studentId) return { tool: 'get_my_fee_status', rows: [] };
      const rows = await ctx.db
        .select({
          feeType: feeRecord.feeType,
          academicTerm: feeRecord.academicTerm,
          amountDue: feeRecord.amountDue,
          amountPaid: feeRecord.amountPaid,
          status: feeRecord.status,
          dueDate: feeRecord.dueDate,
        })
        .from(feeRecord)
        .where(eq(feeRecord.studentId, studentId))
        .limit(10);
      return { tool: 'get_my_fee_status', rows };
    },
  },
  {
    name: 'get_my_timetable',
    scope: ['student'],
    description: "Get the authenticated student's published class timetable for their current cohort.",
    args: 'academicTerm (optional)',
    run: async (ctx, args) => {
      const studentId = await studentIdForUser(ctx.db, ctx.user.id);
      if (!studentId) return { tool: 'get_my_timetable', rows: [] };
      const own = await ctx.db.select().from(student).where(eq(student.id, studentId)).limit(1);
      const me = own[0];
      if (!me?.programId || !me.currentSemester) return { tool: 'get_my_timetable', rows: [] };
      const rows = await ctx.db
        .select({
          weekday: timetableEntry.weekday,
          startTime: timetableEntry.startTime,
          endTime: timetableEntry.endTime,
          subject: subject.name,
          room: timetableEntry.room,
          faculty: sql<string>`${faculty.firstName} || ' ' || ${faculty.lastName}`,
          academicTerm: timetableEntry.academicTerm,
        })
        .from(timetableEntry)
        .innerJoin(subject, eq(subject.id, timetableEntry.subjectId))
        .innerJoin(faculty, eq(faculty.id, timetableEntry.facultyId))
        .where(and(eq(timetableEntry.courseId, me.programId), eq(timetableEntry.semester, me.currentSemester)))
        .limit(20);
      return { tool: 'get_my_timetable', rows: args.academicTerm ? rows.filter((r) => r.academicTerm === args.academicTerm) : rows };
    },
  },
  {
    name: 'get_my_exam_schedule',
    scope: ['student'],
    description: "Get the authenticated student's published exam schedule.",
    args: 'none',
    run: async (ctx) => {
      const studentId = await studentIdForUser(ctx.db, ctx.user.id);
      if (!studentId) return { tool: 'get_my_exam_schedule', rows: [] };
      const own = await ctx.db.select().from(student).where(eq(student.id, studentId)).limit(1);
      const me = own[0];
      if (!me?.programId || !me.currentSemester) return { tool: 'get_my_exam_schedule', rows: [] };
      const rows = await ctx.db
        .select({
          examDate: examEntry.examDate,
          startTime: examEntry.startTime,
          endTime: examEntry.endTime,
          subject: subject.name,
          venue: examEntry.venue,
        })
        .from(examEntry)
        .innerJoin(subject, eq(subject.id, examEntry.subjectId))
        .where(and(eq(examEntry.courseId, me.programId), eq(examEntry.semester, me.currentSemester), eq(examEntry.publicationState, 'published')))
        .orderBy(examEntry.examDate)
        .limit(15);
      return { tool: 'get_my_exam_schedule', rows };
    },
  },
  {
    name: 'get_my_results',
    scope: ['student'],
    description: "Get the authenticated student's own published results.",
    args: 'none',
    run: async (ctx) => {
      const studentId = await studentIdForUser(ctx.db, ctx.user.id);
      if (!studentId) return { tool: 'get_my_results', rows: [] };
      const rows = await ctx.db
        .select({
          subject: subject.name,
          academicTerm: result.academicTerm,
          assessmentType: result.assessmentType,
          marksObtained: result.marksObtained,
          maxMarks: result.maxMarks,
          grade: result.grade,
        })
        .from(result)
        .innerJoin(subject, eq(subject.id, result.subjectId))
        .where(and(eq(result.studentId, studentId), eq(result.publicationState, 'published')))
        .orderBy(desc(result.publishedAt))
        .limit(10);
      return { tool: 'get_my_results', rows };
    },
  },
  {
    name: 'get_my_feeds',
    scope: ['admin', 'faculty', 'student'],
    description: 'List currently valid published circulars and recent study notes visible to you.',
    args: 'none',
    run: async (ctx) => {
      const circulars = await ctx.db
        .select({ kind: sql<string>`'circular'`, title: circular.title, publishedAt: circular.publishedAt, expiresAt: circular.expiresAt })
        .from(circular)
        .where(and(eq(circular.state, 'published'), sql`(${circular.expiresAt} is null or ${circular.expiresAt} > now())`))
        .orderBy(desc(circular.publishedAt))
        .limit(6);

      let notes: Array<Record<string, unknown>> = [];
      if (ctx.user.role === 'student') {
        const studentId = await studentIdForUser(ctx.db, ctx.user.id);
        const own = studentId
          ? await ctx.db.select().from(student).where(eq(student.id, studentId)).limit(1)
          : [];
        const row = own[0];
        if (row?.programId && row.currentSemester) {
          const rows = await ctx.db
            .select({ kind: sql<string>`'note'`, title: note.title, publicationState: note.publicationState, subject: subject.code, updatedAt: note.updatedAt })
            .from(note)
            .innerJoin(subject, eq(subject.id, note.subjectId))
            .where(
              and(
                eq(note.courseId, row.programId),
                eq(note.semester, row.currentSemester),
                eq(note.publicationState, 'published')
              )
            )
            .orderBy(desc(note.updatedAt))
            .limit(4);
          notes = rows;
        }
      } else if (ctx.user.role === 'faculty') {
        const facultyId = await facultyIdForUser(ctx.db, ctx.user.id);
        const subjectIds = facultyId ? await subjectIdsForFaculty(ctx.db, facultyId) : [];
        if (subjectIds.length > 0) {
          const rows = await ctx.db
            .select({ kind: sql<string>`'note'`, title: note.title, publicationState: note.publicationState, subject: subject.code, updatedAt: note.updatedAt })
            .from(note)
            .innerJoin(subject, eq(subject.id, note.subjectId))
            .where(inArray(note.subjectId, subjectIds))
            .orderBy(desc(note.updatedAt))
            .limit(4);
          notes = rows;
        }
      } else {
        const rows = await ctx.db
          .select({ kind: sql<string>`'note'`, title: note.title, publicationState: note.publicationState, subject: subject.code, updatedAt: note.updatedAt })
          .from(note)
          .innerJoin(subject, eq(subject.id, note.subjectId))
          .orderBy(desc(note.updatedAt))
          .limit(4);
        notes = rows;
      }

      return { tool: listCircularsName, rows: [...circulars, ...notes] };
    },
  },
  {
    name: 'get_my_assignments',
    scope: ['admin', 'faculty', 'student'],
    description: "List assignments you are allowed to see: students get their cohort's published assignments, faculty their assigned subjects.",
    args: 'none',
    run: async (ctx) => {
      const conditions = [eq(assignment.publicationState, 'published')];

      if (ctx.user.role === 'student') {
        const studentId = await studentIdForUser(ctx.db, ctx.user.id);
        if (!studentId) return { tool: 'get_my_assignments', rows: [] };
        const own = await ctx.db.select({ programId: student.programId }).from(student).where(eq(student.id, studentId)).limit(1);
        const programId = own[0]?.programId;
        if (!programId) return { tool: 'get_my_assignments', rows: [] };
        conditions.push(eq(assignment.courseId, programId));
      } else if (ctx.user.role === 'faculty') {
        const facultyId = await facultyIdForUser(ctx.db, ctx.user.id);
        const subjectIds = facultyId ? await subjectIdsForFaculty(ctx.db, facultyId) : [];
        if (subjectIds.length === 0) return { tool: 'get_my_assignments', rows: [] };
        conditions.push(inArray(assignment.subjectId, subjectIds));
      }

      const rows = await ctx.db
        .select({
          title: assignment.title,
          subject: subject.code,
          dueDate: assignment.dueDate,
          maxMarks: assignment.maxMarks,
        })
        .from(assignment)
        .innerJoin(subject, eq(subject.id, assignment.subjectId))
        .where(and(...conditions))
        .orderBy(assignment.dueDate)
        .limit(10);
      return { tool: 'get_my_assignments', rows };
    },
  },
  {
    name: 'list_unpaid_fees',
    scope: ['admin'],
    description: 'List recent outstanding fee obligations across the institution.',
    args: 'none',
    run: async (ctx) => {
      const rows = await ctx.db
        .select({
          student: sql<string>`${student.firstName} || ' ' || ${student.lastName}`,
          registrationNumber: student.registrationNumber,
          feeType: feeRecord.feeType,
          amountDue: feeRecord.amountDue,
          amountPaid: feeRecord.amountPaid,
          status: feeRecord.status,
          dueDate: feeRecord.dueDate,
        })
        .from(feeRecord)
        .innerJoin(student, eq(student.id, feeRecord.studentId))
        .where(sql`${feeRecord.status} in ('unpaid','partially_paid','overdue')`)
        .orderBy(feeRecord.dueDate)
        .limit(10);
      return { tool: 'list_unpaid_fees', rows };
    },
  },
  {
    name: 'search_courses',
    scope: ['admin', 'faculty', 'student'],
    description: 'Search academic programs by code or name.',
    args: 'q',
    run: async (ctx, args) => {
      const term = `%${args.q ?? ''}%`;
      const rows = await ctx.db
        .select({ code: course.code, name: course.name, durationSemesters: course.durationSemesters })
        .from(course)
        .where(sql`(${course.name} ilike ${term} or ${course.code} ilike ${term}) and ${course.isActive} = true`)
        .limit(5);
      return { tool: 'search_courses', rows };
    },
  },
  {
    name: 'search_assignments',
    scope: ['student', 'faculty', 'admin'],
    description: 'Search published assignments by title. Students get cohort-scoped results only.',
    args: 'q',
    run: async (ctx, args) => {
      const term = `%${args.q ?? ''}%`;
      const conditions = [eq(assignment.publicationState, 'published'), sql`${assignment.title} ilike ${term}`];

      if (ctx.user.role === 'student') {
        const studentId = await studentIdForUser(ctx.db, ctx.user.id);
        if (!studentId) return { tool: 'search_assignments', rows: [] };
        const own = await ctx.db.select({ programId: student.programId }).from(student).where(eq(student.id, studentId)).limit(1);
        const programId = own[0]?.programId;
        if (!programId) return { tool: 'search_assignments', rows: [] };
        conditions.push(eq(assignment.courseId, programId));
      }

      const rows = await ctx.db
        .select({
          title: assignment.title,
          subject: subject.name,
          dueDate: assignment.dueDate,
          maxMarks: assignment.maxMarks,
        })
        .from(assignment)
        .innerJoin(subject, eq(subject.id, assignment.subjectId))
        .where(and(...conditions))
        .limit(5);
      return { tool: 'search_assignments', rows };
    },
  },
  {
    name: 'get_my_submission_status',
    scope: ['student'],
    description: "Get the authenticated student's submission statuses.",
    args: 'none',
    run: async (ctx) => {
      const studentId = await studentIdForUser(ctx.db, ctx.user.id);
      if (!studentId) return { tool: 'get_my_submission_status', rows: [] };
      const rows = await ctx.db
        .select({
          assignment: assignment.title,
          status: submission.status,
          submittedAt: submission.submittedAt,
          marks: submission.marks,
        })
        .from(submission)
        .innerJoin(assignment, eq(assignment.id, submission.assignmentId))
        .where(eq(submission.studentId, studentId))
        .orderBy(desc(submission.submittedAt))
        .limit(10);
      return { tool: 'get_my_submission_status', rows };
    },
  },
];

// ---------------------------------------------------------------------------
// Deterministic intent classification
// ---------------------------------------------------------------------------

// Keyword rules for the fixed no-argument tools. Evaluated only against the
// caller's authorized tool names, so scope stays enforced server-side. Rule
// order breaks equal-score ties (most specific first).
const INTENT_RULES: Array<{ tool: string; patterns: RegExp[] }> = [
  {
    tool: 'get_my_fee_status',
    patterns: [
      /\bfees?\b/i,
      /\bpay(ment|ments)?\b/i,
      /\bpaid\b/i,
      /\bowe[sd]?\b/i,
      /\bowing\b/i,
      /\bbalance\b/i,
      /\bdues?\b/i,
      /\btuition\b/i,
      /\bledger\b/i,
      /\barrears\b/i,
      /\boutstanding\b/i,
    ],
  },
  {
    tool: 'list_unpaid_fees',
    patterns: [/\bunpaid\b/i, /\boutstanding\b/i, /\bowe[sd]?\b/i, /\bowing\b/i, /\barrears\b/i, /\bdues?\b/i],
  },
  {
    tool: 'get_my_exam_schedule',
    patterns: [/\bexams?\b/i, /\bdate\s+sheet\b/i, /\bhall\s+ticket\b/i, /\bexam\s+(schedule|timetable)\b/i],
  },
  {
    tool: 'get_my_timetable',
    patterns: [/\btimetables?\b/i, /\bclass\s+schedule\b/i, /\bschedule\b/i, /\bclasses\b/i],
  },
  {
    tool: 'get_my_results',
    patterns: [/\bresults?\b/i, /\bmarks?\b/i, /\bgrades?\b/i, /\bscores?\b/i, /\bhow\s+(did|do)\s+i\s+do\b/i],
  },
  {
    tool: 'get_my_feeds',
    patterns: [/\bcirculars?\b/i, /\bnotices?\b/i, /\bannouncements?\b/i, /\bfeeds?\b/i, /\bnews\b/i, /\bwhat'?s\s+new\b/i],
  },
  {
    tool: 'get_my_submission_status',
    patterns: [/\bsubmissions?\b/i, /\bsubmit(ted|s)?\b/i, /\bturned\s+in\b/i, /\bgraded\b/i],
  },
  {
    tool: 'get_my_assignments',
    patterns: [/\bassignments?\b/i, /\bhomework\b/i, /\bclasswork\b/i, /\bpending\b/i],
  },
];

/**
 * Deterministic question -> tool routing for the no-argument tools.
 * Returns null when no rule matches, so callers can fall back to the
 * model-driven planner (search-style tools) or the honest fallback answer.
 */
export function classifyIntent(
  question: string,
  allowedToolNames: string[]
): { tool: string; args: Record<string, string> } | null {
  const normalized = question.toLowerCase();
  let best: { tool: string; score: number } | null = null;

  for (const rule of INTENT_RULES) {
    if (!allowedToolNames.includes(rule.tool)) continue;
    const score = rule.patterns.filter((pattern) => pattern.test(normalized)).length;
    if (score > 0 && (!best || score > best.score)) {
      best = { tool: rule.tool, score };
    }
  }

  return best ? { tool: best.tool, args: {} } : null;
}

// ---------------------------------------------------------------------------
// Assistant orchestration
// ---------------------------------------------------------------------------

async function openRouter(ctx: AssistantContext, messages: Array<{ role: string; content: string }>): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(OPENROUTER_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ctx.apiKey}`,
      },
      body: JSON.stringify({
        model: ctx.model,
        messages,
        max_tokens: 700,
        temperature: 0.2,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const detail = response.status === 429 ? 'rate limited' : `status ${response.status}`;
      throw new Error(`OpenRouter ${detail}`);
    }
    const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const content = data.choices?.[0]?.message?.content;
    if (!content) throw new Error('Empty OpenRouter response');
    return content;
  } finally {
    clearTimeout(timeout);
  }
}

export async function runAssistant(input: AssistantContext): Promise<Outcome> {
  const ctx = input;
  const allowed = tools.filter((t) => t.scope.includes(ctx.user.role));

  const toolCatalogue = allowed
    .map((t) => `- ${t.name}: ${t.description} Arguments: ${t.args}`)
    .join('\n');

  // Step 1a: deterministic routing for the fixed no-argument tools. Common
  // questions (fees, timetable, exams, results, circulars, assignments) must
  // not depend on the model's JSON discipline to reach an authorized tool.
  let plan: { tool: string | null; args: Record<string, string> } | null = classifyIntent(
    ctx.question,
    allowed.map((t) => t.name)
  );

  // Step 1b: model picks a tool + arguments for search-style questions
  // (no SQL, fixed catalogue only) when deterministic routing has no match.
  if (!plan) {
    let planContent: string;
    try {
      planContent = await openRouter(ctx, [
        {
          role: 'system',
          content:
            `You are the CampusOS assistant. Select exactly one data tool from the catalogue ` +
            `and respond with ONLY JSON: {"tool": "<name>", "args": {...}}. ` +
            `If no tool fits the user question, respond {"tool": null, "args": {}}.\n\nTools:\n${toolCatalogue}`,
        },
        { role: 'user', content: ctx.question.slice(0, 500) },
      ]);
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'unknown error';
      return { ok: false, code: 'AI_PROVIDER_ERROR', message: `AI assistant is unavailable right now (${detail}). Core CampusOS features are unaffected.` };
    }

    plan = safeParsePlan(planContent);
  }

  if (!plan || !plan.tool) {
    // Degraded-but-honest answer without a tool.
    return {
      ok: true,
      answer:
        'I could not map that question to an authorized data tool. I can answer questions about your CampusOS data — for example fees, timetable, exams, results, circulars or assignments.',
      tool: null,
    };
  }

  // Step 2: execute the authorized tool server-side.
  let executed: ToolResult | null = null;
  try {
    const tool = allowed.find((t) => t.name === plan.tool);
    if (!tool) {
      return { ok: false, code: 'AI_TOOL_NOT_AUTHORIZED', message: 'The requested data is outside your authorization scope.' };
    }
    executed = await tool.run(ctx, plan.args);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'unknown error';
    return { ok: false, code: 'AI_TOOL_FAILED', message: `The data tool failed (${detail}). Core CampusOS features are unaffected.` };
  }

  // Step 3: compose the grounded answer from tool rows only.
  let answer: string;
  try {
    answer = await openRouter(ctx, [
      {
        role: 'system',
        content:
          'You are the CampusOS assistant. Answer only from the tool data provided as JSON. ' +
          'Never invent institutional facts. If the data is empty, say so plainly. Keep answers short.',
      },
      {
        role: 'user',
        content: `User question: ${ctx.question}\n\nTool: ${executed.tool}\nData: ${JSON.stringify(executed.rows)}`,
      },
    ]);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'unknown error';
    return { ok: false, code: 'AI_PROVIDER_ERROR', message: `AI assistant is unavailable right now (${detail}). Core CampusOS features are unaffected.` };
  }

  return { ok: true, answer, tool: executed.tool };
}

function safeParsePlan(content: string): { tool: string | null; args: Record<string, string> } | null {
  try {
    const start = content.indexOf('{');
    const end = content.lastIndexOf('}');
    if (start === -1 || end === -1) return null;
    const parsed = JSON.parse(content.slice(start, end + 1)) as { tool?: string | null; args?: Record<string, string> };
    if (typeof parsed.tool !== 'string') return { tool: null, args: {} };
    return { tool: parsed.tool, args: parsed.args ?? {} };
  } catch {
    return null;
  }
}
