// Which masters of a voiced room a member message is owed to (ISS-1885, REQ-128). A binding may cover
// several projects (one room, three projects); waking every master for every message let the wrong one
// answer a thread that belonged to another (sidcorp-mail's master told a member to take sid-desk's
// ISS-45 to another room). One choice, shared by the live path (`inbound.ts`) and the conversion backlog
// (`master-voice-backlog.ts`), following the master guide's order: the thread's project (the project of
// the master who already posted there), then the project the message names (its slug or name, or an
// issue key that is one project's alone), else the room's home project, which is then asked to decide
// whose it is. A binding of one project reaches that project's master, as before.

import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues } from '../db/schema-issues.js';
import { supportActions } from '../db/schema-support.js';
import { orgSiblingProjects } from '../projects/index.js';
import type { RoomRow } from './store.js';

/** How the masters of a message were chosen; carried on the row as `output.voiced.basis`. */
export type VoicedBasis = 'only' | 'thread' | 'named' | 'clarifier';

export interface VoicedReach {
  projects: string[];
  basis: VoicedBasis;
}

const KEY_RE = /\b([A-Za-z][A-Za-z0-9]{0,9})-(\d{1,6})\b/g;
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The projects, among `candidates`, a text names: by slug, by name, or by an issue key only one of them holds. */
async function namedIn(
  text: string,
  candidates: { id: string; slug: string; name: string; issuePrefix: string | null }[],
): Promise<Set<string>> {
  const found = new Set<string>();
  for (const p of candidates) {
    for (const word of [p.slug, p.name]) {
      if (
        word &&
        new RegExp(`(^|[^\\p{L}\\p{N}])${escaped(word)}($|[^\\p{L}\\p{N}])`, 'iu').test(text)
      )
        found.add(p.id);
    }
  }
  for (const [, prefix, seq] of text.matchAll(KEY_RE)) {
    const withPrefix = candidates.filter(
      (p) => (p.issuePrefix ?? 'ISS').toLowerCase() === prefix?.toLowerCase(),
    );
    if (withPrefix.length === 0) continue;
    if (withPrefix.length === 1) {
      found.add((withPrefix[0] as { id: string }).id);
      continue;
    }
    // a prefix several projects share: the key names a project only where one of them holds that number
    const held = await db
      .select({ projectId: issues.projectId })
      .from(issues)
      .where(
        and(
          inArray(
            issues.projectId,
            withPrefix.map((p) => p.id),
          ),
          eq(issues.issSeq, Number(seq)),
        ),
      );
    const owners = new Set(held.map((h) => h.projectId));
    if (owners.size === 1) found.add([...owners][0] as string);
  }
  return found;
}

/** The masters a member message of `thread` is owed to; `before` bounds what counts as earlier in the thread. */
export async function reachOfMessage(
  room: Pick<RoomRow, 'id' | 'projectId'>,
  candidateIds: readonly string[],
  message: { thread: string; text: string; before: Date },
): Promise<VoicedReach> {
  if (candidateIds.length <= 1) return { projects: [...candidateIds], basis: 'only' };
  // the thread's project: the project of the master who posted last in it (a post `for` another project
  // names that project; one without names the room's home)
  const [post] = await db
    .select({ forProject: sql<string | null>`${supportActions.input}->>'for'` })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.thread, message.thread),
        eq(supportActions.kind, 'routed'),
        eq(supportActions.tool, 'master_post'),
        sql`${supportActions.input}->>'report' IS NULL`,
        lt(supportActions.createdAt, message.before),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  const poster = post ? (post.forProject ?? room.projectId) : null;
  if (poster && candidateIds.includes(poster)) return { projects: [poster], basis: 'thread' };

  const siblings = (await orgSiblingProjects(room.projectId)).filter((p) =>
    candidateIds.includes(p.id),
  );
  const earlier = await db
    .select({ text: sql<string>`${supportActions.input}->>'text'` })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.thread, message.thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        lt(supportActions.createdAt, message.before),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(20);
  for (const text of [message.text, ...earlier.map((e) => e.text ?? '')]) {
    const named = await namedIn(text, siblings);
    if (named.size > 0) return { projects: [...named], basis: 'named' };
  }
  return { projects: [room.projectId], basis: 'clarifier' };
}
