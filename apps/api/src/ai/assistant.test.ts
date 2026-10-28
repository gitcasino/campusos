// AI assistant routing and grounding tests (spec.md section 7).
// Question -> tool classification is deterministic for the no-argument
// tools; the model planner is only consulted for search-style tools.
// Provider calls are mocked — the suite never spends OpenRouter credits.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Hono } from 'hono';
import { classifyIntent, runAssistant, type AssistantContext } from './assistant';
import { createAiRoutes } from '../routes/ai';
import type { Database } from '../db/client';
import type { User, Session } from '../auth/config';

const STUDENT_TOOLS = [
  'get_my_fee_status',
  'get_my_timetable',
  'get_my_exam_schedule',
  'get_my_results',
  'get_my_feeds',
  'get_my_submission_status',
  'get_my_assignments',
  'search_courses',
  'search_assignments',
];

const ADMIN_TOOLS = ['list_unpaid_fees', 'search_students', 'search_courses', 'get_my_feeds'];

/** Queued-result fake for the drizzle chain shape the tools use. */
function makeDb(batches: unknown[][]): Database {
  let i = 0;
  const next = async () => batches[i++] ?? [];
  const terminal = () => ({ limit: next, orderBy: () => ({ limit: next }) });
  const from = () => ({
    where: terminal,
    orderBy: () => ({ limit: next }),
    innerJoin: () => ({ where: terminal }),
  });
  return { select: () => ({ from }) } as unknown as Database;
}

function aiCtx(overrides: Partial<AssistantContext>): AssistantContext {
  return {
    apiKey: 'test-key',
    model: 'test/model',
    db: makeDb([]),
    user: { id: 'user-1', role: 'student', name: 'Test Student' },
    question: 'question',
    requestId: 'req-1',
    ...overrides,
  };
}

function llmResponse(content: string) {
  return {
    ok: true,
    json: async () => ({ choices: [{ message: { content } }] }),
  } as Response;
}

describe('classifyIntent', () => {
  it.each([
    ["What's my fee status?", 'get_my_fee_status'],
    ['Have I paid my fees?', 'get_my_fee_status'],
    ['Do I have any outstanding fees?', 'get_my_fee_status'],
    ['What is my fee balance?', 'get_my_fee_status'],
    ['When is my next fee deadline?', 'get_my_fee_status'],
    ['Show my timetable.', 'get_my_timetable'],
    ['When is my next exam?', 'get_my_exam_schedule'],
    ['What are my latest results?', 'get_my_results'],
    ['Which circulars are current?', 'get_my_feeds'],
    ['What assignments are pending?', 'get_my_assignments'],
    ['Have I submitted the assignment?', 'get_my_submission_status'],
  ])('routes %j to %s', (question, expected) => {
    expect(classifyIntent(question, STUDENT_TOOLS)?.tool).toBe(expected);
  });

  it('returns null for questions with no matching authorized tool', () => {
    expect(classifyIntent("What's the weather today?", STUDENT_TOOLS)).toBeNull();
    expect(classifyIntent('Tell me a joke', STUDENT_TOOLS)).toBeNull();
    expect(classifyIntent('Who is the president of India?', STUDENT_TOOLS)).toBeNull();
  });

  it('never routes a student to tools outside their scope', () => {
    const result = classifyIntent('Who owes unpaid fees right now?', STUDENT_TOOLS);
    expect(result?.tool).toBe('get_my_fee_status');
    expect(result?.tool).not.toBe('list_unpaid_fees');
  });

  it('routes admins to the institution-wide unpaid fee tool', () => {
    expect(classifyIntent('Who still owes fees?', ADMIN_TOOLS)?.tool).toBe('list_unpaid_fees');
  });

  it('returns null when a matched tool is not in the allowed set', () => {
    expect(classifyIntent('Show my timetable', ['search_courses'])).toBeNull();
  });
});

