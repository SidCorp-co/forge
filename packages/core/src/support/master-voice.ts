// A room whose binding carries `masterVoice` is voiced by the master of the project each message belongs
// to (ISS-1885, REQ-128 revision 2): no room session runs for it, the bot-to-master relay is closed for
// it, and core assigns every inbound message exactly one owner and writes it down before anyone acts.
// Read from the binding on every use, so a binding saved is the whole switch (as `roomSession` is).
//
// The owner is written on the message's own `message_in` row (`output.owner`), in the transaction that
// records the message: the record and the assignment cannot part. The order is the proposal's
// section 3, for the lines a support room reaches: the thread's recorded owner, else the room's one
// project, else the project the text names, else the room's home project as the one who asks which
// project it is (`chooser`), because no project may read a message nobody owns.

import type { MASTER_VOICE_OWNER_RULES, MasterVoiceConfig } from '@forge/contracts/support';
import { and, asc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { findBindingWithConnectionById } from '../integrations/index.js';
import type { RocketChatBindingConfig } from '../integrations/rocketchat/index.js';
import { emitEvent } from '../outbox/index.js';
import { orgSiblingProjects } from '../projects/index.js';
import { no, type Outcome } from './outcome.js';
import type { RoomRow } from './store.js';

/** The terms of a binding config's `masterVoice` block, or null for a binding that carries none. */
export function masterVoiceTermsOf(config: unknown): MasterVoiceConfig | null {
  return (config as RocketChatBindingConfig | null)?.masterVoice ?? null;
}

/** The terms of `room`'s binding's `masterVoice`, or null where the room is not converted (or its binding is off). */
export async function masterVoiceOf(
  room: Pick<RoomRow, 'bindingId'>,
): Promise<MasterVoiceConfig | null> {
  const pair = await findBindingWithConnectionById(room.bindingId);
  if (!pair?.binding.active) return null;
  return masterVoiceTermsOf(pair.binding.config);
}

/** The owner core wrote for one message: whose master answers, by which rule. */
export interface MessageOwner {
  /** The project whose master owns the message. */
  project: string;
  rule: (typeof MASTER_VOICE_OWNER_RULES)[number];
  /** True where no rule named a project: the room's home master owns the one question "which project is this?". */
  chooser?: true;
}

/** The slugs `text` names as whole words, among `served`: a project named once is a match, several or none is not. */
function namedIn(text: string, served: readonly string[]): string[] {
  const lower = text.toLowerCase();
  return served.filter((slug) => {
    const s = slug.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9-])${s}($|[^a-z0-9-])`).test(lower);
  });
}

/**
 * The one owner of a message in a converted room, from the thread's recorded owner, the projects the
 * room serves, the room's home and the message text. Pure: the same inputs name the same owner.
 */
export function ownerOfMessage(args: {
  served: readonly string[];
  home: string;
  threadOwner: string | null;
  text: string;
}): MessageOwner {
  if (args.threadOwner && args.served.includes(args.threadOwner)) {
    return { project: args.threadOwner, rule: 'thread' };
  }
  if (args.served.length === 1) return { project: args.served[0] as string, rule: 'room' };
  const named = namedIn(args.text, args.served);
  if (named.length === 1) return { project: named[0] as string, rule: 'named' };
  return { project: args.home, rule: 'ask-which', chooser: true };
}

/** What core wrote on a message: the owner as the record keeps it, with the project's id for the reads that join on it. */
export type RecordedOwner = MessageOwner & { projectId: string };

/** The project slug that owns `thread` of `room` from its first message an owner was named for by a rule, or null. */
export async function threadOwnerOf(
  room: Pick<RoomRow, 'id'>,
  thread: string,
): Promise<string | null> {
  const [row] = await db
    .select({ owner: sql<string | null>`${supportActions.output}->'owner'->>'project'` })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        sql`${supportActions.output}->'owner' IS NOT NULL`,
        sql`${supportActions.output}->'owner'->>'chooser' IS NULL`,
      ),
    )
    .orderBy(asc(supportActions.createdAt))
    .limit(1);
  return row?.owner ?? null;
}

/**
 * The owner of a message of a converted room, with its project's id. A project the room's block
 * names that is no project of the home's organization any more is refused by name, never replaced
 * by another owner: the binding is the room's contract and a slug that has left it is its defect.
 */
export async function assignOwner(
  room: Pick<RoomRow, 'id' | 'projectId'>,
  terms: MasterVoiceConfig,
  m: { thread: string; text: string },
): Promise<RecordedOwner> {
  const siblings = await orgSiblingProjects(room.projectId);
  const home = siblings.find((p) => p.id === room.projectId);
  if (!home)
    throw new Error(`master voice: room ${room.id} has no home project in its organization`);
  const owner = ownerOfMessage({
    served: terms.projects,
    home: home.slug,
    threadOwner: await threadOwnerOf(room, m.thread),
    text: m.text,
  });
  const project = siblings.find((p) => p.slug === owner.project);
  if (!project) {
    throw new Error(
      `master voice: ${owner.project} is named by the binding's masterVoice but is no project of its organization`,
    );
  }
  return { ...owner, projectId: project.id };
}

/**
 * The refusal a bot-to-master relay act takes in a converted room (ISS-1885): the master voices the
 * room, so a relay beside that would be the second path REQ-128 removes. Null for any other room.
 */
export async function relayClosedRefusal(
  room: Pick<RoomRow, 'bindingId' | 'rid'>,
  relay: string,
  instead: string,
): Promise<Outcome<never> | null> {
  if (!(await masterVoiceOf(room))) return null;
  return no(
    'SUPPORT_RELAY_CLOSED',
    '/action',
    `${room.rid} is voiced by its project's master (its binding carries \`masterVoice\`), so ${relay} is closed there: no room session stands between the person and the master. ${instead} Nothing was done.`,
  );
}

/** Wakes the owner's master in the transaction that wrote the owner: the wake only brings its sweep sooner. */
export async function wakeOwner(
  tx: Parameters<typeof emitEvent>[0],
  owner: RecordedOwner,
  messageRow: string,
): Promise<void> {
  await emitEvent(tx, 'roomAsk.asked', { projectId: owner.projectId, askId: messageRow });
}
