// Signals only, from the port's own reads, so every sink answers alike; the message text is never returned.

import { cuesOf, labelledSecret } from './meaning.js';
import { subjectCovers } from './rules.js';
import type { TreeNodeView } from '@forge/contracts/conversation-tree';
import type { TreeCall, TreeOutcome, TreePort } from './port.js';

export const ANALYSIS_KINDS = ['secret', 'ruling', 'follow-up', 'question', 'routing-hint'] as const;
export type AnalysisKind = (typeof ANALYSIS_KINDS)[number];

export interface MessageAnalysis {
  message: { id: string; seq: number; placed: boolean };
  kinds: AnalysisKind[];
  signals: {
    secrets: string[];
    question: boolean;
    followUp: { underNode: string | null; answersAsk: string | null } | null;
    touchesDecisions: string[];
    routeTo: { node: string; statement: string }[];
    cues: { question: string | null; ruling: string | null; followUp: string | null; routing: string | null };
  };
}

const SECRET_SHAPES: readonly [string, RegExp][] = [
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['bearer-token', /\bbearer\s+[a-z0-9._~+/=-]{16,}/i],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ['aws-access-key', /\bAKIA[0-9A-Z]{16}\b/],
  ['github-token', /\bgh[pousr]_[A-Za-z0-9]{30,}\b/],
  ['api-key', /\bsk-[A-Za-z0-9_-]{20,}/],
];

export function secretShapesIn(text: string): string[] {
  const named = SECRET_SHAPES.filter(([, re]) => re.test(text)).map(([name]) => name);
  return labelledSecret(text) ? [...named, 'labelled-secret'] : named;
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
  const cues = cuesOf(m.content);
  const question = cues.question !== null;
  const path = branch.value.path;
  const answersAsk = branch.value.openAsks.find((a) => a.node !== null && path.some((p) => p.id === a.node));
  const followUp =
    (m.placed && (path.length > 1 || answersAsk)) || cues.followUp
      ? { underNode: path.length > 1 ? (path[path.length - 2]?.id ?? null) : null, answersAsk: answersAsk?.id ?? null }
      : null;
  const touchesDecisions = branch.value.decisions
    .filter((d) => subjectCovers({ subject: d.subject, kind: d.kind }, m.content))
    .map((d) => d.id);
  let routeTo: { node: string; statement: string }[] = [];
  if (!m.placed) {
    const open: TreeNodeView[] = [];
    let after: string | undefined;
    do {
      const page = await port.readNodes(call, { after });
      if (!page.ok) return page;
      open.push(...page.value.nodes);
      after = page.value.next ?? undefined;
    } while (after);
    routeTo = open
      .filter((n) => subjectCovers({ subject: n.statement, kind: null }, m.content))
      .slice(0, 3)
      .map((n) => ({ node: n.id, statement: n.statement }));
  }
  const fired: Record<AnalysisKind, boolean> = {
    secret: secrets.length > 0,
    ruling: touchesDecisions.length > 0 || cues.ruling !== null,
    'follow-up': followUp !== null,
    question,
    'routing-hint': routeTo.length > 0 || cues.routing !== null,
  };
  return {
    ok: true,
    value: {
      message: { id: m.id, seq: m.seq, placed: m.placed },
      kinds: ANALYSIS_KINDS.filter((k) => fired[k]),
      signals: { secrets, question, followUp, touchesDecisions, routeTo, cues },
    },
  };
}
