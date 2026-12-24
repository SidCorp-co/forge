// What the toolset says of one inbound message (REQ-144 BC-1), computed from the port's own reads
// (`readBranch`, `readNodes`) so the answer is the same whichever sink is configured. It reports
// SIGNALS the tree can check — a secret by its shape, a question by its mark, a follow-up by where
// the message already sits, a ruling by the standing decision its words cover, a routing hint by the
// open points its words cover. What the message MEANS beyond that stays the agent's reading
// (`VISION: kernel-hard-policy-soft`): `kinds` names which signals fired and nothing more, and the
// message's text is never returned.

import { subjectCovers } from './rules.js';
import type { TreeCall, TreeOutcome, TreePort } from './port.js';

export const ANALYSIS_KINDS = ['secret', 'ruling', 'follow-up', 'question', 'routing-hint'] as const;
export type AnalysisKind = (typeof ANALYSIS_KINDS)[number];

export interface MessageAnalysis {
  message: { id: string; seq: number; placed: boolean };
  kinds: AnalysisKind[];
  signals: {
    /** The names of the secret shapes found, never their values. */
    secrets: string[];
    question: boolean;
    /** The point the message already sits under, or the open ask waiting on its branch. */
    followUp: { underNode: string | null; answersAsk: string | null } | null;
    /** Effective decisions whose subject the message's words cover. */
    touchesDecisions: string[];
    /** For an unplaced message: open points whose wording its words cover, best first. */
    routeTo: { node: string; statement: string }[];
  };
}

const SECRET_SHAPES: readonly [string, RegExp][] = [
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['bearer-token', /\bbearer\s+[a-z0-9._~+/=-]{16,}/i],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ['aws-access-key', /\bAKIA[0-9A-Z]{16}\b/],
  ['github-token', /\bgh[pousr]_[A-Za-z0-9]{30,}\b/],
  ['api-key', /\bsk-[A-Za-z0-9_-]{20,}/],
  ['labelled-secret', /\b(?:password|passwd|secret|api[_ -]?key|token)\s*[:=]\s*\S{6,}/i],
];

export function secretShapesIn(text: string): string[] {
  return SECRET_SHAPES.filter(([, re]) => re.test(text)).map(([name]) => name);
}

export async function analyseMessage(
  port: TreePort,
  call: TreeCall,
  req: { message: string },
): Promise<TreeOutcome<MessageAnalysis>> {
  const branch = await port.readBranch(call, { message: req.message });
  if (!branch.ok) return branch;
  const m = branch.value.message;
  if (!m) throw new Error('argument-tree: a branch read by message answered no message');
  const secrets = secretShapesIn(m.content);
  const question = m.content.includes('?');
  const path = branch.value.path;
  const answersAsk = branch.value.openAsks.find((a) => a.node !== null && path.some((p) => p.id === a.node));
  const followUp =
    m.placed && (path.length > 1 || answersAsk)
      ? { underNode: path.length > 1 ? (path[path.length - 2]?.id ?? null) : null, answersAsk: answersAsk?.id ?? null }
      : null;
  const touchesDecisions = branch.value.decisions
    .filter((d) => subjectCovers({ subject: d.subject, kind: d.kind }, m.content))
    .map((d) => d.id);
  let routeTo: { node: string; statement: string }[] = [];
  if (!m.placed) {
    const open = await port.readNodes(call, {});
    if (!open.ok) return open;
    routeTo = open.value
      .filter((n) => subjectCovers({ subject: n.statement, kind: null }, m.content))
      .slice(0, 3)
      .map((n) => ({ node: n.id, statement: n.statement }));
  }
  const fired: Record<AnalysisKind, boolean> = {
    secret: secrets.length > 0,
    ruling: touchesDecisions.length > 0,
    'follow-up': followUp !== null,
    question,
    'routing-hint': routeTo.length > 0,
  };
  return {
    ok: true,
    value: {
      message: { id: m.id, seq: m.seq, placed: m.placed },
      kinds: ANALYSIS_KINDS.filter((k) => fired[k]),
      signals: { secrets, question, followUp, touchesDecisions, routeTo },
    },
  };
}
