// Unit tests for the shared list-query schema + pagination helpers.

import { describe, expect, it } from 'vitest';
import { listQuerySchema, offsetFor } from './pagination';

describe('listQuerySchema', () => {
  it('applies defaults for empty input', () => {
    const parsed = listQuerySchema.parse({});
    expect(parsed.page).toBe(1);
    expect(parsed.pageSize).toBe(20);
    expect(parsed.q).toBeUndefined();
  });

  it('accepts valid page/pageSize', () => {
    const parsed = listQuerySchema.parse({ page: '3', pageSize: '50', q: 'vis' });
    expect(parsed.page).toBe(3);
    expect(parsed.pageSize).toBe(50);
    expect(parsed.q).toBe('vis');
  });

  it('rejects page below 1', () => {
    expect(() => listQuerySchema.parse({ page: '0' })).toThrow();
  });

  it('rejects pageSize above the maximum', () => {
    expect(() => listQuerySchema.parse({ pageSize: '101' })).toThrow();
  });

  it('rejects non-numeric page', () => {
    expect(() => listQuerySchema.parse({ page: 'ohno' })).toThrow();
  });

  it('rejects oversized search terms', () => {
    expect(() => listQuerySchema.parse({ q: 'x'.repeat(201) })).toThrow();
  });
});

describe('offsetFor', () => {
  it('computes the offset from page and pageSize', () => {
    expect(offsetFor({ page: 1, pageSize: 20, q: undefined })).toBe(0);
    expect(offsetFor({ page: 3, pageSize: 25, q: undefined })).toBe(50);
  });
});
