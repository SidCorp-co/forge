import { AsyncLocalStorage } from 'node:async_hooks';

// work nobody waits on sends at most `limit` pool statements at once, so a request's reads are not queued behind it, until lifted (ISS-2304 r14)
export interface PoolShare {
  limit: number;
  inFlight: number;
  waiting: Array<() => void>;
}

type LazyStatement = { handle: () => unknown };

const shares = new AsyncLocalStorage<PoolShare>();

export const poolShare = (limit: number): PoolShare => ({ limit, inFlight: 0, waiting: [] });

export function withPoolShare<T>(share: PoolShare, fn: () => T): T {
  return shares.run(share, fn);
}

export function liftPoolShare(share: PoolShare): void {
  share.limit = Number.POSITIVE_INFINITY;
  drain(share);
}

function drain(share: PoolShare): void {
  while (share.inFlight < share.limit) {
    const next = share.waiting.shift();
    if (!next) return;
    next();
  }
}

export function gateStatement<Q extends LazyStatement>(query: Q): Q {
  const share = shares.getStore();
  if (!share) return query;
  const handle = query.handle;
  let asked = false;
  query.handle = function (this: Q) {
    if (asked) return undefined;
    asked = true;
    const send = () => {
      share.inFlight += 1;
      const free = () => {
        share.inFlight -= 1;
        drain(share);
      };
      Promise.prototype.then.call(this, free, free);
      return handle.call(this);
    };
    if (share.inFlight < share.limit) return send();
    share.waiting.push(send);
    return undefined;
  };
  return query;
}
