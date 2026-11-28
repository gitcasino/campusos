import type { MiddlewareHandler } from 'hono';
import { RequestTimeoutError, requestDeadlineMs } from '../lib/timeouts';

export interface DeadlineVariables {
  requestId: string;
  requestSignal: AbortSignal;
  requestDeadlineMs: number;
  requestStartedAtMs: number;
}

export function requestDeadline(
  deadlineForPath: (_path: string) => number = requestDeadlineMs
): MiddlewareHandler<{ Variables: DeadlineVariables }> {
  return async (c, next) => {
    const requestStartedAtMs = Date.now();
    const deadlineMs = deadlineForPath(c.req.path);
    const requestId = crypto.randomUUID();
    const controller = new AbortController();
    const upstreamSignal = c.req.raw.signal;

    c.set('requestId', requestId);
    c.set('requestSignal', controller.signal);
    c.set('requestDeadlineMs', deadlineMs);
    c.set('requestStartedAtMs', requestStartedAtMs);

    let timer: ReturnType<typeof setTimeout> | undefined;
    let relayAbort: (() => void) | undefined;

    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        const error = new RequestTimeoutError(deadlineMs);
        controller.abort(error);
        reject(error);
      }, deadlineMs);

      if (upstreamSignal) {
        relayAbort = () => {
          const error = new RequestTimeoutError(deadlineMs, 'client_disconnect');
          controller.abort(error);
          reject(error);
        };
        if (upstreamSignal.aborted) {
          relayAbort();
        } else {
          upstreamSignal.addEventListener('abort', relayAbort, { once: true });
        }
      }
    });

    const work = next();
    try {
      await Promise.race([work, deadline]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (upstreamSignal && relayAbort) {
        upstreamSignal.removeEventListener('abort', relayAbort);
      }
    }
  };
}
