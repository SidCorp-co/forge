// How many statements deep a read is: each statement is one step deeper than the deepest statement
// whose answer the read had before sending it. Every answer is handed back `delayMs` late, so the
// statements a read sends side by side land on one step and a statement that waits on another lands a
// step below it, however busy the box is, while its own work between steps stays under that delay. A
// quiet point (`db/query-timing.ts:quietPoints`) counts only the batched reads; this counts every wait
// (ISS-2304).

import { db } from '../../src/db/client.js';
import { currentLegName, currentQueryTiming } from '../../src/db/query-timing.js';

type Settle = ((v: unknown) => unknown) | null | undefined;
type Lazy = {
  handle: () => unknown;
  executed?: boolean;
  then: (f?: Settle, r?: Settle) => Promise<unknown>;
};

export interface Depths {
  /** The deepest step any statement of the request reached. */
  request: number;
  /** Each part's steps, from its first statement's to its last's, both counted. */
  parts: Map<string, number>;
  /** Each part's statements, by the step each was sent at. */
  sent: Map<string, Array<{ step: number; text: string }>>;
}

export async function statementDepths(run: () => Promise<unknown>, delayMs = 250): Promise<Depths> {
  const client = (db as unknown as { $client: { unsafe: (...a: unknown[]) => Lazy } }).$client;
  const unsafe = client.unsafe;
  let deepestAnswered = 0;
  const sent = new Map<string, Array<{ step: number; text: string }>>();
  client.unsafe = (...args: unknown[]) => {
    const q = unsafe(...args);
    if (!currentQueryTiming()) return q;
    const leg = currentLegName() ?? 'unnamed';
    const text = String(args[0]);
    let step = 0;
    const handle = q.handle;
    q.handle = function (this: Lazy) {
      if (!this.executed) {
        step = deepestAnswered + 1;
        sent.set(leg, [...(sent.get(leg) ?? []), { step, text }]);
      }
      return handle.call(this);
    };
    const then = q.then;
    q.then = function (this: Lazy, f?: Settle, r?: Settle) {
      const late = (settle: () => void) =>
        new Promise<void>((done) =>
          setTimeout(() => {
            deepestAnswered = Math.max(deepestAnswered, step);
            settle();
            done();
          }, delayMs),
        );
      return then.call(
        this,
        async (v) => {
          let out: unknown;
          await late(() => {
            out = v;
          });
          return out;
        },
        async (e) => {
          await late(() => undefined);
          throw e;
        },
      ).then(f, r);
    };
    return q;
  };
  try {
    await run();
  } finally {
    client.unsafe = unsafe;
  }
  const parts = new Map<string, number>();
  let request = 0;
  for (const [leg, all] of sent) {
    const steps = all.map((s) => s.step);
    request = Math.max(request, ...steps);
    parts.set(leg, Math.max(...steps) - Math.min(...steps) + 1);
  }
  return { request, parts, sent };
}
