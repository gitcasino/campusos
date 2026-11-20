// Unit tests for typed application errors (spec.md section 22).

import { describe, expect, it } from 'vitest';
import {
  AppError,
  badRequest,
  business,
  conflict,
  forbidden,
  isAppError,
  notFound,
  unauthorized,
} from './errors';

describe('AppError', () => {
  it('is an Error subclass named AppError', () => {
    const err = new AppError('SOME_CODE', 418, 'teapot');
    expect(err).toBeInstanceOf(AppError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('AppError');
    expect(err.message).toBe('teapot');
    expect(err.code).toBe('SOME_CODE');
    expect(err.status).toBe(418);
    expect(err.details).toBeUndefined();
  });

  it('keeps provided details', () => {
    const err = new AppError('CODE', 400, 'msg', { field: 'email' });
    expect(err.details).toEqual({ field: 'email' });
  });
});

describe('unauthorized', () => {
  it('uses the default message', () => {
    const err = unauthorized();
    expect(err.code).toBe('UNAUTHENTICATED');
    expect(err.status).toBe(401);
    expect(err.message).toBe('Authentication required');
    expect(err.details).toBeUndefined();
  });

  it('accepts a custom message', () => {
    expect(unauthorized('Session expired').message).toBe('Session expired');
  });
});

describe('forbidden', () => {
  it('uses the default message', () => {
    const err = forbidden();
    expect(err.code).toBe('FORBIDDEN');
    expect(err.status).toBe(403);
    expect(err.message).toBe('Insufficient permissions');
    expect(err.details).toBeUndefined();
  });

  it('accepts a custom message', () => {
    expect(forbidden('Faculty only').message).toBe('Faculty only');
  });
});

describe('notFound', () => {
  it('names the default resource', () => {
    const err = notFound();
    expect(err.code).toBe('NOT_FOUND');
    expect(err.status).toBe(404);
    expect(err.message).toBe('Resource not found');
    expect(err.details).toBeUndefined();
  });

  it('names a custom resource', () => {
    expect(notFound('Student').message).toBe('Student not found');
    expect(notFound('Timetable slot').message).toBe('Timetable slot not found');
  });
});

describe('conflict', () => {
  it('carries the message and status', () => {
    const err = conflict('Already enrolled');
    expect(err.code).toBe('CONFLICT');
    expect(err.status).toBe(409);
    expect(err.message).toBe('Already enrolled');
    expect(err.details).toBeUndefined();
  });

  it('preserves provided details', () => {
    const err = conflict('Already enrolled', { courseCode: 'CS101' });
    expect(err.details).toEqual({ courseCode: 'CS101' });
  });
});

describe('badRequest', () => {
  it('carries the caller-supplied code and 400 status', () => {
    const err = badRequest('MISSING_ASSIGNMENT', 'assignmentId query parameter is required');
    expect(err.code).toBe('MISSING_ASSIGNMENT');
    expect(err.status).toBe(400);
    expect(err.message).toBe('assignmentId query parameter is required');
    expect(err.details).toBeUndefined();
  });
});

describe('business', () => {
  it('uses the caller-supplied code and 422 status', () => {
    const err = business('FEE_ALREADY_PAID', 'Fee already settled');
    expect(err.code).toBe('FEE_ALREADY_PAID');
    expect(err.status).toBe(422);
    expect(err.message).toBe('Fee already settled');
    expect(err.details).toBeUndefined();
  });

  it('supports custom codes and details together', () => {
    const err = business('ENROLLMENT_CLOSED', 'Term is closed', { termId: '2026-27/even' });
    expect(err.code).toBe('ENROLLMENT_CLOSED');
    expect(err.status).toBe(422);
    expect(err.details).toEqual({ termId: '2026-27/even' });
  });
});

describe('isAppError', () => {
  it('returns true for AppError instances', () => {
    expect(isAppError(unauthorized())).toBe(true);
    expect(isAppError(new AppError('X', 400, 'y'))).toBe(true);
  });

  it('returns false for other values', () => {
    expect(isAppError(new Error('plain'))).toBe(false);
    expect(isAppError('UNAUTHENTICATED')).toBe(false);
    expect(isAppError(null)).toBe(false);
    expect(isAppError(undefined)).toBe(false);
    expect(isAppError({ code: 'UNAUTHENTICATED', status: 401 })).toBe(false);
  });
});
