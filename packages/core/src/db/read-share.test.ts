// ISS-2304: a read in flight answers the requests asking it meanwhile, and never across a write.
import { describe, expect, it } from 'vitest';
import { withReadMemo } from './read-memo.js';
import { asWrite, sharedRead, sharedReadsInFlight } from './read-share.js';

function gate<T>() {
  let open!: (v: T) => void;
  let fail!: (e: Error) => void;
  const p = new Promise<T>((res, rej) => {
    open = res;
    fail = rej;
  });
  return { p, open, fail };
}

function counted<T>(g: { p: Promise<T> }) {
  const reads = { n: 0 };
  const read = () => {
    reads.n++;
    return g.p;
  };
  return { reads, read };
}

const asRequest = <T>(fn: () => Promise<T>) => withReadMemo(fn);

describe('a read in flight answers the requests asking it meanwhile', () => {
  it('two requests asking one key at once derive it once and both get its answer', async () => {
    const g = gate<string>();
    const { reads, read } = counted(g);
    const a = asRequest(() => sharedRead('k1', read));
    const b = asRequest(() => sharedRead('k1', read));
    g.open('answer');
    expect(await Promise.all([a, b])).toEqual(['answer', 'answer']);
    expect(reads.n).toBe(1);
    expect(sharedReadsInFlight()).toBe(0);
  });

  it('a request after the read answered derives it afresh', async () => {
    const { reads, read } = counted({ p: Promise.resolve('x') });
    await asRequest(() => sharedRead('k2', read));
    await asRequest(() => sharedRead('k2', read));
    expect(reads.n).toBe(2);
  });

  it('a request after a write ended never joins a read begun before it', async () => {
    const g = gate<string>();
    const { reads, read } = counted(g);
    const a = asRequest(() => sharedRead('k3', read));
    await asWrite(async () => undefined);
    const b = asRequest(() => sharedRead('k3', read));
    g.open('y');
    await Promise.all([a, b]);
    expect(reads.n).toBe(2);
  });

  it('a request while a write runs reads for itself', async () => {
    const w = gate<void>();
    const write = asWrite(() => w.p);
    const { reads, read } = counted({ p: Promise.resolve('z') });
    await asRequest(() => sharedRead('k4', read));
    await asRequest(() => sharedRead('k4', read));
    w.open();
    await write;
    expect(reads.n).toBe(2);
  });

  it('a joiner reads for itself where the read it joined failed', async () => {
    const g = gate<string>();
    let n = 0;
    const read = () => (++n === 1 ? g.p : Promise.resolve('own'));
    const a = asRequest(() => sharedRead('k5', read));
    const b = asRequest(() => sharedRead('k5', read));
    g.fail(new Error('dropped'));
    await expect(a).rejects.toThrow('dropped');
    expect(await b).toBe('own');
  });

  it('outside a read request nothing is shared', async () => {
    const g = gate<string>();
    const { reads, read } = counted(g);
    const a = sharedRead('k6', read);
    const b = sharedRead('k6', read);
    g.open('w');
    await Promise.all([a, b]);
    expect(reads.n).toBe(2);
  });
});
