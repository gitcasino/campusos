// API routes: circulars, fees, audit, dashboard (/api/v1/...).

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth/middleware';
import * as ops from '../services/ops';
import * as scopeLib from '../lib/scope';
import { listQueryFromRequest } from '../lib/pagination';
import { authCtxFor, type RouteVariables } from '../lib/auth-context';
import { publicationStateSchema, uuidSchema as uuid } from '../lib/validation';
import { forbidden } from '../lib/errors';
import type { Env } from '../index';

export function createOpsRoutes() {
  const routes = new Hono<{ Bindings: Env; Variables: RouteVariables }>();
  routes.use('*', requireAuth);

  const pubState = publicationStateSchema;

  // Circulars -------------------------------------------------------------
  const circularSchema = z.object({
    title: z.string().min(1).max(200),
    body: z.string().min(1).max(20000),
    state: pubState.optional(),
    publishedAt: z.string().optional(),
    expiresAt: z.string().optional(),
  });

  routes.get('/circulars', async (c) => {
    const ctx = authCtxFor(c);
    const query = listQueryFromRequest(c);
    const user = c.get('user')!;
    // Students/faculty see only currently-valid published circulars (spec 5.9).
    const filter = user.role === 'admin' ? { state: c.req.query('state') as 'draft' | 'published' | 'archived' | undefined } : { currentlyValidPublished: true };
    return c.json(await ops.listCirculars(ctx, query, filter));
  });

  routes.post('/circulars', requireRole('admin'), zValidator('json', circularSchema), async (c) => {
    const created = await ops.createCircular(authCtxFor(c), c.req.valid('json'));
    return c.json({ circular: created }, 201);
  });

  routes.patch('/circulars/:id', requireRole('admin'), zValidator('json', circularSchema.partial()), zValidator('param', z.object({ id: uuid })), async (c) => {
    const updated = await ops.updateCircular(authCtxFor(c), c.req.valid('param').id, c.req.valid('json'));
    return c.json({ circular: updated });
  });

  routes.delete('/circulars/:id', requireRole('admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    await ops.deleteCircular(authCtxFor(c), c.req.valid('param').id);
    return c.json({ message: 'Circular deleted' });
  });

  // Fees (ledger) -----------------------------------------------------------
  const feeCreateSchema = z.object({
    studentId: uuid,
    feeType: z.string().min(1).max(80),
    academicTerm: z.string().min(1).max(64),
    amountDue: z.number().min(0),
    dueDate: z.string().date(),
    paymentReference: z.string().max(120).optional(),
  });

  const feePatchSchema = z
    .object({
      addPayment: z.number().positive().optional(),
      paymentReference: z.string().max(120).optional(),
      dueDate: z.string().date().optional(),
    })
    .refine((v) => v.addPayment !== undefined || v.paymentReference !== undefined || v.dueDate !== undefined, {
      message: 'Provide addPayment, paymentReference, or dueDate',
    });

  routes.get('/fees', async (c) => {
    const ctx = authCtxFor(c);
    const query = listQueryFromRequest(c);
    const user = c.get('user')!;

    if (user.role === 'admin') {
      return c.json(await ops.listFees(ctx, query, {
        studentId: c.req.query('studentId') || undefined,
        status: (c.req.query('status') as 'unpaid' | 'partially_paid' | 'paid' | 'overdue') || undefined,
        academicTerm: c.req.query('academicTerm') || undefined,
      }));
    }

    if (user.role === 'faculty') {
      throw forbidden('Faculty cannot access fee records');
    }

    // Students see only their own fees.
    const studentId = await scopeLib.studentIdForUser(ctx.db, user.id);
    if (!studentId) return c.json({ data: [], total: 0, page: 1, pageSize: query.pageSize });
    return c.json(await ops.getOwnFees(ctx, studentId, query));
  });

  routes.post('/fees', requireRole('admin'), zValidator('json', feeCreateSchema), async (c) => {
    const created = await ops.createFee(authCtxFor(c), c.req.valid('json'));
    return c.json({ fee: created }, 201);
  });

  routes.patch('/fees/:id', requireRole('admin'), zValidator('json', feePatchSchema), zValidator('param', z.object({ id: uuid })), async (c) => {
    const updated = await ops.patchFee(authCtxFor(c), c.req.valid('param').id, c.req.valid('json'));
    return c.json({ fee: updated });
  });

  routes.delete('/fees/:id', requireRole('admin'), zValidator('param', z.object({ id: uuid })), async (c) => {
    await ops.deleteFee(authCtxFor(c), c.req.valid('param').id);
    return c.json({ message: 'Fee record deleted' });
  });

  // Audit (admin only; no ordinary user sees internal audit/security data) ---
  routes.get('/audit', requireRole('admin'), async (c) => {
    const ctx = authCtxFor(c);
    const query = listQueryFromRequest(c);
    return c.json(await ops.listAudit(ctx, query, {
      action: c.req.query('action') || undefined,
      resourceType: c.req.query('resourceType') || undefined,
    }));
  });

  // Dashboard (role-aware) ----------------------------------------------------
  routes.get('/dashboard', async (c) => {
    const ctx = authCtxFor(c);
    const user = c.get('user')!;

    if (user.role === 'admin') {
      return c.json({ role: 'admin', ...(await ops.adminDashboard(ctx)) });
    }

    if (user.role === 'faculty') {
      const facultyId = await scopeLib.facultyIdForUser(ctx.db, user.id);
      if (!facultyId) {
        return c.json({ role: 'faculty', subjectIds: [], subjectCount: 0, subjects: [], todayClasses: [], pendingGrading: 0, draftResults: 0, upcomingAssignments: [], recentCirculars: [], message: 'No faculty profile linked yet' });
      }
      const dash = await ops.facultyDashboard(ctx, facultyId);
      return c.json({ role: 'faculty', subjectCount: dash.subjectIds.length, ...dash });
    }

    const studentId = await scopeLib.studentIdForUser(ctx.db, user.id);
    if (!studentId) {
      return c.json({ role: 'student', message: 'No student profile linked yet', fees: [], totalDue: 0, totalPaid: 0, recentResults: [] });
    }
    const dash = await ops.studentDashboard(ctx, studentId);
    return c.json({ role: 'student', ...dash });
  });

  // Admin report aggregates (analytics) ---------------------------------------
  routes.get('/dashboard/reports', requireRole('admin'), async (c) => {
    const ctx = authCtxFor(c);
    return c.json(await ops.reportData(ctx));
  });

  // Global search for the navbar (spec.md §4.2; role-scoped server-side) ------
  routes.get('/search', async (c) => {
    const ctx = authCtxFor(c);
    const q = (c.req.query('q') ?? '').trim().slice(0, 100);
    if (q.length < 2) return c.json({ results: [] });
    return c.json({ results: await ops.globalSearch(ctx, q) });
  });

  return routes;
}
