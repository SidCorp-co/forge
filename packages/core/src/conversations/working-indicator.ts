/**
 * The "working" signal of one explicit request: shown and renewed while its turn runs, taken back when
 * the turn ends however it ends (ISS-1088). Nothing here reacts to a message: acknowledging one is the
 * agent's own act, with its react tool (owner 2026-12-23, ISS-2195).
 *
 * The kernel owns WHEN; the transport owns WITH WHAT.
 */

import { logger } from '../lib/logger.js';
import type { ConversationTransport, ConversationVenue } from './ports.js';

/** How often `working` is renewed while the turn runs. */
const WORKING_RENEW_MS = 5000;
/** How long one call may take before the lifecycle moves on without it. */
const ACK_TIMEOUT_MS = 5000;

/** Settles `late` once `ms` passes with the call still out, so the caller can take it back later. */
function withDeadline(p: Promise<unknown>, ms: number): Promise<'done' | 'late'> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve('late'), ms);
    t.unref?.();
    p.then(
      () => {
        clearTimeout(t);
        resolve('done');
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

interface WorkingArgs {
  transport: Pick<ConversationTransport, 'showWorking'> | undefined;
  venue: ConversationVenue;
  log?: Record<string, unknown>;
}

interface WorkingIndicator {
  /** Take every signal back; resolves once the transport has been told. */
  settle(): Promise<void>;
}

const NOOP: WorkingIndicator = { settle: async () => undefined };

type Show = NonNullable<ConversationTransport['showWorking']>;

/** One transport call, bounded by {@link ACK_TIMEOUT_MS}; an `on` that lands late, after the settle, is taken back. */
function tell(args: WorkingArgs, show: Show, on: boolean, settled: () => boolean) {
  const transport = args.transport as ConversationTransport;
  const warn = (err: unknown, msg: string) =>
    logger.warn({ err, ...args.log, on, externalId: args.venue.externalId }, msg);
  const call = show.call(transport, args.venue, on);
  let abandoned = false;
  if (on) {
    call.then(
      () => {
        if (abandoned && settled()) {
          show
            .call(transport, args.venue, false)
            .catch((err: unknown) =>
              warn(err, 'conversations: a late working signal could not be taken back'),
            );
        }
      },
      () => undefined,
    );
  }
  return withDeadline(call, ACK_TIMEOUT_MS).then(
    (outcome) => {
      if (outcome === 'done') return;
      abandoned = true;
      warn(
        new Error(`the working signal did not return within ${ACK_TIMEOUT_MS}ms`),
        'conversations: a working signal could not be shown',
      );
    },
    (err: unknown) => warn(err, 'conversations: a working signal could not be shown'),
  );
}

/** Start showing that an admitted request is being worked. */
export function showWorking(args: WorkingArgs): WorkingIndicator {
  const show = args.transport?.showWorking;
  if (!show) return NOOP;
  let settled = false;
  let chain: Promise<void> = Promise.resolve();
  let queued = 0;
  const enqueue = (on: boolean): void => {
    queued += 1;
    chain = chain
      .then(() => tell(args, show, on, () => settled))
      .finally(() => {
        queued -= 1;
      });
  };

  enqueue(true);
  const renew = setInterval(() => {
    if (queued === 0) enqueue(true);
  }, WORKING_RENEW_MS);
  renew.unref?.();

  return {
    async settle() {
      if (settled) return chain;
      settled = true;
      clearInterval(renew);
      enqueue(false);
      return chain;
    },
  };
}
