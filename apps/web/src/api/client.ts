// Shared API client: every request goes through here so authorization
// cookies are always attached and errors surface with their stable codes.

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

interface ApiErrorBody {
  error?: { code?: string; message?: string };
  message?: string;
}

export interface ApiRequestOptions {
  signal?: AbortSignal;
}

export function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'name' in err && err.name === 'AbortError';
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    credentials: 'include',
    headers: init.body ? { 'Content-Type': 'application/json' } : undefined,
    ...init,
  });

  if (!response.ok) {
    let body: ApiErrorBody = {};
    try {
      body = (await response.json()) as ApiErrorBody;
    } catch {
      // Non-JSON error payload (e.g. proxy or gateway error).
    }
    const code = body.error?.code ?? `HTTP_${response.status}`;
    const message = body.error?.message ?? body.message ?? 'Request failed';
    throw new ApiError(response.status, code, message);
  }

  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

export const get = <T>(path: string, options: ApiRequestOptions = {}) => api<T>(path, options);
export const post = <T>(path: string, data: unknown, options: ApiRequestOptions = {}) =>
  api<T>(path, { ...options, method: 'POST', body: JSON.stringify(data) });
export const patch = <T>(path: string, data: unknown, options: ApiRequestOptions = {}) =>
  api<T>(path, { ...options, method: 'PATCH', body: JSON.stringify(data) });
export const del = <T>(path: string, options: ApiRequestOptions = {}) => api<T>(path, { ...options, method: 'DELETE' });

// ---------------------------------------------------------------------
// Shared list response + pagination types (spec.md section 8)
// ---------------------------------------------------------------------

export interface ListResponse<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    return err.message;
  }
  if (err instanceof Error) {
    return err.message;
  }
  return 'Something went wrong';
}
