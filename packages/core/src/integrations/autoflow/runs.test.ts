// A workflow's run log as a watch reads it (ISS-2283 c48): only runs started at or after the watch
// was armed count, each with its steps' logged text, and a store that cannot be read says why.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const site = vi.hoisted(() => ({
  queries: [] as string[],
  answers: {} as Record<
    string,
    { ok: true; data: Record<string, unknown> } | { ok: false; reason: string }
  >,
}));

vi.mock('./live-read.js', () => ({
  autoflowLiveRead: async (_args: unknown, _config: unknown, query: string) => {
    site.queries.push(query);
    const name = /query (\w+)/.exec(query)?.[1] ?? '';
    return site.answers[name] ?? { ok: false, reason: `no answer planted for ${name}` };
  },
}));

const { autoflowWorkflowRunLog } = await import('./runs.js');

const armed = new Date('2026-12-30T08:00:00.400Z');
const read = () =>
  autoflowWorkflowRunLog.runsSince({
    connectionId: 'conn-1',
    config: { shop: 'hop' },
    readSecrets: () => ({}),
    workflow: 'order_sync',
    since: armed,
    limit: 20,
  });

beforeEach(() => {
  site.queries = [];
  site.answers = {
    ForgeAutoflowRuns: {
      ok: true,
      data: {
        backendRuns: {
          items: [
            { id: '12', status: 'failed', started_at: '2026-12-30T08:05:00Z' },
            { id: '11', status: 'succeeded', started_at: '2026-12-30T08:00:00Z' },
            { id: '10', status: 'succeeded', started_at: '2026-12-30T07:59:59Z' },
          ],
        },
      },
    },
    ForgeAutoflowRunSteps: {
      ok: true,
      data: {
        r0: [
          {
            seq: 2,
            node_id: 'push',
            node_type: 'http',
            status: 'failed',
            error: 'status code 502',
            logs: ['retrying'],
            output: { code: 502 },
          },
        ],
        r1: [
          {
            seq: 1,
            node_id: 'sync',
            node_type: 'code',
            status: 'succeeded',
            logs: ['synced 4 orders'],
          },
        ],
      },
    },
  };
});

describe('a workflow run log read for a watch', () => {
  it('reads only the runs started from the second the watch was armed, with each step’s text', async () => {
    const got = await read();
    expect(got.ok).toBe(true);
    if (!got.ok) return;
    expect(got.value.map((r) => r.id)).toEqual(['12', '11']);
    expect(got.value[0]?.steps[0]).toMatchObject({ seq: 2, node: 'push', status: 'failed' });
    expect(got.value[0]?.steps[0]?.text).toContain('status code 502');
    expect(got.value[0]?.steps[0]?.text).toContain('retrying');
    expect(got.value[1]?.steps[0]?.text).toContain('synced 4 orders');
    expect(site.queries[0]).toContain('backendRuns(workflow: "order_sync", limit: 20)');
    expect(site.queries[1]).not.toContain('"10"');
  });

  it('says why when the store cannot be read', async () => {
    site.answers.ForgeAutoflowRuns = { ok: false, reason: 'http_502' };
    expect(await read()).toEqual({ ok: false, reason: 'http_502' });
  });

  it('asks no steps when no run started since', async () => {
    site.answers.ForgeAutoflowRuns = { ok: true, data: { backendRuns: { items: [] } } };
    expect(await read()).toEqual({ ok: true, value: [] });
    expect(site.queries).toHaveLength(1);
  });
});
