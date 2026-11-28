import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, errorMessage, get, isAbortError } from './client';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api client error handling', () => {
  it('normalizes ApiError messages', () => {
    expect(errorMessage(new ApiError(400, 'INVALID_REQUEST', 'Invalid request'))).toBe('Invalid request');
  });

  it('normalizes generic Error messages', () => {
    expect(errorMessage(new Error('Network failed'))).toBe('Network failed');
  });

  it('returns a fallback message for unknown errors', () => {
    expect(errorMessage(null)).toBe('Something went wrong');
  });

  it('recognizes abort errors', () => {
    expect(isAbortError(new DOMException('Aborted', 'AbortError'))).toBe(true);
    expect(isAbortError({ name: 'AbortError' })).toBe(true);
    expect(isAbortError(new Error('Network failed'))).toBe(false);
  });
});

describe('api client cancellation', () => {
  it('forwards an AbortSignal to fetch', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(get<{ ok: boolean }>('/api/v1/test', { signal: controller.signal })).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/test',
      expect.objectContaining({ credentials: 'include', signal: controller.signal })
    );
  });
});
