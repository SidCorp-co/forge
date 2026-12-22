import { and, eq, gt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportOwnerAsks } from '../db/schema-support-owner-asks.js';
import { logger } from '../lib/logger.js';
import { emitNotification } from '../notifications/index.js';
import type { OwnerAskRow } from './owner-ask-store.js';
import { handOwnerNotice, ownerBellOf } from './owner-notice.js';
import { type PromiseFlag, promiseFlagOf } from './promise-flag.js';

export async function tellLatePromise(
  projectId: string,
  ask: OwnerAskRow,
  flag: PromiseFlag,
): Promise<boolean> {
  const line = `${ask.carriedBy} promised ${flag.day} for "${ask.what.slice(0, 160)}" and named nothing that blocks or waits`;
  const owner = await ownerBellOf(projectId);
  if (owner) {
    await emitNotification({
      userId: owner,
      projectId,
      ...(ask.issueId ? { issueId: ask.issueId } : {}),
      type: 'ops_alert',
      severity: 'warning',
      title: `A promise for ${flag.day} names nothing that blocks`,
      body: line,
      dedupeKey: `late-promise:${ask.id}:${ask.dueAt.toISOString()}`,
    });
  }
  return handOwnerNotice({
    projectId,
    kind: 'late-promise',
    key: `late-promise:${ask.id}:${ask.dueAt.toISOString()}`,
    lines: [line],
    ask: 'An agent promised the owner a later day on work nothing blocks. Put it to him in one line, in his language and your own words: what was promised and that a later day needs a stated blocker, which the agent has been asked to name or drop.',
  });
}

export async function retryLatePromises(now: Date = new Date()): Promise<number> {
  const rows = await db
    .select()
    .from(supportOwnerAsks)
    .where(and(eq(supportOwnerAsks.status, 'open'), gt(supportOwnerAsks.dueAt, now)));
  let told = 0;
  for (const ask of rows) {
    try {
      const flag = await promiseFlagOf({
        dueAt: ask.dueAt,
        now,
        waitsOn: ask.waitsOn,
        issueId: ask.issueId,
        what: ask.what,
      });
      if (flag && (await tellLatePromise(ask.projectId, ask, flag))) told += 1;
    } catch (err) {
      logger.error({ err, ask: ask.id }, 'late-promise: the notice failed');
    }
  }
  return told;
}
