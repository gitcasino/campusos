import { describe, expect, it } from 'vitest';
import { ApiError, errorMessage } from './client';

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
});
