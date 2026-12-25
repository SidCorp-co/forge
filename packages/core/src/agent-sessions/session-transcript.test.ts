import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const counts = { transcriptReads: 0, writes: 0, carrierReads: [] as number[] };
let pending: { kind: string; data: unknown; ts: Date; seq: number }[] = [];

function chain(result: unknown) {
  const c: Record<string, unknown> = {};
  for (const m of ['from', 'where', 'limit', 'set', 'returning', 'for']) c[m] = () => c;
  c.then = (res: (v: unknown) => unknown) => Promise.resolve(result).then(res);
  return c;
}

vi.mock('../db/client.js', () => {
  const tx = {
    select: () => chain([{ fingerprint: 'fp' }]),
    update: () => chain([{ id: 's-1' }]),
  };
  return {
    db: {
      select: () =>
        chain([
          {
            id: 's-1',
            projectId: 'p',
            deviceId: null,
            status: 'running',
            fingerprint: 'fp',
            claudeSessionId: null,
            failureReason: null,
          },
        ]),
      transaction: async (cb: (t: unknown) => unknown) => cb(tx),
    },
  };
});
vi.mock('./broadcast.js', () => ({ broadcastSession: vi.fn(), broadcastTurnSync: vi.fn() }));
vi.mock('./turns-helpers.js', async () => {
  const { sql } = await import('drizzle-orm');
  return {
    transcriptFingerprint: sql`'fp'`,
    lockTranscript: async () => true,
    readTranscript: async () => {
      counts.transcriptReads += 1;
      return [];
    },
    writeTranscript: async (_tx: unknown, _id: string, next: unknown[]) => {
      counts.writes += 1;
      void next;
      return { appended: [], truncatedFromTurnIndex: null };
    },
  };
});
vi.mock('./session-transcript-carrier.js', () => ({
  carrierLog: () => ({}),
  contiguousPrefix: (r: unknown[]) => r,
  readCarrierRows: async (_c: unknown, _id: string, afterSeq: number) => {
    counts.carrierReads.push(afterSeq);
    return pending.filter((r) => r.seq > afterSeq);
  },
  applyCarrierRows: (state: { messages: unknown[] }, rows: { data: unknown }[]) => {
    for (const r of rows) state.messages.push(r.data);
  },
}));

const { maybeDeriveIncrementalFor } = await import('./session-transcript.js');

const row = (seq: number) => ({
  kind: 'stdout',
  data: { type: 'user', content: `m${seq}` },
  ts: new Date(),
  seq,
});
const flush = (id: string) => maybeDeriveIncrementalFor({ kind: 'chat' }, id, 100);

describe('a derive rereads the whole transcript and writes only when an event arrived', () => {
  beforeEach(() => {
    counts.transcriptReads = 0;
    counts.writes = 0;
    counts.carrierReads = [];
    pending = [];
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('writes on an event, reads and writes nothing when none arrived, derives on the next one', async () => {
    pending = [row(1), row(2)];
    await flush('s-1');
    expect(counts.writes).toBe(1);

    counts.writes = 0;
    counts.transcriptReads = 0;
    vi.setSystemTime(Date.now() + 60_000);
    await flush('s-1');
    expect(counts.transcriptReads, 'whole-transcript reads with no new event').toBe(0);
    expect(counts.writes, 'transcript writes with no new event').toBe(0);

    pending = [...pending, row(3)];
    vi.setSystemTime(Date.now() + 60_000);
    await flush('s-1');
    expect(counts.writes, 'a derive after an event arrived').toBe(1);
    expect(counts.carrierReads.at(-1)).toBe(2);
  });
});
