import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { circular } from '@campusos/db';
import type { Database } from '../../src/db/client';
import type { AuthCtx } from '../../src/lib/auth-context';
import {
  getCircularById,
  getVisibleCircularById,
  listCirculars,
  listPublishedCircularFeeds,
} from '../../src/repositories/ops';
import { adminDashboard, facultyDashboard, globalSearch } from '../../src/services/ops';
import { createSession, postgresUrl, type LocalSession } from './db';
import { adminCtx, seedBase, studentCtx, type BaseFixture } from './fixtures';

let session: LocalSession | undefined;
let fixture: BaseFixture | undefined;
const tag = randomUUID().slice(0, 8);

const titles = {
  future: `${tag} future`,
  visible: `${tag} visible`,
  nullPublished: `${tag} null-published`,
  expired: `${tag} expired`,
  draftFuture: `${tag} draft-future`,
  draftVisible: `${tag} draft-visible`,
  archived: `${tag} archived`,
};

const ids: Record<keyof typeof titles, string> = {
  future: '',
  visible: '',
  nullPublished: '',
  expired: '',
  draftFuture: '',
  draftVisible: '',
  archived: '',
};

type CircularTime = Date | SQL<Date> | null;

async function seedCircular(
  title: string,
  state: 'draft' | 'published' | 'archived',
  publishedAt?: CircularTime,
  expiresAt?: CircularTime
) {
  const id = randomUUID();
  await session!.db.insert(circular).values({
    id,
    title,
    body: 'SEC-03 integration body',
    authorId: fixture!.adminUserId,
    state,
    publishedAt,
    expiresAt,
  });
  return id;
}

beforeAll(async () => {
  process.env.DATABASE_URL = postgresUrl();
  session = createSession();
  fixture = await seedBase(session.db);
  ids.future = await seedCircular(
    titles.future,
    'published',
    sql<Date>`now() + interval '1 hour'`,
    sql<Date>`now() + interval '2 hours'`
  );
  ids.visible = await seedCircular(titles.visible, 'published', sql<Date>`now() - interval '1 hour'`);
  ids.nullPublished = await seedCircular(titles.nullPublished, 'published');
  ids.expired = await seedCircular(
    titles.expired,
    'published',
    sql<Date>`now() - interval '2 hours'`,
    sql<Date>`now() - interval '1 hour'`
  );
  ids.draftFuture = await seedCircular(titles.draftFuture, 'draft', sql<Date>`now() + interval '1 hour'`);
  ids.draftVisible = await seedCircular(titles.draftVisible, 'draft', sql<Date>`now() - interval '1 hour'`);
  ids.archived = await seedCircular(titles.archived, 'archived', sql<Date>`now() - interval '1 hour'`);
});

afterAll(async () => {
  await session?.close();
});

