// Unit tests for the shared list-query schema + pagination helpers.

import { describe, expect, it } from 'vitest';
import { listQueryFromRequest, listQuerySchema, offsetFor, paginate } from './pagination';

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

  it('accepts page and pageSize at their minimum boundaries', () => {
    const parsed = listQuerySchema.parse({ page: '1', pageSize: '1' });
    expect(parsed.page).toBe(1);
    expect(parsed.pageSize).toBe(1);
  });

  it('accepts pageSize at the maximum boundary of 100', () => {
    expect(listQuerySchema.parse({ pageSize: '100' }).pageSize).toBe(100);
  });

  it('rejects decimal page and pageSize values', () => {
    expect(() => listQuerySchema.parse({ page: '1.5' })).toThrow();
    expect(() => listQuerySchema.parse({ pageSize: '2.5' })).toThrow();
  });

  it('rejects negative page and pageSize values', () => {
    expect(() => listQuerySchema.parse({ page: '-1' })).toThrow();
    expect(() => listQuerySchema.parse({ pageSize: '-5' })).toThrow();
  });

  it('accepts an empty search term', () => {
    expect(listQuerySchema.parse({ q: '' }).q).toBe('');
  });

  it('trims surrounding whitespace from the search term', () => {
    expect(listQuerySchema.parse({ q: '  hello campus  ' }).q).toBe('hello campus');
  });

  it('accepts a search term of exactly 200 characters', () => {
    const q = 'x'.repeat(200);
    expect(listQuerySchema.parse({ q }).q).toBe(q);
  });

  it('leaves q undefined when it is not supplied', () => {
    const parsed = listQuerySchema.parse({ page: '2' });
    expect(parsed.page).toBe(2);
    expect(parsed.q).toBeUndefined();
  });

  it('coerces numeric strings but rejects non-coercible page values', () => {
    // Actual z.coerce.number() behaviour: values go through Number().
    expect(listQuerySchema.parse({ page: '2 ' }).page).toBe(2);
    expect(listQuerySchema.parse({ pageSize: '1e1' }).pageSize).toBe(10);
    expect(() => listQuerySchema.parse({ page: null })).toThrow();
    expect(() => listQuerySchema.parse({ page: '' })).toThrow();
    expect(() => listQuerySchema.parse({ page: false })).toThrow();
  });

  it('rejects non-string search terms instead of coercing them', () => {
    expect(() => listQuerySchema.parse({ q: 42 })).toThrow();
    expect(() => listQuerySchema.parse({ q: null })).toThrow();
  });
});

describe('listQueryFromRequest', () => {
  const reader = (params: Record<string, string | undefined>) => ({
    req: { query: (key: string) => params[key] },
  });

  it('reads page, pageSize and q from the request', () => {
    const query = listQueryFromRequest(reader({ page: '3', pageSize: '50', q: 'vis' }));
    expect(query).toEqual({ page: 3, pageSize: 50, q: 'vis' });
  });

  it('applies the defaults when no parameters are supplied', () => {
    expect(listQueryFromRequest(reader({}))).toEqual({
      page: 1,
      pageSize: 20,
      q: undefined,
    });
  });

  it('falls back to the defaults for invalid parameters', () => {
    expect(listQueryFromRequest(reader({ page: '0', pageSize: '999' }))).toEqual({
      page: 1,
      pageSize: 20,
      q: undefined,
    });
  });
});

describe('offsetFor', () => {
  it('computes the offset from page and pageSize', () => {
    expect(offsetFor({ page: 1, pageSize: 20, q: undefined })).toBe(0);
    expect(offsetFor({ page: 3, pageSize: 25, q: undefined })).toBe(50);
  });

  it('computes offsets across multiple page sizes', () => {
    expect(offsetFor({ page: 1, pageSize: 10, q: undefined })).toBe(0);
    expect(offsetFor({ page: 2, pageSize: 10, q: undefined })).toBe(10);
    expect(offsetFor({ page: 5, pageSize: 50, q: undefined })).toBe(200);
    expect(offsetFor({ page: 4, pageSize: 100, q: undefined })).toBe(300);
  });

  it('computes offsets for higher page numbers', () => {
    expect(offsetFor({ page: 7, pageSize: 25, q: undefined })).toBe(150);
    expect(offsetFor({ page: 100, pageSize: 10, q: undefined })).toBe(990);
  });
});

describe('paginate', () => {
  const query = (page: number, pageSize: number) => ({ page, pageSize });

  it('preserves data and pagination metadata for a non-empty page', () => {
    const data = ['a', 'b', 'c'];
    const result = paginate(data, 42, query(1, 20));
    expect(result.data).toBe(data);
    expect(result.pagination).toEqual({ page: 1, pageSize: 20, total: 42, totalPages: 3 });
  });

  it('returns one page for empty data with a zero total', () => {
    const result = paginate([], 0, query(1, 20));
    expect(result.data).toEqual([]);
    expect(result.pagination).toEqual({ page: 1, pageSize: 20, total: 0, totalPages: 1 });
  });

  it('keeps the computed page count for empty data with a non-zero total', () => {
    const result = paginate([], 55, query(1, 20));
    expect(result.data).toEqual([]);
    expect(result.pagination).toEqual({ page: 1, pageSize: 20, total: 55, totalPages: 3 });
  });

  it('computes totalPages for multiple pages', () => {
    expect(paginate([21], 45, query(2, 20)).pagination.totalPages).toBe(3);
    expect(paginate([21], 40, query(2, 20)).pagination.totalPages).toBe(2);
  });

  it('handles a partial final page', () => {
    const data = [41, 42, 43, 44, 45];
    const result = paginate(data, 45, query(3, 20));
    expect(result.data).toHaveLength(5);
    expect(result.pagination).toEqual({ page: 3, pageSize: 20, total: 45, totalPages: 3 });
  });

  it('never reports fewer than one page', () => {
    expect(paginate([], 0, query(1, 100)).pagination.totalPages).toBe(1);
    expect(paginate([], 0, query(1, 1)).pagination.totalPages).toBe(1);
    expect(paginate([], 0, query(5, 20)).pagination.totalPages).toBe(1);
  });
});
