import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * A bounded share of the query pool: work nobody waits on (a composition kept behind an answer)
 * sends at most `limit` statements at once, so a request's own reads find a free connection
 * instead of queueing behind its hundreds (ISS-2304 r14). Lifted, the share sends as it likes:
 * a person now waits on that work.
 */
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

/** Holds a pool statement sent inside a share until the share has room for it. */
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
