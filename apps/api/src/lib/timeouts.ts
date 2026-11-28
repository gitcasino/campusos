import type { Context } from 'hono';

export const AI_PROVIDER_TIMEOUT_MS = 20_000;

export const REQUEST_DEADLINES = {
  defaultMs: 30_000,
  healthMs: 5_000,
  rateLimitCleanupMs: 60_000,
  aiAssistantMs: 120_000,
} as const;

export const DATABASE_DEADLINES = {
  statementMs: 10_000,
  lockMs: 5_000,
} as const;

export const HEALTH_TIMEOUT_PATHS = new Set([
  '/health',
  '/health/db',
  '/health/db/details',
]);

export const RATE_LIMIT_CLEANUP_TIMEOUT_PATH = '/api/v1/internal/rate-limit-cleanup';
export const AI_ASSISTANT_TIMEOUT_PATH = '/api/v1/ai/assistant';

export function requestDeadlineMs(path: string): number {
  if (HEALTH_TIMEOUT_PATHS.has(path)) return REQUEST_DEADLINES.healthMs;
  if (path === RATE_LIMIT_CLEANUP_TIMEOUT_PATH) return REQUEST_DEADLINES.rateLimitCleanupMs;
  if (path === AI_ASSISTANT_TIMEOUT_PATH) return REQUEST_DEADLINES.aiAssistantMs;
  return REQUEST_DEADLINES.defaultMs;
}

export class RequestTimeoutError extends Error {
  readonly kind: 'deadline' | 'client_disconnect';
  readonly deadlineMs: number;

  constructor(deadlineMs: number, kind: 'deadline' | 'client_disconnect' = 'deadline') {
    super(kind === 'deadline' ? 'Request deadline exceeded' : 'Client disconnected');
    this.name = 'RequestTimeoutError';
    this.kind = kind;
    this.deadlineMs = deadlineMs;
  }
}

export class AiProviderTimeoutError extends Error {
  constructor() {
    super('AI provider deadline exceeded');
    this.name = 'AiProviderTimeoutError';
  }
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

function errorName(error: unknown): string | undefined {
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' ? name : undefined;
}

function isDatabaseTimeout(error: unknown): boolean {
  const code = errorCode(error);
  return code === '57014' || code === '55P03';
}

export function isTimeoutError(error: unknown): boolean {
  if (
    error instanceof RequestTimeoutError ||
    error instanceof AiProviderTimeoutError ||
    isDatabaseTimeout(error)
  ) {
    return true;
  }
  const name = errorName(error);
  return name === 'AbortError' || name === 'TimeoutError';
}

export function timeoutKind(error: unknown): 'request' | 'ai-provider' | 'database' {
  if (error instanceof AiProviderTimeoutError) return 'ai-provider';
  if (isDatabaseTimeout(error)) return 'database';
  return 'request';
}

export function timeoutErrorResponse(c: Context, error: unknown): Response | null {
  if (!isTimeoutError(error)) return null;
  const kind = timeoutKind(error);
  const code =
    kind === 'ai-provider'
      ? 'AI_PROVIDER_TIMEOUT'
      : kind === 'database'
        ? 'DATABASE_TIMEOUT'
        : 'REQUEST_TIMEOUT';
  const message =
    kind === 'ai-provider'
      ? 'The AI provider took too long to respond'
      : kind === 'database'
        ? 'A database operation timed out'
        : 'Request deadline exceeded';

  return c.json(
    {
      error: {
        code,
        message,
        requestId: c.get('requestId') || 'unknown',
      },
    },
    504
  );
}
