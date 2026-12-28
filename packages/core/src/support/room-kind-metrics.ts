/** ISS-1679 (ISS-1717 c29): the room-session pilot against old Babo, per room and kind; `ROOM_KIND_DEFINITIONS` says how each figure is read. */

import { median, percentile } from './reply-burst.js';
import { HEDGE_PATTERN } from './reply-patterns.js';
import vi from './room-kind-phrases.json' with { type: 'json' };
import { isCoreThread } from './rules.js';

export type ReplyKind = 'room_session' | 'old_babo';

/** The door a read names a transcript-door reply recorded with no door of its own (`room-kind-read.ts`). */
export const DELIVERED_REPLY = 'delivered-reply';

export const KIND_OF_DOOR: Readonly<Record<string, ReplyKind>> = {
  'support-reply': 'room_session',
  'operations-reply': 'room_session',
  'chat-sync': 'old_babo',
  'escalation-synthesis': 'old_babo',
  'agent-chat-completion': 'old_babo',
  [DELIVERED_REPLY]: 'old_babo',
};

export const WRONG_PLACE_MINUTES = 15;

export const GUESS_PATTERN = [
  HEDGE_PATTERN,
  ...vi.guess,
  '(?<![\\p{L}])(?:probably|maybe|perhaps|likely)(?![\\p{L}])',
  'I\\s+(?:think|guess|believe)',
  'might\\s+be',
].join('|');

export const CORRECTION_PATTERN = [
  ...vi.correction,
  '(?<![\\p{L}])(?:wrong|incorrect|actually|correction)(?![\\p{L}])',
  '(?:^|\\s)no,\\s',
].join('|');

const guess = new RegExp(GUESS_PATTERN, 'iu');
const correction = new RegExp(CORRECTION_PATTERN, 'iu');

export const ROOM_KIND_DEFINITIONS = {
  source:
    'conversation_messages of rocketchat conversations; the room is the second word of conversations.external_id ("<server> <rid> <thread>"), the place is the conversation (one thread, or the room top level)',
  kind: 'delivery_proof.door: support-reply or operations-reply is a room session (support/thread.ts:postInThread); chat-sync, escalation-synthesis or agent-chat-completion is old Babo (conversations/transcript.ts:recordDeliveredReply, which wrote no door before 2026-12-27: a row it wrote, a delivery_proof with no door, reads delivered-reply and counts as old Babo); any other assistant row (code-authored, or no delivery_proof) is no reply of either kind, but still ends the wait it answered',
  project:
    "only the rooms the project is bound to are read (a room it holds, or one an active rocketchat binding of it names); within them a conversation belongs to a project while it holds a live handle of that project (conversations/scope.ts:derivedScope): every conversation is opened with its project's handle (store.ts:openConversationIn) and a room session's thread widens to its room's project (thread.ts:threadConversationOf), so one rule scopes both kinds; on 2026-12-27 all 235 of forge's conversations carried one. A conversation carrying live handles of several projects (a thread of a room several projects bind, widened to each) belongs only to those whose points the receiver placed in it (conversation_nodes.project_id), so a shared room is not read whole under every project binding it",
  waiting:
    "a person message waits on an answer unless it @-names somebody who writes in the room as a person (another agent such as roto, or a person): Forge's own agents post as assistant rows, so a message naming them still waits (owner ruling 2026-12-09: a message addressed to another named agent or person is never owed)",
  replyTime:
    'seconds from the earliest waiting person message of the place to the reply of that kind that ends the wait; median and p90 per room and kind, null where no reply of that kind ended a wait',
  wrongPlace: `a reply posted in a place where nobody waits, while another place of the same room holds a person message waiting for at most ${WRONG_PLACE_MINUTES} minutes: the answer went where it was not asked; a thread core opened for its own note (rules.ts:isCoreThread) never counts`,
  guessCorrected:
    'a reply carrying a guess (GUESS_PATTERN: the reply audit\'s unchecked hedges, room-kind-phrases.json guess, "probably", "I think") whose next message in the same place, a person\'s or the agent\'s own, carries a correction (CORRECTION_PATTERN); a later message does not reach back to it, so a long thread\'s every "sai" or "actually" does not correct every guess before it',
  ownerCorrection:
    "a message of the room's named owner (the binding's grants.owner chat account, support/owner-of-thread.ts:ownerForProject, matched on conversation_messages.author_key) carrying a correction (CORRECTION_PATTERN), written after a reply in the same place: counted to the kind of the last reply there; a room no binding of the project names an owner for counts none and reads owner null",
  assistantRows:
    'every assistant row read per room, by the door it was read with (none where it carries no delivery_proof): a door no kind maps (code-authored, none) is why a room shows fewer replies than rows, and no chat-sync, escalation-synthesis, agent-chat-completion or delivered-reply row means old Babo wrote no reply the project holds there',
} as const;

export interface RecordedMessage {
  place: string;
  room: string;
  thread: string;
  role: 'user' | 'assistant' | 'system';
  door: string | null;
  authorKey: string | null;
  authorLabel: string | null;
  at: Date;
  text: string;
}

export interface RoomKindMetrics {
  room: string;
  kind: ReplyKind;
  owner: string | null;
  replies: number;
  timedReplies: number;
  medianReplySeconds: number | null;
  p90ReplySeconds: number | null;
  wrongPlaceReplies: number;
  guesses: number;
  guessesCorrected: number;
  ownerCorrections: number;
}

