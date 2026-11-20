// Shared list-query parsing (pagination, search, sorting) per spec.md
// section 8 and the performance guidance in section 42.

import { z } from 'zod';

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(200).optional(),
});

export type ListQuery = z.infer<typeof listQuerySchema>;

/** The part of a request the list-query parser reads. */
export interface QueryReader {
  req: { query: (_key: string) => string | undefined };
}

/**
 * Parses the list query of a request. Invalid values fall back to the
 * defaults instead of failing the request.
 */
export function listQueryFromRequest(c: QueryReader): ListQuery {
  const parsed = listQuerySchema.safeParse({
    page: c.req.query('page'),
    pageSize: c.req.query('pageSize'),
    q: c.req.query('q'),
  });
  return parsed.success ? parsed.data : listQuerySchema.parse({});
}

export function offsetFor(query: ListQuery): number {
  return (query.page - 1) * query.pageSize;
}

export interface Page<T> {
  data: T[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

export function paginate<T>(data: T[], total: number, query: ListQuery): Page<T> {
  return {
    data,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    },
  };
}
