// a read in flight answers requests asking it meanwhile, never across a write's end, so a read after a write sees it (ISS-2304)

import { inReadMemo } from './read-memo.js';

let writesEnded = 0;
let writing = 0;

export async function asWrite<T>(fn: () => Promise<T>): Promise<T> {
  writing++;
  try {
    return await fn();
  } finally {
    writing--;
    writesEnded++;
  }
}

interface InFlight {
  fence: number;
  answer: Promise<unknown>;
}

const inFlight = new Map<string, InFlight>();

export const sharedReadsInFlight = (): number => inFlight.size;

export function sharedRead<T>(key: string, read: () => Promise<T>): Promise<T> {
  if (!inReadMemo() || writing > 0) return read();
  const held = inFlight.get(key);
  if (held && held.fence === writesEnded) {
    return (held.answer as Promise<T>).catch(() => read());
  }
  const answer = read();
  const entry: InFlight = { fence: writesEnded, answer };
  inFlight.set(key, entry);
  const done = () => {
    if (inFlight.get(key) === entry) inFlight.delete(key);
  };
  answer.then(done, done);
  return answer;
}
