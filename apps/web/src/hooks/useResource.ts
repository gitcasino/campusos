// useResource / useEndpoint — shared fetching hooks with pagination.
// Fetches kick off in a microtask so effects stay side-effect-light and
// state updates happen asynchronously (react-hooks lint rules).

import { useCallback, useEffect, useState } from 'react';
import { ApiError, errorMessage, get, isAbortError, type ListResponse } from '../api/client';

export interface UseResourceOptions {
  /** Extra filter query params; serialized for change detection. */
  filters?: Record<string, string | number | undefined>;
  /** Skip fetching. */
  enabled?: boolean;
}

export interface ResourceState<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  loading: boolean;
  error: string | null;
  errorCode: string | null;
  refresh: () => void;
  setPage: (page: number) => void;
  setPageSize: (size: number) => void;
  setSearch: (q: string) => void;
}

export function useResource<T>(path: string, options: UseResourceOptions = {}): ResourceState<T> {
  const filtersKey = JSON.stringify(options.filters ?? {});
  const enabled = options.enabled !== false;

  const [page, setPageState] = useState(1);
  const [search, setSearchState] = useState<string | undefined>(undefined);
  const [data, setData] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSizeState] = useState(20);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const controller = new AbortController();

    Promise.resolve().then(() => {
      if (cancelled) return;
      setLoading(true);
      setError(null);
      setErrorCode(null);

      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('pageSize', String(pageSize));
      if (search) params.set('q', search);
      for (const [key, value] of Object.entries(JSON.parse(filtersKey) as Record<string, unknown>)) {
        if (value !== undefined && value !== '' && value !== null) params.set(key, String(value));
      }

      get<ListResponse<T>>(`${path}?${params.toString()}`, { signal: controller.signal })
        .then((response) => {
          if (cancelled) return;
          setData(response.data);
          setTotal(response.total);
          setPageState(response.page);
          setLoading(false);
        })
        .catch((err: unknown) => {
          if (cancelled || isAbortError(err)) return;
          setError(errorMessage(err));
          setErrorCode(err instanceof ApiError ? err.code : null);
          setLoading(false);
        });
    });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [path, page, pageSize, search, filtersKey, enabled, tick]);

  const setSearch = useCallback((q: string) => {
    setPageState(1);
    setSearchState(q || undefined);
  }, []);

  const setPage = useCallback((next: number) => setPageState(next), []);

  const setPageSize = useCallback((next: number) => {
    setPageState(1);
    setPageSizeState(next);
  }, []);

  return { data, total, page, pageSize, loading, error, errorCode, refresh, setPage, setPageSize, setSearch };
}

/**
 * useEndpoint — fetch a single (non-paginated) JSON resource, e.g. the
 * role-aware dashboard payload or the report aggregates.
 */
export function useEndpoint<T>(path: string, options: { enabled?: boolean } = {}): {
  data: T | undefined;
  loading: boolean;
  error: string | null;
  errorCode: string | null;
  refresh: () => void;
  dismissError: () => void;
} {
  const enabled = options.enabled !== false;
  const [data, setData] = useState<T | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const refresh = useCallback(() => setTick((t) => t + 1), []);
  const dismissError = useCallback(() => {
    setError(null);
    setErrorCode(null);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const controller = new AbortController();

    Promise.resolve().then(() => {
      if (cancelled) return;
      setLoading(true);
      setError(null);
      setErrorCode(null);

      get<T>(path, { signal: controller.signal })
        .then((response) => {
          if (!cancelled) {
            setData(response);
            setLoading(false);
          }
        })
        .catch((err: unknown) => {
          if (cancelled || isAbortError(err)) return;
          setError(errorMessage(err));
          setErrorCode(err instanceof ApiError ? err.code : null);
          setLoading(false);
        });
    });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [path, enabled, tick]);

  return { data, loading, error, errorCode, refresh, dismissError };
}
