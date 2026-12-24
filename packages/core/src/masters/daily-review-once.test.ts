import { beforeEach, describe, expect, it, vi } from 'vitest';

// ISS-1813: the review is one per project per UTC day, whatever fires it
const state = { delivered: new Set<string>(), sent: [] as string[], changes: 3 };

vi.mock('../db/client.js', () => {
  return {
    db: {
      // the already-handed lookup finds nothing; the live-masters lookup finds one
      execute: async (q: { queryChunks?: unknown[] }) => {
        const text = JSON.stringify(q);
        if (text.includes('support_actions')) return [{ n: state.changes }];
        return text.includes('session_inbox')
          ? []
          : [{ id: 's-1', silent: false, device_name: null }];
      },
    },
  };
});
vi.mock('../db/schema.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db/schema.js')>()),
  terminalAgentSessionStatuses: [],
}));
vi.mock('../devices/index.js', () => ({ masterSilentSql: () => ({}) }));
vi.mock('../issues/index.js', () => ({ unwitnessedWatchLine: async () => null }));
vi.mock('./ports.js', () => ({ mastersPorts: () => ({ replyMetricsLine: async () => null }) }));
vi.mock('../agent-sessions/index.js', () => ({
  FORGE_SAYS: { name: 'Forge' },
  requestSessionSend: async (r: { intentId: string }) => {
    state.sent.push(r.intentId);
    state.delivered.add(r.intentId);
    return { published: true };
  },
}));

const { deliverDailyReview } = await import('./daily-review.js');

const base = { projectId: 'p-1', slug: 'x', fireId: 'f', threads: [], sentryTargets: null };

describe('the daily review intent', () => {
  beforeEach(() => {
    state.sent = [];
    state.changes = 3;
  });

  it('hands nothing on a day the project changed nothing, and says so by name (ISS-2139)', async () => {
    state.changes = 0;
    const out = await deliverDailyReview({ ...base, at: new Date('2026-12-03T01:00:00Z') });
    expect(state.sent).toEqual([]);
    expect(out).toMatchObject({ kind: 'missed', code: 'DAILY_REVIEW_NO_DELTA' });
  });

  it('is keyed by project and UTC day, not by fire', async () => {
    await deliverDailyReview({ ...base, fireId: 'a', at: new Date('2026-12-01T01:00:00Z') });
    await deliverDailyReview({ ...base, fireId: 'b', at: new Date('2026-12-01T23:00:00Z') });
    expect(state.sent).toEqual(['daily-review:p-1:2026-12-01', 'daily-review:p-1:2026-12-01']);
  });

  it('keys the next UTC day apart, and another project apart', async () => {
    await deliverDailyReview({ ...base, at: new Date('2026-12-02T00:00:01Z') });
    await deliverDailyReview({ ...base, projectId: 'p-2', at: new Date('2026-12-01T01:00:00Z') });
    expect(state.sent).toEqual(['daily-review:p-1:2026-12-02', 'daily-review:p-2:2026-12-01']);
  });
});
