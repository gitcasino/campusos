import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { timetableEntry } from '@campusos/db';
import app from '../../src/index';
import type { TimetableAtomicInsert } from '../../src/repositories/schedule';
import { createTimetableEntryAtomically } from '../../src/repositories/schedule';
import { jsonInit, readJson, sessionHeaders } from '../../src/test/http';
import { createSession, postgresUrl, type LocalSession } from './db';
import { seedBase, type BaseFixture } from './fixtures';

vi.hoisted(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const harness = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock('../../src/auth/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/auth/config')>();
  const { getAuthStub } = await import('../../src/test/http');
  return {
    ...actual,
    createAuth: vi.fn(() => getAuthStub()) as unknown as typeof actual.createAuth,
  };
});

vi.mock('../../src/db/client', () => ({
  createDbClient: vi.fn(() => harness.db as never),
}));

interface EntryResponse {
  entry: {
    id: string;
    room: string;
    academicTerm: string;
    section: string | null;
    startTime: string;
    endTime: string;
  };
}

interface ErrorResponse {
  error: { code: string; message: string; requestId: string };
}

let session: LocalSession | undefined;
let fixture: BaseFixture | undefined;

beforeAll(() => {
  process.env.DATABASE_URL = postgresUrl();
  process.env.BETTER_AUTH_SECRET = 'test-secret-that-is-at-least-32-characters!';
  process.env.BETTER_AUTH_URL = 'https://auth.api.test';
  process.env.CORS_ORIGIN = 'https://app.api.test';
  process.env.APP_ENV = 'test';
  session = createSession();
  harness.db = session.db;
});

afterAll(async () => {
  await session?.close();
  vi.restoreAllMocks();
});

beforeEach(async () => {
  vi.clearAllMocks();
  fixture = await seedBase(session!.db);
});

async function insertEntry(overrides: Partial<TimetableAtomicInsert> = {}) {
  const id = overrides.id ?? randomUUID();
  const values: TimetableAtomicInsert = {
    id,
    courseId: fixture!.courseId,
    semester: fixture!.semester,
    subjectId: fixture!.subjectId,
    facultyId: fixture!.facultyId,
    weekday: 'monday',
    startTime: '09:00',
    endTime: '10:00',
    room: 'Room A',
    academicTerm: fixture!.academicTerm,
    section: 'A',
    ...overrides,
  };
  await createTimetableEntryAtomically(session!.db, values);
  return values;
}

async function readEntry(id: string) {
  const rows = await session!.db
    .select()
    .from(timetableEntry)
    .where(eq(timetableEntry.id, id))
    .limit(1);
  return rows[0];
}

async function patchEntry(id: string, body: Record<string, unknown>) {
  return app.request(
    `/api/v1/schedule/timetable/${id}`,
    jsonInit('PATCH', body, sessionHeaders({ role: 'admin', userId: fixture!.adminUserId }))
  );
}

describe('PATCH /api/v1/schedule/timetable/:id at the PostgreSQL boundary', () => {
  it('updates other fields while preserving the academic term', async () => {
    const entry = await insertEntry();

    const res = await patchEntry(entry.id, {
      room: 'Room C',
      startTime: '11:00',
      endTime: '12:00',
      section: 'C',
    });

    expect(res.status).toBe(200);
    const body = await readJson<EntryResponse>(res);
    expect(body.entry).toMatchObject({
      id: entry.id,
      room: 'Room C',
      academicTerm: entry.academicTerm,
      section: 'C',
    });
    await expect(readEntry(entry.id)).resolves.toMatchObject({
      courseId: entry.courseId,
      subjectId: entry.subjectId,
      facultyId: entry.facultyId,
      weekday: entry.weekday,
      room: 'Room C',
      academicTerm: entry.academicTerm,
      section: 'C',
    });
  });

  it('updates an explicit academic term and persists it', async () => {
    const entry = await insertEntry();
    const academicTerm = `${fixture!.academicTerm}-next`;

    const res = await patchEntry(entry.id, { academicTerm });

    expect(res.status).toBe(200);
    const body = await readJson<EntryResponse>(res);
    expect(body.entry.academicTerm).toBe(academicTerm);
    await expect(readEntry(entry.id)).resolves.toMatchObject({
      room: entry.room,
      academicTerm,
    });
  });

  it('rejects an invalid time range without mutating the entry', async () => {
    const entry = await insertEntry();
    const before = await readEntry(entry.id);

    const res = await patchEntry(entry.id, { endTime: '08:30' });

    expect(res.status).toBe(422);
    await expect(readJson<ErrorResponse>(res)).resolves.toMatchObject({
      error: { code: 'INVALID_TIME_RANGE' },
    });
    await expect(readEntry(entry.id)).resolves.toMatchObject({
      startTime: before.startTime,
      endTime: before.endTime,
      room: before.room,
      academicTerm: before.academicTerm,
    });
  });

  it('rejects a timetable conflict without mutating the entry', async () => {
    const first = await insertEntry({ room: 'Room A', section: 'A' });
    const second = await insertEntry({
      subjectId: fixture!.secondSubjectId,
      facultyId: fixture!.secondFacultyId,
      startTime: '09:30',
      endTime: '10:30',
      room: 'Room B',
      section: 'B',
    });

    const res = await patchEntry(second.id, { section: first.section });

    expect(res.status).toBe(422);
    await expect(readJson<ErrorResponse>(res)).resolves.toMatchObject({
      error: { code: 'TIMETABLE_CONFLICT' },
    });
    await expect(readEntry(second.id)).resolves.toMatchObject({
      room: second.room,
      academicTerm: second.academicTerm,
      section: 'B',
    });
  });
});
