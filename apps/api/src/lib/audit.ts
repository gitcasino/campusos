import { sql, type SQL } from 'drizzle-orm';
import { auditEvent } from '@campusos/db';
import type { AtomicStatement } from '../db/batch';
import type { Database } from '../db/client';
import { errorSummary, logWarn } from './log';

export interface AuditInput {
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  requestId?: string | null;
  role?: string | null;
  outcome?: 'success' | 'failure' | 'denied' | 'info';
  metadata?: Record<string, unknown>;
}

export interface PreparedAuditEvent {
  id: string;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string | null;
  metadata: Record<string, unknown> | null;
}

export class AuditValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuditValidationError';
  }
}

export class AuditPersistenceError extends Error {
  constructor() {
    super('Audit event could not be persisted');
    this.name = 'AuditPersistenceError';
  }
}

const ACTION_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+){0,2}$/;
const RESOURCE_PATTERN = /^[a-z][a-z0-9_]*$/;
const SENSITIVE_KEY = /(pass(word|phrase)?|secret|token|cookie|authorization|bearer|credential|private|api[_-]?key|email|phone|mobile|address|dob|birth|ssn|payload|body|raw)/i;
const MAX_STRING = 200;
const MAX_ARRAY = 25;
const MAX_DEPTH = 4;
const MAX_KEYS = 40;
const MAX_JSON_BYTES = 4096;

function hasControlCharacters(value: string): boolean {
  return Array.from(value).some((char) => {
    const code = char.charCodeAt(0);
    return code <= 31 || code === 127;
  });
}

function assertLabel(value: string, field: string, pattern: RegExp) {
  if (!pattern.test(value) || value.length > 100 || hasControlCharacters(value)) {
    throw new AuditValidationError(`Invalid audit ${field}`);
  }
}

function assertIdentifier(value: string | null | undefined, field: string) {
  if (value === undefined || value === null) return;
  if (typeof value !== 'string' || value.length === 0 || value.length > 200 || hasControlCharacters(value)) {
    throw new AuditValidationError(`Invalid audit ${field}`);
  }
}

function cleanString(value: string): string {
  const withoutControl = Array.from(value).map((char) => {
    const code = char.charCodeAt(0);
    return code < 32 || code === 127 ? '?' : char;
  }).join('');
  if (withoutControl.length <= MAX_STRING) return withoutControl;
  return `${withoutControl.slice(0, MAX_STRING - 12)}...[truncated]`;
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (value === null) return null;
  if (typeof value === 'string') {
    if (/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value)) return '[redacted]';
    return cleanString(value);
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_DEPTH) return '[depth-limit]';
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY).map((item) => sanitizeValue(item, depth + 1));
    return value.length > MAX_ARRAY ? [...items, `[${value.length - MAX_ARRAY} more items]`] : items;
  }
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {};
    let count = 0;
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (count >= MAX_KEYS) {
        result.__truncated__ = true;
        break;
      }
      if (SENSITIVE_KEY.test(key)) continue;
      result[cleanString(key).slice(0, 60)] = sanitizeValue(item, depth + 1);
      count += 1;
    }
    return result;
  }
  return null;
}

function sanitizeMetadata(metadata: Record<string, unknown> | undefined, input: AuditInput) {
  const enriched: Record<string, unknown> = { ...(metadata ?? {}) };
  if (input.role) enriched.role = input.role;
  if (input.outcome) enriched.outcome = input.outcome;
  if (Object.keys(enriched).length === 0) return null;
  const sanitized = sanitizeValue(enriched, 0) as Record<string, unknown>;
  if (JSON.stringify(sanitized).length <= MAX_JSON_BYTES) return sanitized;
  const minimal = sanitizeValue({
    role: input.role,
    outcome: input.outcome,
    __truncated__: true,
  }, 0) as Record<string, unknown>;
  return minimal;
}