describe('runAssistant', () => {
  beforeEach(() => {
    vi.stubEnv('OPENROUTER_API_KEY', 'test-key');
    vi.stubEnv('OPENROUTER_MODEL', 'test/model');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('routes fee questions deterministically and composes from real rows (single provider call)', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      llmResponse('Tuition is fully paid; the lab fee is outstanding until 5 November.')
    );
    vi.stubGlobal('fetch', fetchMock);

    const db = makeDb([
      [{ id: 'student-1' }],
      [{ feeType: 'lab', amountDue: '1500.00', amountPaid: '0.00', status: 'unpaid', dueDate: '2026-11-05' }],
    ]);

    const out = await runAssistant(aiCtx({ db, question: "What's my fee status?" }));

    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.tool).toBe('get_my_fee_status');
      expect(out.answer).toContain('lab fee');
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = String(fetchMock.mock.calls[0]?.[1]?.body ?? '');
    expect(body).toContain('status');
    expect(body).toContain('unpaid');
  });

  it('passes empty tool results to the model instead of inventing balances', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(llmResponse('You have no fee records on file.'));
    vi.stubGlobal('fetch', fetchMock);

    const db = makeDb([[{ id: 'student-1' }], []]);
    const out = await runAssistant(aiCtx({ db, question: 'What is my fee balance?' }));

    expect(out.ok).toBe(true);
    const body = String(fetchMock.mock.calls[0]?.[1]?.body ?? '');
    expect(body).toContain('Data: []');
  });

  it('falls back to the model planner for search-style questions', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(llmResponse('{"tool": "search_courses", "args": {"q": "BCA"}}'))
      .mockResolvedValueOnce(llmResponse('You offer the BCA program among others.'));
    vi.stubGlobal('fetch', fetchMock);

    const db = makeDb([[{ code: 'BCA', name: 'Bachelor of Computer Applications', durationSemesters: 6 }]]);
    const out = await runAssistant(aiCtx({ db, question: 'Which programs do you run?' }));

    expect(out.ok).toBe(true);
    if (out.ok) expect(out.tool).toBe('search_courses');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('returns the honest fallback when no tool can be mapped', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(llmResponse('I am not sure how to answer that.'));
    vi.stubGlobal('fetch', fetchMock);

    const out = await runAssistant(aiCtx({ question: 'What is the airspeed velocity of a swallow?' }));

    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.tool).toBeNull();
      expect(out.answer).toContain('could not map');
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a planned tool the caller is not authorized for', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(llmResponse('{"tool": "list_unpaid_fees", "args": {}}'));
    vi.stubGlobal('fetch', fetchMock);

    const out = await runAssistant(aiCtx({ question: 'What is the airspeed velocity of a swallow?' }));

    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBe('AI_TOOL_NOT_AUTHORIZED');
  });

  it('reports a provider failure as AI_PROVIDER_ERROR', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) } as Response);
    vi.stubGlobal('fetch', fetchMock);

    const out = await runAssistant(aiCtx({ question: 'What is the airspeed velocity of a swallow?' }));

    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBe('AI_PROVIDER_ERROR');
  });

  it('reports a failing data tool as AI_TOOL_FAILED', async () => {
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => { throw new Error('relation unavailable'); } }),
        }),
      }),
    } as unknown as Database;

    const out = await runAssistant(aiCtx({ db, question: 'When is my next exam?' }));

    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBe('AI_TOOL_FAILED');
  });
});

type TestVars = { user?: User; session?: Session; requestId: string; db: Database };

function buildApp(db: Database) {
  const app = new Hono<{ Variables: TestVars }>();
  app.use('*', async (c, next) => {
    c.set('requestId', 'test-request');
    c.set('user', { id: 'user-1', role: 'student', name: 'Test Student' } as unknown as User);
    c.set('session', { id: 'session-1' } as unknown as Session);
    c.set('db', db);
    await next();
  });
  app.route('/', createAiRoutes());
  return app;
}

const post = (app: Hono<{ Variables: TestVars }>, question: string) =>
  app.request('/assistant', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question }),
  });

describe('POST /api/v1/ai/assistant', () => {
  beforeEach(() => {
    vi.stubEnv('OPENROUTER_MODEL', 'test/model');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('returns 503 AI_UNAVAILABLE when no OpenRouter key is configured', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', '');
    const app = buildApp(makeDb([]));

    const res = await post(app, "What's my fee status?");
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe('AI_UNAVAILABLE');
  });

  it('answers a fee question grounded in the authorized fee tool', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', 'test-key');
    const fetchMock = vi.fn().mockResolvedValueOnce(llmResponse('Your lab fee of 1500 is unpaid.'));
    vi.stubGlobal('fetch', fetchMock);

    const db = makeDb([
      [{ disabledAt: null }],
      [{ id: 'student-1' }],
      [{ feeType: 'lab', amountDue: '1500.00', amountPaid: '0.00', status: 'unpaid', dueDate: '2026-11-05' }],
    ]);
    const app = buildApp(db);

    const res = await post(app, "What's my fee status?");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { answer?: string; tool?: string; grounded?: boolean };
    expect(body.tool).toBe('get_my_fee_status');
    expect(body.grounded).toBe(true);
    expect(body.answer).toContain('unpaid');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