describe('circular publication visibility at the PostgreSQL boundary', () => {
  it('hides future publication times from non-admin lists, counts, and search', async () => {
    const page = await listCirculars(
      session!.db,
      { page: 1, pageSize: 50 },
      { currentlyValidPublished: true }
    );
    const pageTitles = page.rows.map((row) => row.title);

    expect(pageTitles).toContain(titles.visible);
    expect(pageTitles).toContain(titles.nullPublished);
    expect(pageTitles).not.toContain(titles.future);
    expect(pageTitles).not.toContain(titles.expired);
    expect(pageTitles).not.toContain(titles.draftVisible);
    expect(pageTitles).not.toContain(titles.draftFuture);
    expect(pageTitles).not.toContain(titles.archived);
    expect(page.total).toBe(pageTitles.length);

    const firstPage = await listCirculars(
      session!.db,
      { page: 1, pageSize: 1 },
      { currentlyValidPublished: true }
    );
    const secondPage = await listCirculars(
      session!.db,
      { page: 2, pageSize: 1 },
      { currentlyValidPublished: true }
    );
    const paginatedTitles = [...firstPage.rows, ...secondPage.rows].map((row) => row.title);
    expect(firstPage.rows).toHaveLength(1);
    expect(secondPage.rows).toHaveLength(1);
    expect(paginatedTitles).toEqual(expect.arrayContaining([titles.visible, titles.nullPublished]));
    expect(paginatedTitles).not.toContain(titles.future);
    expect(firstPage.total).toBe(2);
    expect(secondPage.total).toBe(2);

    const futureSearch = await listCirculars(
      session!.db,
      { page: 1, pageSize: 10, q: titles.future },
      { currentlyValidPublished: true }
    );
    expect(futureSearch.rows).toEqual([]);
    expect(futureSearch.total).toBe(0);

    const visibleSearch = await listCirculars(
      session!.db,
      { page: 1, pageSize: 10, q: titles.visible },
      { currentlyValidPublished: true }
    );
    expect(visibleSearch.rows.map((row) => row.title)).toContain(titles.visible);
  });

  it('hides future publication times from admin state filters while preserving state semantics', async () => {
    const published = await listCirculars(session!.db, { page: 1, pageSize: 50 }, { state: 'published' });
    const publishedTitles = published.rows.map((row) => row.title);
    expect(publishedTitles).toContain(titles.visible);
    expect(publishedTitles).toContain(titles.nullPublished);
    expect(publishedTitles).toContain(titles.expired);
    expect(publishedTitles).not.toContain(titles.future);

    const drafts = await listCirculars(session!.db, { page: 1, pageSize: 50 }, { state: 'draft' });
    const draftTitles = drafts.rows.map((row) => row.title);
    expect(draftTitles).toContain(titles.draftVisible);
    expect(draftTitles).not.toContain(titles.draftFuture);

    const archived = await listCirculars(session!.db, { page: 1, pageSize: 50 }, { state: 'archived' });
    expect(archived.rows.map((row) => row.title)).toContain(titles.archived);

    const unfiltered = await listCirculars(session!.db, { page: 1, pageSize: 50 });
    const unfilteredTitles = unfiltered.rows.map((row) => row.title);
    expect(unfilteredTitles).not.toContain(titles.future);
    expect(unfilteredTitles).not.toContain(titles.draftFuture);
    expect(unfilteredTitles).toContain(titles.visible);
  });

  it('hides future publication times from dashboards and global search', async () => {
    const admin = await adminDashboard(adminCtx(session!.db, fixture!));
    const adminTitles = admin.recentCirculars.map((row) => row.title);
    expect(adminTitles).toContain(titles.visible);
    expect(adminTitles).not.toContain(titles.future);
    expect(adminTitles).not.toContain(titles.draftFuture);

    const facultyCtx: AuthCtx = {
      db: session!.db,
      actorUserId: fixture!.facultyUserId,
      requestId: randomUUID(),
      role: 'faculty',
    };
    const faculty = await facultyDashboard(facultyCtx, fixture!.facultyId);
    const facultyTitles = faculty.recentCirculars.map((row) => row.title);
    expect(facultyTitles).toContain(titles.visible);
    expect(facultyTitles).not.toContain(titles.future);

    const futureSearch = await globalSearch(studentCtx(session!.db, fixture!), titles.future);
    expect(futureSearch.filter((row) => row.type === 'circular')).toEqual([]);

    const visibleSearch = await globalSearch(studentCtx(session!.db, fixture!), titles.visible);
    expect(visibleSearch.some((row) => row.type === 'circular' && row.label === titles.visible)).toBe(true);
  });

  it('protects direct detail reads without changing raw write-side lookup', async () => {
    await expect(getVisibleCircularById(session!.db, ids.future)).resolves.toBeNull();
    await expect(getVisibleCircularById(session!.db, ids.draftFuture)).resolves.toBeNull();
    await expect(getVisibleCircularById(session!.db, ids.expired)).resolves.toBeNull();
    await expect(getVisibleCircularById(session!.db, ids.visible)).resolves.toMatchObject({
      id: ids.visible,
      state: 'published',
    });
    await expect(getCircularById(session!.db, ids.future)).resolves.toMatchObject({
      id: ids.future,
      title: titles.future,
    });
  });

  it('treats now() as the inclusive publication boundary without sleeping', async () => {
    await session!.db.transaction(async (tx) => {
      const id = randomUUID();
      await tx.insert(circular).values({
        id,
        title: `${tag} boundary`,
        body: 'SEC-03 integration body',
        authorId: fixture!.adminUserId,
        state: 'published',
        publishedAt: sql<Date>`now()`,
      });

      const visible = await getVisibleCircularById(tx as unknown as Database, id);
      expect(visible?.id).toBe(id);
    });
  });

  it('exposes only currently publishable circulars through the AI feed query', async () => {
    const feeds = await listPublishedCircularFeeds(session!.db, 50);
    const feedTitles = feeds.map((row) => row.title);

    expect(feedTitles).toContain(titles.visible);
    expect(feedTitles).toContain(titles.nullPublished);
    expect(feedTitles).not.toContain(titles.future);
    expect(feedTitles).not.toContain(titles.expired);
    expect(feedTitles).not.toContain(titles.draftVisible);
    expect(feedTitles).not.toContain(titles.draftFuture);
    expect(feedTitles).not.toContain(titles.archived);
  });
});
