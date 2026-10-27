// Audit logging per spec.md section 6: append-only events for privileged
// and security-sensitive mutations. Secrets must never be written into
// metadata.

import type { Database } from '../db/client';
import { auditEvent } from '@campusos/db';

export interface AuditInput {
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  requestId?: string | null;
  metadata?: Record<string, unknown>;
}

export async function writeAudit(db: Database, input: AuditInput): Promise<void> {
  try {
    await db.insert(auditEvent).values({
      actorUserId: input.actorUserId,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId ?? null,
      requestId: input.requestId ?? null,
      metadata: input.metadata ?? null,
    });
  } catch (err) {
    // Audit failure must not roll back business success, but must be
    // visible in server logs (never leaking secret material).
    console.error('[audit] failed to record event', { action: input.action, err });
  }
}