interface Tally {
  replies: number;
  seconds: number[];
  wrongPlace: number;
  guesses: number;
  guessesCorrected: number;
  ownerCorrections: number;
}

interface Place {
  waitingSince: Date | null;
  lastKind: ReplyKind | null;
  openGuesses: ReplyKind[];
}

const MENTION = /(?:^|[^A-Za-z0-9._%+-])@([A-Za-z0-9][A-Za-z0-9._-]*)/g;
const mentioned = (text: string) =>
  [...text.matchAll(MENTION)].map((m) => (m[1] as string).replace(/[.]+$/, '').toLowerCase());

/** Each room's figures per kind from its recorded messages; `owners` maps a room to its owner's chat account. */
export function roomKindMetricsOf(
  messages: readonly RecordedMessage[],
  owners: ReadonlyMap<string, string | null> = new Map(),
): RoomKindMetrics[] {
  const byRoom = new Map<string, RecordedMessage[]>();
  for (const m of messages) byRoom.set(m.room, [...(byRoom.get(m.room) ?? []), m]);
  const out: RoomKindMetrics[] = [];
  for (const [room, rows] of [...byRoom].sort((a, b) => a[0].localeCompare(b[0]))) {
    const owner = owners.get(room) ?? null;
    const tallies = tallyRoom(rows, owner);
    for (const kind of ['room_session', 'old_babo'] as const) {
      const t = tallies.get(kind);
      if (!t) continue;
      out.push({
        room,
        kind,
        owner,
        replies: t.replies,
        timedReplies: t.seconds.length,
        medianReplySeconds: t.seconds.length > 0 ? median(t.seconds) : null,
        p90ReplySeconds: t.seconds.length > 0 ? percentile(t.seconds, 0.9) : null,
        wrongPlaceReplies: t.wrongPlace,
        guesses: t.guesses,
        guessesCorrected: t.guessesCorrected,
        ownerCorrections: t.ownerCorrections,
      });
    }
  }
  return out;
}

export interface DoorCount {
  room: string;
  door: string;
  rows: number;
}

/** How many assistant rows each room holds per door read, so a kind with no rows is told from a read that missed them. */
export function assistantRowsByDoor(messages: readonly RecordedMessage[]): DoorCount[] {
  const counts = new Map<string, DoorCount>();
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    const door = m.door ?? 'none';
    const key = `${m.room} ${door}`;
    const c = counts.get(key) ?? { room: m.room, door, rows: 0 };
    c.rows += 1;
    counts.set(key, c);
  }
  return [...counts.values()].sort(
    (a, b) => a.room.localeCompare(b.room) || a.door.localeCompare(b.door),
  );
}

function tallyRoom(rows: readonly RecordedMessage[], owner: string | null) {
  const sorted = [...rows].sort((a, b) => a.at.getTime() - b.at.getTime());
  const people = new Set(
    sorted.flatMap((m) =>
      m.role === 'user' && m.authorLabel ? [m.authorLabel.toLowerCase()] : [],
    ),
  );
  const places = new Map<string, Place>();
  const tallies = new Map<ReplyKind, Tally>();
  const tally = (k: ReplyKind) => {
    const t = tallies.get(k) ?? {
      replies: 0,
      seconds: [],
      wrongPlace: 0,
      guesses: 0,
      guessesCorrected: 0,
      ownerCorrections: 0,
    };
    tallies.set(k, t);
    return t;
  };
  const corrected = (p: Place) => {
    for (const k of p.openGuesses) tally(k).guessesCorrected += 1;
    p.openGuesses = [];
  };
  for (const m of sorted) {
    const p = places.get(m.place) ?? { waitingSince: null, lastKind: null, openGuesses: [] };
    places.set(m.place, p);
    if (m.role === 'user') {
      const corrects = correction.test(m.text);
      if (corrects) corrected(p);
      p.openGuesses = [];
      if (corrects && owner && m.authorKey === owner && p.lastKind) {
        tally(p.lastKind).ownerCorrections += 1;
      }
      const elsewhere = mentioned(m.text).some((n) => people.has(n));
      if (!elsewhere && !p.waitingSince) p.waitingSince = m.at;
      continue;
    }
    if (m.role !== 'assistant') continue;
    const kind = m.door ? KIND_OF_DOOR[m.door] : undefined;
    if (kind) {
      const t = tally(kind);
      t.replies += 1;
      if (p.waitingSince)
        t.seconds.push(Math.round((m.at.getTime() - p.waitingSince.getTime()) / 1000));
      else if (!isCoreThread(m.thread) && waitingElsewhere(places, m)) t.wrongPlace += 1;
      if (correction.test(m.text)) corrected(p);
      p.openGuesses = [];
      if (guess.test(m.text)) {
        t.guesses += 1;
        p.openGuesses.push(kind);
      }
      p.lastKind = kind;
    }
    p.waitingSince = null;
  }
  return tallies;
}

function waitingElsewhere(places: ReadonlyMap<string, Place>, m: RecordedMessage): boolean {
  const floor = m.at.getTime() - WRONG_PLACE_MINUTES * 60_000;
  return [...places].some(
    ([place, p]) =>
      place !== m.place && p.waitingSince !== null && p.waitingSince.getTime() >= floor,
  );
}