function fnv1a(value: string, seed: number): number {
  let hash = seed >>> 0;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function deterministicId(event: Omit<PreparedAuditEvent, 'id'> & { requestId: string | null; outcome?: AuditInput['outcome'] }): string {
  if (!event.requestId) return crypto.randomUUID();
  const serialized = JSON.stringify([
    event.requestId,
    event.actorUserId,
    event.action,
    event.resourceType,
    event.resourceId,
    event.outcome ?? 'success',
    event.metadata,
  ]);
  const parts = [
    fnv1a(serialized, 0x811c9dc5),
    fnv1a(Array.from(serialized).reverse().join(''), 0x01000193),
    fnv1a(`${serialized}:2`, 0x9e3779b9),
    fnv1a(`${serialized}:3`, 0x85ebca6b),
  ];
  const hash = parts.map((part) => part.toString(16).padStart(8, '0')).join('');
  const variant = '89ab'[parts[2] & 0x3];
  const uuidHash = `${hash.slice(0, 12)}5${hash.slice(13, 16)}${variant}${hash.slice(17)}`;
  return `${uuidHash.slice(0, 8)}-${uuidHash.slice(8, 12)}-${uuidHash.slice(12, 16)}-${uuidHash.slice(16, 20)}-${uuidHash.slice(20)}`;
}

export function prepareAuditEvent(input: AuditInput): PreparedAuditEvent {
  assertLabel(input.action, 'action', ACTION_PATTERN);
  assertLabel(input.resourceType, 'resourceType', RESOURCE_PATTERN);
  assertIdentifier(input.actorUserId, 'actor user id');
  assertIdentifier(input.resourceId, 'resource id');
  assertIdentifier(input.requestId, 'request id');
  assertIdentifier(input.role, 'role');
  const base = {
    actorUserId: input.actorUserId ?? null,
    action: input.action,
    resourceType: input.resourceType,
    resourceId: input.resourceId ?? null,
    requestId: input.requestId ?? null,
    metadata: sanitizeMetadata(input.metadata, input),
  };
  return {
    id: deterministicId({ ...base, outcome: input.outcome }),
    ...base,
  };
}

function castUuid(value: string | null): SQL {
  return value ? sql`${value}::uuid` : sql`null::uuid`;
}

export function auditInsertStatement(db: Database, input: AuditInput, guard: SQL = sql`true`): AtomicStatement {
  const event = prepareAuditEvent(input);
  const metadata = event.metadata ? sql`${JSON.stringify(event.metadata)}::jsonb` : sql`null::jsonb`;
  return db.execute(sql`
    insert into ${auditEvent} (
      "id", "actor_user_id", "action", "resource_type", "resource_id", "request_id", "metadata", "created_at"
    )
    select ${event.id}::uuid, ${castUuid(event.actorUserId)}, ${event.action}, ${event.resourceType},
      ${event.resourceId}, ${event.requestId}, ${metadata}, now()
    where ${guard}
    on conflict ("id") do nothing
  `);
}

export function auditFromContext(
  ctx: { actorUserId: string | null; requestId: string | null; role?: string | null },
  input: Omit<AuditInput, 'actorUserId' | 'requestId' | 'role'>
): AuditInput {
  return {
    actorUserId: ctx.actorUserId,
    requestId: ctx.requestId,
    role: ctx.role ?? null,
    outcome: input.outcome ?? 'success',
    ...input,
  };
}

export async function writeAudit(db: Database, input: AuditInput): Promise<void> {
  const event = prepareAuditEvent(input);
  try {
    await db.insert(auditEvent).values(event);
  } catch (err) {
    logWarn('audit.write_failed', {
      action: event.action,
      requestId: event.requestId,
      ...errorSummary(err),
    });
    throw new AuditPersistenceError();
  }
}

export async function writeBestEffortAudit(db: Database | undefined, input: AuditInput): Promise<boolean> {
  if (!db) return false;
  try {
    await writeAudit(db, input);
    return true;
  } catch {
    return false;
  }
}
