import type { MiddlewareHandler } from 'hono';
import { logInfo } from '../lib/log';
import {
  isTimeoutError,
  RequestTimeoutError,
  timeoutKind,
} from '../lib/timeouts';
import type { DeadlineVariables } from './deadline';

type RouteSource = {
  req: {
    path: string;
    readonly routePath?: string;
  };
};

type ResponseSource = {
  res: Response;
  error?: unknown;
};

const UUID_SEGMENT =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_SEGMENT = /^\d+$/;
const LONG_OPAQUE_SEGMENT = /^[A-Za-z0-9_-]{24,}$/;
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

let activeRequests = 0;
let peakActiveRequests = 0;

function pathnameOf(value: string): string {
  return value.split(/[?#]/, 1)[0] ?? '';
}

function normalizeSegment(segment: string): string {
  if (segment === '*') return '*';
  if (segment.startsWith(':')) {
    const name = segment.slice(1).replace(/[^A-Za-z0-9_]/g, '');
    return name ? `:${name}` : ':id';
  }
  if (
    UUID_SEGMENT.test(segment) ||
    NUMERIC_SEGMENT.test(segment) ||
    LONG_OPAQUE_SEGMENT.test(segment) ||
    !SAFE_SEGMENT.test(segment)
  ) {
    return ':id';
  }
  return segment;
}

export function lowCardinalityRoute(
  rawPath: string,
  registeredPath?: string
): string {
  const registered = registeredPath ? pathnameOf(registeredPath) : '';
  if (!registered.startsWith('/')) return 'unmatched';

  const segments = registered
    .slice(1)
    .split('/')
    .filter(Boolean)
    .map(normalizeSegment);
  if (segments.length === 0) {
    return pathnameOf(rawPath) === '/' ? '/' : 'unmatched';
  }
  return `/${segments.join('/')}`;
}

export function requestRoute(c: RouteSource): string {
  let registeredPath: string | undefined;
  try {
    registeredPath = c.req.routePath;
  } catch {
    registeredPath = undefined;
  }
  return lowCardinalityRoute(c.req.path, registeredPath);
}

export function requestElapsedMs(startedAtMs?: number): number {
  if (typeof startedAtMs !== 'number') return 0;
  return Math.max(0, Math.round(Date.now() - startedAtMs));
}

export function requestTelemetryCounts(): {
  activeRequests: number;
  peakActiveRequests: number;
} {
  return { activeRequests, peakActiveRequests };
}

function errorCodeOf(error: unknown): string | undefined {
  if (isTimeoutError(error)) {
    const kind = timeoutKind(error);
    if (kind === 'ai-provider') return 'AI_PROVIDER_TIMEOUT';
    if (kind === 'database') return 'DATABASE_TIMEOUT';
    return 'REQUEST_TIMEOUT';
  }

  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code ? code : undefined;
}

function timeoutOutcome(error: unknown): 'timeout' | 'client_disconnect' | undefined {
  if (error instanceof RequestTimeoutError) {
    return error.kind === 'client_disconnect' ? 'client_disconnect' : 'timeout';
  }
  return isTimeoutError(error) ? 'timeout' : undefined;
}

function outcomeOf(
  status: number,
  error: unknown,
  abortOutcome: 'timeout' | 'client_disconnect' | undefined,
  errorCode: string | undefined
): string {
  if (abortOutcome) return abortOutcome;
  if (timeoutOutcome(error) || errorCode?.endsWith('TIMEOUT')) return 'timeout';
  if (status >= 500) return 'server_error';
  if (status >= 400) return 'client_error';
  if (error) return 'error';
  return 'success';
}

function statusOf(c: ResponseSource, error: unknown, aborted: boolean): number {
  if (aborted) return 504;

  let status: number;
  try {
    status = c.res.status;
  } catch {
    status = error ? 500 : 200;
  }
  if (status === 200 && error) return 500;
  return status;
}

export function requestTelemetry(): MiddlewareHandler<{
  Variables: DeadlineVariables;
}> {
  return async (c, next) => {
    const requestId = c.get('requestId');
    const signal = c.get('requestSignal');
    const deadlineMs = c.get('requestDeadlineMs');
    const startedAtMs = c.get('requestStartedAtMs');
    const effectiveStartedAtMs =
      typeof startedAtMs === 'number' ? startedAtMs : Date.now();

    activeRequests += 1;
    peakActiveRequests = Math.max(peakActiveRequests, activeRequests);
    const activeAtCompletion = activeRequests;
    const peakAtCompletion = peakActiveRequests;

    c.header('X-Request-Id', requestId);

    let workSettled = false;
    let caughtError: unknown;
    let removeAbortListener: () => void = () => undefined;

    const work = (async () => {
      await next();
      workSettled = true;
    })();
    void work.catch(() => undefined);

    const aborted = new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const listener = () => {
        if (!workSettled) resolve();
      };
      signal.addEventListener('abort', listener, { once: true });
      removeAbortListener = () => signal.removeEventListener('abort', listener);
    });

    try {
      await Promise.race([work, aborted]);
    } catch (err) {
      caughtError = err;
    } finally {
      removeAbortListener();

      const observedError = caughtError ?? c.error;
      const abortedBeforeCompletion = !workSettled && signal.aborted;
      const abortOutcome = abortedBeforeCompletion
        ? timeoutOutcome(signal.reason)
        : undefined;
      const status = statusOf(c, observedError, abortedBeforeCompletion);
      const errorCode =
        errorCodeOf(abortOutcome ? signal.reason : observedError) ??
        (abortedBeforeCompletion ? 'REQUEST_TIMEOUT' : undefined);
      const durationMs = requestElapsedMs(effectiveStartedAtMs);
      const effectiveDeadlineMs =
        typeof deadlineMs === 'number' && deadlineMs > 0 ? deadlineMs : 0;
      const deadlineUtilization = effectiveDeadlineMs
        ? Number((durationMs / effectiveDeadlineMs).toFixed(3))
        : 0;

      try {
        c.res.headers.set('X-Request-Id', requestId);
      } catch {
        c.header('X-Request-Id', requestId);
      }

      try {
        logInfo('request.completed', {
          requestId,
          method: c.req.method,
          route: requestRoute(c),
          status,
          outcome: outcomeOf(
            status,
            observedError,
            abortOutcome,
            errorCode
          ),
          durationMs,
          deadlineMs: effectiveDeadlineMs,
          deadlineUtilization,
          ...(errorCode ? { errorCode } : {}),
          aborted: abortedBeforeCompletion,
          activeRequests: activeAtCompletion,
          peakActiveRequests: peakAtCompletion,
        });
      } finally {
        activeRequests -= 1;
      }
    }
  };
}
