// ISS-2135: a person's act that meets a 503 while core restarts is sent once more, and if it still
// fails reads the plain line, never the bare status.
// @direct-test-of packages/web-v2/src/lib/api/client.ts
// @direct-test-of packages/web-v2/src/lib/api/error.ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from './client';
import { formatApiError } from './error';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const answer = (status: number) => new Response(status === 200 ? '{"ok":true}' : '', { status });

describe('a 503 on a person\'s act', () => {
  it('is sent once more and succeeds when core is back', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValueOnce(answer(503)).mockResolvedValueOnce(answer(200));
    vi.stubGlobal('fetch', fetchMock);
    const done = apiClient('/projects/p/variables/v/reveal', { method: 'POST' });
    await vi.runAllTimersAsync();
    await expect(done).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reads the restarting line after its one retry, not "Request failed (503)"', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(answer(503)));
    vi.stubGlobal('fetch', fetchMock);
    const done = apiClient('/projects/p/variables/v/reveal', { method: 'POST' }).catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    const err = await done;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(formatApiError(err)).toBe('Forge is restarting, retry in a few seconds');
  });

  it('leaves a read to its query: one request', async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(answer(503)));
    vi.stubGlobal('fetch', fetchMock);
    await apiClient('/projects/p/variables').catch(() => undefined);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
