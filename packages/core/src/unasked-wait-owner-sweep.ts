// The owner's half of the unasked-person-wait alarm (REQ-130 BC-8, ISS-2076): a row that waited 12
// hours on a named person nobody asked is told once to the owner, naming the rule. An alarm, never a
// refusal; the one-per-key hand-over keeps a minute sweep from telling it twice.

import { createHash } from 'node:crypto';
import { type UnaskedWait, unaskedPersonWaitsOf } from './issues/index.js';
import { logger } from './lib/logger.js';
import { handOwnerNotice } from './support/index.js';

const ASK =
  'Each line is an issue whose own record says it waits on a named person, with no question put to that person in 12 hours or more. Write ONE short message in the language of the thread, naming each by the title you read from its record (never an issue key), who it waits on and how long, and say the project master has been asked to put the question to them. Say only what a line states; name no time for when it will be done.';

export const unaskedLine = (w: UnaskedWait) =>
  `${w.key} waits on ${w.who} with no question asked: ${w.hours} h (rule ${w.rule})`;

export async function tellUnaskedPersonWaits(now: Date = new Date()): Promise<number> {
  const byProject = new Map<string, UnaskedWait[]>();
  for (const w of await unaskedPersonWaitsOf(null, now)) {
    if (w.stage === 'owner') byProject.set(w.projectId, [...(byProject.get(w.projectId) ?? []), w]);
  }
  let told = 0;
  for (const [projectId, items] of byProject) {
    const digest = createHash('sha1')
      .update(
        items
          .map((w) => `${w.issueId}:${w.since}`)
          .sort()
          .join('\n'),
      )
      .digest('hex')
      .slice(0, 12);
    try {
      const handed = await handOwnerNotice({
        projectId,
        kind: 'unasked-person-wait',
        key: `unasked-wait:${projectId}:${digest}`,
        lines: items.map(unaskedLine),
        ask: ASK,
      });
      if (handed) told += items.length;
    } catch (err) {
      logger.error({ err, projectId }, 'unasked-wait sweep: the owner notice failed');
    }
  }
  return told;
}
