// Unit tests for the structured JSON logger (spec.md §17/§19).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { errorSummary, logDebug, logError, logInfo, logWarn } from './log';

/** Parse the single JSON line written to a console spy. */
function parseLine(spy: MockInstance): Record<string, unknown> {
  expect(spy).toHaveBeenCalledTimes(1);
  const line = spy.mock.calls[0][0];
  expect(typeof line).toBe('string');
  return JSON.parse(line as string) as Record<string, unknown>;
}

describe('log functions', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logDebug writes a debug record to console.log', () => {
    logDebug('req.start');
    const record = parseLine(logSpy);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(record.level).toBe('debug');
    expect(record.event).toBe('req.start');
  });

  it('logInfo writes an info record to console.log', () => {
    logInfo('req.done');
    const record = parseLine(logSpy);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(record.level).toBe('info');
    expect(record.event).toBe('req.done');
  });

  it('logWarn writes a warn record to console.warn', () => {
    logWarn('ai.tool_failed');
    const record = parseLine(warnSpy);
    expect(logSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(record.level).toBe('warn');
    expect(record.event).toBe('ai.tool_failed');
  });

  it('logError writes an error record to console.error', () => {
    logError('db.unavailable');
    const record = parseLine(errorSpy);
    expect(logSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(record.level).toBe('error');
    expect(record.event).toBe('db.unavailable');
  });

  it('emits valid JSON with timestamp, level and event only when no fields given', () => {
    logInfo('ping');
    const record = parseLine(logSpy);
    expect(Object.keys(record).sort()).toEqual(['event', 'level', 'ts']);
    expect(typeof record.ts).toBe('string');
    expect(new Date(record.ts as string).toISOString()).toBe(record.ts);
    expect(record.level).toBe('info');
    expect(record.event).toBe('ping');
  });

  it('defaults fields to an empty object for every level', () => {
    logDebug('a');
    logInfo('b');
    logWarn('c');
    logError('d');
    // debug and info share console.log; warn/error have their own.
    expect(logSpy).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    for (const spy of [logSpy, warnSpy, errorSpy]) {
      for (const call of spy.mock.calls) {
        const record = JSON.parse(call[0] as string) as Record<string, unknown>;
        expect(Object.keys(record).sort()).toEqual(['event', 'level', 'ts']);
      }
    }
  });

  it('preserves caller-provided fields', () => {
    logWarn('ai.tool_failed', { tool: 'get_my_fees', requestId: 'req-42', attempts: 3 });
    const record = parseLine(warnSpy);
    expect(record.level).toBe('warn');
    expect(record.event).toBe('ai.tool_failed');
    expect(record.tool).toBe('get_my_fees');
    expect(record.requestId).toBe('req-42');
    expect(record.attempts).toBe(3);
    expect(typeof record.ts).toBe('string');
  });

  it('includes caller fields alongside the default keys', () => {
    logError('boom', { detail: 'connection refused' });
    const record = parseLine(errorSpy);
    expect(Object.keys(record).sort()).toEqual(['detail', 'event', 'level', 'ts']);
    expect(record.detail).toBe('connection refused');
  });
});

describe('errorSummary', () => {
  it('summarises a standard Error as its message', () => {
    expect(errorSummary(new Error('boom'))).toEqual({ message: 'boom' });
  });

  it('keeps a code property when the Error has one', () => {
    const err = Object.assign(new Error('disk failed'), { code: 'EIO' });
    expect(errorSummary(err)).toEqual({ message: 'disk failed', code: 'EIO' });
  });

  it('omits code when the Error has none', () => {
    const summary = errorSummary(new Error('plain failure'));
    expect(summary).toEqual({ message: 'plain failure' });
    expect(summary).not.toHaveProperty('code');
  });

  it('treats an empty-string code as absent', () => {
    const err = Object.assign(new Error('nope'), { code: '' });
    expect(errorSummary(err)).toEqual({ message: 'nope' });
  });

  it('stringifies non-Error values', () => {
    expect(errorSummary('oops')).toEqual({ message: 'oops' });
    expect(errorSummary(42)).toEqual({ message: '42' });
    expect(errorSummary(null)).toEqual({ message: 'null' });
    expect(errorSummary(undefined)).toEqual({ message: 'undefined' });
  });

  it('stringifies plain objects, even ones shaped like errors', () => {
    expect(errorSummary({})).toEqual({ message: '[object Object]' });
    expect(errorSummary({ code: 'UNAUTHENTICATED' })).toEqual({ message: '[object Object]' });
  });
});
