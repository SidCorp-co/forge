import type {
  TreeAskView,
  TreeDecisionView,
  TreeNodeView,
} from '@forge/contracts/conversation-tree';
import { TREE_NODE_STATES } from '@forge/contracts/conversation-tree';
import { db } from '../db/client.js';
import { readBranch, readEffectiveDecisions, readNodes, readOpenAsks } from './tree-read.js';
import { channelOf } from './tree-shared.js';

const ENDED: ReadonlySet<string> = new Set(['decided', 'closed', 'dropped']);
const READS_LISTED_MAX = 10;
const STATE_LISTED_MAX = 40;

export interface HandedPoint {
  node: string;
  kind: string;
  state: string;
  statement: string;
  fields?: Record<string, string | number | boolean>;
}

export interface HandedAsk {
  ask: string;
  person: string;
  subject: string;
  asked: string;
  since: string;
  sent: boolean;
}

export interface HandedDecision {
  decision: string;
  by: string;
  subject: string;
  decided: string;
  at: string;
}

export interface MessageReads {
  path: HandedPoint[];
  details: HandedPoint[];
  openAsks: HandedAsk[];
  decisions: HandedDecision[];
  nextStep: string;
  leftOut?: { openAsks: number; decisions: number };
}

const pointOf = (n: TreeNodeView): HandedPoint => ({
  node: n.id,
  kind: n.kind,
  state: n.state,
  statement: n.statement,
  ...(Object.keys(n.fields).length ? { fields: n.fields } : {}),
});

const askOf = (a: TreeAskView): HandedAsk => ({
  ask: a.id,
  person: a.personLabel ?? a.person,
  subject: a.subject,
  asked: a.statement,
  since: a.sentAt ?? a.reservedAt,
  sent: a.state === 'sent',
});

const decisionOf = (d: TreeDecisionView): HandedDecision => ({
  decision: d.id,
  by: d.basis === 'stated' ? (d.decidedByLabel ?? d.decidedBy) : `the room's agent (${d.basis})`,
  subject: d.subject,
  decided: d.conditions ? `${d.statement} (${d.conditions})` : d.statement,
  at: d.decidedAt,
});

const nearFirst =
  <T extends { conversation: string; node: string | null }>(room: string, on: Set<string>) =>
  (a: T, b: T): number => {
    const rank = (r: T) => (r.node && on.has(r.node) ? 0 : r.conversation === room ? 1 : 2);
    return rank(a) - rank(b);
  };

function nextStepOf(onBranch: readonly TreeAskView[]): string {
  const [first] = onBranch;
  if (!first) {
    return 'yours: nobody was asked anything on this point, so nothing on it waits on the person';
  }
  const since = first.sentAt ?? first.reservedAt;
  return `${first.personLabel ?? first.person} was asked "${first.subject}" at ${since} and has not answered: do not ask again`;
}

export async function messageReadsOf(
  conversationId: string,
  message: string,
): Promise<MessageReads | null> {
  const channel = await channelOf(db, conversationId);
  if (!channel) return null;
  const read = await readBranch(channel, { message });
  if (!read.ok || !read.value.message?.placed) return null;
  const { path, details, openAsks, decisions } = read.value;
  const on = new Set([...path, ...details].map((n) => n.id));
  const asks = [...openAsks].sort(nearFirst(conversationId, on));
  const standing = [...decisions].sort(nearFirst(conversationId, on));
  const left = {
    openAsks: Math.max(0, asks.length - READS_LISTED_MAX),
    decisions: Math.max(0, standing.length - READS_LISTED_MAX),
  };
  return {
    path: path.map(pointOf),
    details: details.map(pointOf),
    openAsks: asks.slice(0, READS_LISTED_MAX).map(askOf),
    decisions: standing.slice(0, READS_LISTED_MAX).map(decisionOf),
    nextStep: nextStepOf(asks.filter((a) => a.node && on.has(a.node))),
    ...(left.openAsks || left.decisions ? { leftOut: left } : {}),
  };
}

export interface ReceiverState {
  points: (HandedPoint & { parent: string | null })[];
  otherThreads: (HandedPoint & { parent: string | null; thread: string })[];
  sameSubject: { subject: string; nodes: string[] }[];
  openAsks: HandedAsk[];
  decisions: HandedDecision[];
}

/** `since`: only the points touched and the decisions made after that instant; the open asks stay whole. */
export async function receiverStateOf(
  conversationId: string,
  since: string | null = null,
): Promise<ReceiverState> {
  const channel = await channelOf(db, conversationId);
  if (!channel)
    throw new Error(`conversations: ${conversationId} is gone; its tree cannot be read`);
  const [nodes, roomOpen, asks, decisions] = await Promise.all([
    readNodes(channel, { states: TREE_NODE_STATES }),
    channel.siblings.length
      ? readNodes(channel, { states: ['open', 'waiting'], across: 'room' })
      : Promise.resolve([] as TreeNodeView[]),
    readOpenAsks(channel),
    readEffectiveDecisions(channel),
  ]);
  // a wait whose work is done reads settled: only the live waits of the thread are listed (ISS-2111)
  const listed = nodes.filter((n) => !(n.kind === 'wait' && ENDED.has(n.state)));
  const newest = [...listed]
    .filter((n) => since === null || n.lastTouchedAt > since)
    .sort((a, b) => a.lastTouchedAt.localeCompare(b.lastTouchedAt))
    .slice(-STATE_LISTED_MAX);
  const near = new Set(newest.map((n) => n.id));
  const others = roomOpen
    .filter((n) => n.conversation !== conversationId)
    .sort((a, b) => a.lastTouchedAt.localeCompare(b.lastTouchedAt))
    .slice(-STATE_LISTED_MAX);
  return {
    points: newest.map((n) => ({ ...pointOf(n), parent: n.parent })),
    otherThreads: others.map((n) => ({ ...pointOf(n), parent: n.parent, thread: n.conversation })),
    sameSubject: sameSubjectOf([
      ...roomOpen,
      ...nodes.filter((n) => n.state === 'open' || n.state === 'waiting'),
    ]),
    openAsks: [...asks].sort(nearFirst(conversationId, near)).slice(0, STATE_LISTED_MAX).map(askOf),
    decisions: [...decisions]
      .filter((d) => since === null || d.decidedAt > since)
      .sort(nearFirst(conversationId, near))
      .slice(0, STATE_LISTED_MAX)
      .map(decisionOf),
  };
}

export const SUBJECT_FIELDS = ['issue', 'commit'] as const;

export function sameSubjectOf(
  nodes: readonly TreeNodeView[],
): { subject: string; nodes: string[] }[] {
  const by = new Map<string, Set<string>>();
  for (const n of nodes) {
    if (n.parent !== null) continue;
    for (const f of SUBJECT_FIELDS) {
      const v = n.fields[f];
      if (typeof v !== 'string' || v.trim() === '') continue;
      const key = `${f} ${v.trim().toLowerCase()}`;
      by.set(key, (by.get(key) ?? new Set()).add(n.id));
    }
  }
  return [...by.entries()]
    .filter(([, ids]) => ids.size > 1)
    .map(([subject, ids]) => ({ subject, nodes: [...ids] }));
}
