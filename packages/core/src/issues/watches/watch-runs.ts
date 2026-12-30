// A watch on a connected platform's workflow run log (ISS-2283): the workflow is checked against the
// connected store when the watch is stored, and each settle pass reads the runs started since it was
// armed and matches every step's logged text with the watch's Postgres patterns, the same `~` the
// other sources use. A cited step keeps its run and step, and its excerpt passes the personal-data
// scrubber, which removes every secret shape first: a run log carries customers' orders.

import type { WatchRefusalCode } from '@forge/contracts/issues';
import { scrubLogText, scrubPersonalData } from '@forge/observability';
import { sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import type { WatchScope } from '../../db/schema-issue-watches.js';
import { refuser } from '../../lib/refusal.js';
import { findRunLogWorkflow, readRunLogSince } from './run-log-ports.js';
import type { WatchRow } from './watch-sources.js';

const refuseWatch = refuser<WatchRefusalCode>('WATCH_REFUSED');

/** How many of a workflow's newest runs one pass reads. */
const RUNS_READ = 20;
const EXCERPT = 300;

/** The scope a workflow_runs watch is stored with: the workflow, and the store core found it in. */
export async function runLogScope(projectId: string, scope: WatchScope): Promise<WatchScope> {
  const workflow = scope.workflow;
  if (!workflow || scope.kind !== undefined) {
    throw refuseWatch(
      'WATCH_SCOPE_INVALID',
      'a `workflow_runs` watch names the workflow whose run log it reads, by its code, and nothing else: `"scope": {"workflow": "<workflow code>"}`, with `"shop"` only where the project connects more than one store.',
      'scope',
    );
  }
  const found = await findRunLogWorkflow(projectId, workflow, scope.shop);
  switch (found.kind) {
    case 'found':
      return { workflow, shop: found.shop };
    case 'not_connected':
      throw refuseWatch(
        'WATCH_RUN_LOG_NOT_CONNECTED',
        'this project has no SidCorp Auto connection, so no workflow run log can be read and a watch on one would stay silent. Bind the project to its SidCorp Auto store first, or watch a source Forge logs itself.',
        'source',
      );
    case 'unreadable':
      throw refuseWatch(
        'WATCH_RUN_LOG_UNREADABLE',
        `the connected store's workflows could not be read, so \`${workflow}\` could not be checked: ${scrubLogText(found.reasons.join('; '))}. Store the watch once the connection reads again.`,
        'scope.workflow',
      );
    case 'ambiguous':
      throw refuseWatch(
        'WATCH_WORKFLOW_AMBIGUOUS',
        `workflow \`${workflow}\` is in more than one connected store (${found.shops.join(', ')}): name the one to watch in \`scope.shop\`.`,
        'scope.shop',
      );
    case 'shop_unknown':
      throw refuseWatch(
        'WATCH_WORKFLOW_UNKNOWN',
        `no connected store is \`${scope.shop}\`; the project connects ${found.shops.join(', ')}.`,
        'scope.shop',
      );
    case 'absent': {
      const held = Object.entries(found.held)
        .map(([shop, codes]) => `${shop}: ${codes.length > 0 ? codes.join(', ') : 'none'}`)
        .join('; ');
      throw refuseWatch(
        'WATCH_WORKFLOW_UNKNOWN',
        `no connected store holds a workflow with code \`${workflow}\`. The stores hold ${held}.`,
        'scope.workflow',
      );
    }
  }
}

/** What one pass read of a watched run log: the matching steps, or why the log could not be read. */
export type RunLogMatch =
  | { readonly ok: true; readonly bad: WatchRow[]; readonly good: WatchRow[] }
  | { readonly ok: false; readonly reason: string };

interface Step {
  run: string;
  step: number;
  node: string;
  at: string;
  text: string;
}

async function matching(steps: readonly Step[], pattern: string, limit: number): Promise<Step[]> {
  if (steps.length === 0) return [];
  const hits = (await db.execute(sql`
    SELECT (t.i - 1)::int AS i
      FROM jsonb_array_elements_text(${JSON.stringify(steps.map((s) => s.text))}::jsonb)
           WITH ORDINALITY AS t(x, i)
     WHERE t.x ~ ${pattern}
     ORDER BY t.i LIMIT ${limit}`)) as unknown as Array<{ i: number }>;
  return hits.flatMap((h) => steps[h.i] ?? []);
}

const cited = (s: Step): WatchRow => ({
  id: `${s.run}#${s.step}`,
  at: s.at,
  run: s.run,
  step: s.step,
  // scrubbed whole before it is cut, so a cut never leaves half a secret the scrubber cannot see
  excerpt: scrubPersonalData(`${s.node}: ${s.text}`.slice(0, 4 * EXCERPT)).text.slice(0, EXCERPT),
});

/** The steps of the watched workflow's runs since `since` matching each pattern, or why none were read. */
export async function readRunLog(args: {
  projectId: string;
  scope: WatchScope;
  since: Date;
  badPattern: string;
  expectedPattern: string;
  limit: number;
}): Promise<RunLogMatch> {
  const { workflow, shop } = args.scope;
  if (!workflow || !shop) {
    return { ok: false, reason: 'the watch names no workflow and store to read' };
  }
  const read = await readRunLogSince(args.projectId, {
    shop,
    workflow,
    since: args.since,
    limit: RUNS_READ,
  });
  if (!read.ok) return { ok: false, reason: scrubLogText(read.reason) };
  const steps: Step[] = read.value.flatMap((run) =>
    run.steps.map((s) => ({
      run: run.id,
      step: s.seq,
      node: s.node,
      at: run.startedAt,
      text: s.text,
    })),
  );
  const bad = await matching(steps, args.badPattern, args.limit);
  const good = bad.length === 0 ? await matching(steps, args.expectedPattern, args.limit) : [];
  return { ok: true, bad: bad.map(cited), good: good.map(cited) };
}
