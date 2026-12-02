import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useEndpoint, useResource } from './useResource';
import { ApiError, get } from '../api/client';

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return { ...actual, get: vi.fn() };
});

const getMock = vi.mocked(get);
const roots: Root[] = [];

function createFakeContainer(): HTMLElement {
  return {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'div',
    ownerDocument: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as HTMLElement;
}

async function renderAndFlush(element: ReactElement) {
  const container = createFakeContainer();
  const root = createRoot(container);
  roots.push(root);

  await act(async () => {
    root.render(element);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  return { root, container };
}

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as { window?: unknown }).window = {
    event: undefined,
    HTMLIFrameElement: class {},
  };
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount();
    });
  }
});

describe('useResource error handling', () => {
  it('normalizes API errors consistently for useResource and useEndpoint', async () => {
    getMock.mockRejectedValue(new ApiError(400, 'INVALID_REQUEST', 'Invalid request'));

    let resourceState: ReturnType<typeof useResource<{ value: string }>> | undefined;
    function ResourceProbe() {
      const state = useResource<{ value: string }>('/api/v1/resources');
      resourceState = state;
      return null;
    }

    const resourceRender = await renderAndFlush(createElement(ResourceProbe));
    expect(resourceState?.error).toBe('Invalid request');
    expect(resourceState?.errorCode).toBe('INVALID_REQUEST');
    await act(async () => {
      resourceRender.root.unmount();
    });

    let endpointState: ReturnType<typeof useEndpoint<{ value: string }>> | undefined;
    function EndpointProbe() {
      const state = useEndpoint<{ value: string }>('/api/v1/test');
      endpointState = state;
      return null;
    }

    const endpointRender = await renderAndFlush(createElement(EndpointProbe));
    expect(endpointState?.error).toBe('Invalid request');
    expect(endpointState?.errorCode).toBe('INVALID_REQUEST');
    await act(async () => {
      endpointRender.root.unmount();
    });
  });

  it('dismissError clears useEndpoint errors without refetching', async () => {
    getMock.mockRejectedValueOnce(new ApiError(500, 'HTTP_500', 'Server error'));

    let state: ReturnType<typeof useEndpoint<{ value: string }>> | undefined;
    let dismissError: (() => void) | undefined;
    function EndpointProbe() {
      const endpointState = useEndpoint<{ value: string }>('/api/v1/test');
      state = endpointState;
      dismissError = endpointState.dismissError;
      return null;
    }

    const { root } = await renderAndFlush(createElement(EndpointProbe));
    expect(state?.error).toBe('Server error');
    expect(state?.errorCode).toBe('HTTP_500');

    await act(async () => {
      dismissError?.();
    });
    expect(state?.error).toBeNull();
    expect(state?.errorCode).toBeNull();
    expect(getMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      root.unmount();
    });
  });

  it('resets error state before retry and clears it after success', async () => {
    let resolveRequest: (value: { value: string }) => void;
    getMock.mockRejectedValueOnce(new ApiError(500, 'HTTP_500', 'Server error'));

    let state: ReturnType<typeof useEndpoint<{ value: string }>> | undefined;
    let refresh: (() => void) | undefined;
    function EndpointProbe() {
      const endpointState = useEndpoint<{ value: string }>('/api/v1/test');
      state = endpointState;
      refresh = endpointState.refresh;
      return null;
    }

    const { root } = await renderAndFlush(createElement(EndpointProbe));
    expect(state?.error).toBe('Server error');
    expect(state?.errorCode).toBe('HTTP_500');

    getMock.mockImplementationOnce(
      () => new Promise<{ value: string }>((resolve) => { resolveRequest = resolve; })
    );
    await act(async () => {
      refresh?.();
    });
    expect(state?.error).toBeNull();
    expect(state?.errorCode).toBeNull();
    expect(state?.loading).toBe(true);

    await act(async () => {
      resolveRequest?.({ value: 'ok' });
    });
    expect(state?.data).toEqual({ value: 'ok' });
    expect(state?.error).toBeNull();
    expect(state?.errorCode).toBeNull();
    expect(state?.loading).toBe(false);

    await act(async () => {
      root.unmount();
    });
  });

  it('resets error state before retry and clears it after success', async () => {
    let resolveRequest: (
      value: { data: { value: string }[]; total: number; page: number; pageSize: number }
    ) => void;
    getMock.mockRejectedValueOnce(new ApiError(500, 'HTTP_500', 'Server error'));

    let state: ReturnType<typeof useResource<{ value: string }>> | undefined;
    let refresh: (() => void) | undefined;
    function ResourceProbe() {
      const resourceStateValue = useResource<{ value: string }>('/api/v1/resources');
      state = resourceStateValue;
      refresh = resourceStateValue.refresh;
      return null;
    }

    const { root } = await renderAndFlush(createElement(ResourceProbe));
    expect(state?.error).toBe('Server error');
    expect(state?.errorCode).toBe('HTTP_500');

    getMock.mockImplementationOnce(
      () =>
        new Promise<{
          data: { value: string }[];
          total: number;
          page: number;
          pageSize: number;
        }>((resolve) => {
          resolveRequest = resolve;
        })
    );
    await act(async () => {
      refresh?.();
    });
    expect(state?.error).toBeNull();
    expect(state?.errorCode).toBeNull();
    expect(state?.loading).toBe(true);

    await act(async () => {
      resolveRequest?.({ data: [], total: 0, page: 1, pageSize: 20 });
    });
    expect(state?.data).toEqual([]);
    expect(state?.error).toBeNull();
    expect(state?.errorCode).toBeNull();
    expect(state?.loading).toBe(false);

    await act(async () => {
      root.unmount();
    });
  });

  it('aborts stale useResource and useEndpoint requests without surfacing AbortError', async () => {
    const signals: AbortSignal[] = [];
    getMock.mockImplementation(((_path: string, options: { signal?: AbortSignal } = {}) => {
      const signal = options.signal;
      if (!signal) throw new Error('Missing AbortSignal');
      signals.push(signal);
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    }) as typeof get);

    let resourceState: ReturnType<typeof useResource<{ value: string }>> | undefined;
    let endpointState: ReturnType<typeof useEndpoint<{ value: string }>> | undefined;
    function Probe() {
      resourceState = useResource<{ value: string }>('/api/v1/resources');
      endpointState = useEndpoint<{ value: string }>('/api/v1/test');
      return null;
    }

    const { root } = await renderAndFlush(createElement(Probe));
    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => !signal.aborted)).toBe(true);

    await act(async () => {
      root.unmount();
    });

    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(resourceState?.error).toBeNull();
    expect(resourceState?.errorCode).toBeNull();
    expect(endpointState?.error).toBeNull();
    expect(endpointState?.errorCode).toBeNull();
  });
});
