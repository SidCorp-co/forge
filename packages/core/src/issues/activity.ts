import type { ActorAgency } from '@forge/contracts/permissions';
import type { Context } from 'hono';
import type { Db } from '../db/client.js';
import type { ActorType } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { insertActivityRow } from './activity-log.js';
import { agencyUndetermined } from './actor-agency.js';

export type Actor = { type: ActorType; id: string; agency: ActorAgency };

export interface RecordActivityInput {
  issueId: string;
  actor: Actor;
  action: string;
  before?: unknown;
  after?: unknown;
  payload?: Record<string, unknown>;
  /** ISS-849 — redelivery-dedup key, e.g. `transition:<outboxId>`. */
  dedupeKey?: string;
  /** When the recorded thing happened, where that is earlier than this write. */
  at?: Date;
  /** The run that made the write, where it is not this request's (an outbox delivery's). */
  run?: string | null;
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

function buildValues(input: RecordActivityInput) {
  return {
    issueId: input.issueId,
    actorType: input.actor.type,
    actorId: input.actor.id,
    actorAgency: input.actor.agency,
    action: input.action,
    payload: {
      ...(input.before !== undefined ? { before: input.before } : {}),
      ...(input.after !== undefined ? { after: input.after } : {}),
      ...(input.payload ?? {}),
    },
    dedupeKey: input.dedupeKey ?? null,
    ...(input.at ? { createdAt: input.at } : {}),
  };
}

export async function recordActivityTx(tx: Tx | Db, input: RecordActivityInput): Promise<void> {
  await insertActivityRow(buildValues(input), tx, input.run);
}

// Never throws. A failed audit insert must not fail the business operation.
export async function safeRecordActivity(input: RecordActivityInput): Promise<void> {
  try {
    await insertActivityRow(buildValues(input), undefined, input.run);
  } catch (err) {
    logger.error(
      { err, action: input.action, issueId: input.issueId },
      'activity_log insert failed',
    );
  }
}

export function resolveActor(c: Context): Actor {
  const userId = (c.get('userId' as never) as string | undefined) ?? undefined;
  if (userId) {
    const agency = c.get('agency' as never) as ActorAgency | undefined;
    if (!agency) throw agencyUndetermined();
    return { type: 'user', id: userId, agency };
  }
  const device = (c.get('device' as never) as { id: string } | undefined) ?? undefined;
  if (device?.id) return { type: 'device', id: device.id, agency: 'agent' };
  throw new Error('resolveActor: no user or device principal on context');
}
