// FB-1291: a drop of the only live issue carrying an agreed requirement would leave that requirement
// with nothing delivering it and nobody told. The drop is refused naming each requirement it would
// strand, unless the requirement holds a reasoned decision or every live BC already has a verdict
// recorded at the requirement.

import { DELIVERING_STATUSES } from '@forge/contracts/requirements';
import { sql } from 'drizzle-orm';
import type { GuardContext, GuardFault } from './transition-guards.js';

interface Stranded {
  id: string;
  seq: number;
  title: string;
  status: string;
  unjudged: number;
}

const delivering = sql.join(
  DELIVERING_STATUSES.map((s) => sql`${s}`),
  sql`, `,
);

async function strandedBy(ctx: GuardContext): Promise<Stranded[]> {
  const rows = (await ctx.executor.execute(sql`
    SELECT r.id, r.req_seq AS seq, r.title, r.status,
           (SELECT count(*)::int FROM requirement_criteria bc
             WHERE bc.requirement_id = r.id AND bc.retired_revision IS NULL
               AND NOT EXISTS (SELECT 1 FROM requirement_criterion_verdicts v
                                WHERE v.requirement_criterion_id = bc.id AND v.verdict <> 'skipped')
           ) AS unjudged
      FROM issues i JOIN requirements r ON r.id = i.requirement_id
     WHERE i.id = ${ctx.issue.id}
       AND r.status IN (${delivering})
       AND NOT EXISTS (SELECT 1 FROM issues o
                        WHERE o.requirement_id = r.id AND o.id <> i.id AND o.status <> 'dropped')
       AND NOT EXISTS (SELECT 1 FROM comments c
                        WHERE c.requirement_id = r.id AND c.intent = 'decision'
                          AND btrim(coalesce(c.decision ->> 'reason', '')) <> '')`)) as unknown as Stranded[];
  return rows.filter((r) => r.unjudged > 0);
}

export async function dropStrandFault(ctx: GuardContext): Promise<GuardFault | null> {
  const stranded = await strandedBy(ctx);
  if (stranded.length === 0) return null;
  const { projectId } = ctx.issue;
  const named = stranded
    .map((r) => `REQ-${r.seq} "${r.title}" (${r.status}, ${r.unjudged} BC(s) unjudged)`)
    .join(', ');
  const ways = stranded
    .map(
      (r) =>
        `for REQ-${r.seq}: link another issue to carry it (\`POST /api/projects/${projectId}/requirements/REQ-${r.seq}/issues\` { "issue": "<key>" }), record a decision at the requirement saying why it stands with no carrier (\`POST /api/projects/${projectId}/requirements/REQ-${r.seq}/comments\` { "intent": "decision", "decision": { "decision", "reason" } }), or judge its BCs at the requirement (\`POST /api/projects/${projectId}/requirements/REQ-${r.seq}/verdicts\`)`,
    )
    .join('; ');
  return {
    code: 'DROP_STRANDS_REQUIREMENT',
    detail: `this issue is the only live issue carrying ${named}, so dropping it would leave that requirement agreed with nothing delivering it. Before the drop, ${ways}; then drop it again.`,
    details: {
      from: ctx.from,
      to: ctx.to,
      requirements: stranded.map((r) => ({
        id: r.id,
        key: `REQ-${r.seq}`,
        status: r.status,
        unjudged: r.unjudged,
      })),
    },
  };
}
