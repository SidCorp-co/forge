/** ISS-1679 (ISS-1717 c29): the room-session pilot against old Babo, per room and kind; `ROOM_KIND_DEFINITIONS` says how each figure is read. */

import { median, percentile } from './reply-burst.js';
import { HEDGE_PATTERN } from './reply-patterns.js';
import vi from './room-kind-phrases.json' with { type: 'json' };
import { isCoreThread } from './rules.js';

export type ReplyKind = 'room_session' | 'old_babo';

export const KIND_OF_DOOR: Readonly<Record<string, ReplyKind>> = {
  'support-reply': 'room_session',
  'operations-reply': 'room_session',
  'chat-sync': 'old_babo',
  'escalation-synthesis': 'old_babo',
  'agent-chat-completion': 'old_babo',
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
  kind: 'delivery_proof.door: support-reply or operations-reply is a room session; chat-sync, escalation-synthesis or agent-chat-completion is old Babo; any other assistant row (code-authored, a master post, no door) is no reply of either kind, but still ends the wait it answered',
  project:
    "a conversation belongs to a project while it holds a live handle of that project (conversations/scope.ts:derivedScope): every conversation is opened with its project's handle (store.ts:openConversationIn) and a room session's thread widens to its room's project (thread.ts:threadConversationOf), so one rule scopes both kinds; on 2026-12-27 all 235 of forge's conversations carried one",
  waiting:
    "a person message waits on an answer unless it @-names somebody who writes in the room as a person (another agent such as roto, or a person): Forge's own agents post as assistant rows, so a message naming them still waits (owner ruling 2026-12-09: a message addressed to another named agent or person is never owed)",
  replyTime:
    'seconds from the earliest waiting person message of the place to the reply of that kind that ends the wait; median and p90 per room and kind',
  wrongPlace: `a reply posted in a place where nobody waits, while another place of the same room holds a person message waiting for at most ${WRONG_PLACE_MINUTES} minutes: the answer went where it was not asked; a thread core opened for its own note (rules.ts:isCoreThread) never counts`,
  guessCorrected:
    'a reply carrying a guess (GUESS_PATTERN: the reply audit\'s unchecked hedges, room-kind-phrases.json guess, "probably", "I think") followed later in the same place by a correction (CORRECTION_PATTERN), from a person or the agent itself',
  ownerCorrection:
    "a message of the room's named owner (the binding's grants.owner chat account, support/owner-of-thread.ts:ownerForProject, matched on conversation_messages.author_key) carrying a correction (CORRECTION_PATTERN), written after a reply in the same place: counted to the kind of the last reply there; a room no binding of the project names an owner for counts none and reads owner null",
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
  medianReplySeconds: number;
  p90ReplySeconds: number;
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
        medianReplySeconds: median(t.seconds),
        p90ReplySeconds: percentile(t.seconds, 0.9),
        wrongPlaceReplies: t.wrongPlace,
        guesses: t.guesses,
        guessesCorrected: t.guessesCorrected,
        ownerCorrections: t.ownerCorrections,
      });
    }
  }
  return out;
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
