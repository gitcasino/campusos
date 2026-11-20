// Typed application errors with a stable wire format.
// Per spec.md section 22: validation/auth/authz/not-found/conflict/
// business-rule and infrastructure errors are distinguished.

export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(code: string, status: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function unauthorized(message = 'Authentication required') {
  return new AppError('UNAUTHENTICATED', 401, message);
}

export function forbidden(message = 'Insufficient permissions') {
  return new AppError('FORBIDDEN', 403, message);
}

export function notFound(resource = 'Resource') {
  return new AppError('NOT_FOUND', 404, `${resource} not found`);
}

export function conflict(message: string, details?: Record<string, unknown>) {
  return new AppError('CONFLICT', 409, message, details);
}

/** Request-level failure with a stable code (e.g. a missing query parameter). */
export function badRequest(code: string, message: string) {
  return new AppError(code, 400, message);
}

/** Domain/business-rule violation with a stable code (spec.md section 22). */
export function business(code: string, message: string, details?: Record<string, unknown>) {
  return new AppError(code, 422, message, details);
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}
