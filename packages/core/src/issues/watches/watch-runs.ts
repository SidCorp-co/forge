// ISS-2283: a run log carries customers' orders, so a cited step's excerpt passes the personal-data scrubber.

import type { WatchRefusalCode } from '@forge/contracts/issues';
import { scrubLogText, scrubPersonalData } from '@forge/observability';
import { sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import type { WatchScope } from '../../db/schema-issue-watches.js';
import { refuser } from '../../lib/refusal.js';
import {
  bindingEnvironments,
  findRunLogWorkflow,
  type RunLogStore,
  readRunLogSince,
} from './run-log-ports.js';
import type { WatchRow } from './watch-sources.js';

const refuseWatch = refuser<WatchRefusalCode>('WATCH_REFUSED');

const RUNS_READ = 20;
const EXCERPT = 300;

/** Each store as the binding naming it: its id, its store and the environment deploying through it. */
async function storesNamed(projectId: string, stores: readonly RunLogStore[]): Promise<string> {
  const environments = await bindingEnvironments(projectId);
  return stores
    .map((s) => {
      const env = environments.get(s.binding);
      return `\`${s.binding}\` (store ${s.shop}${env ? `, environment ${env}` : ''})`;
    })
    .join('; ');
}

export async function runLogScope(projectId: string, scope: WatchScope): Promise<WatchScope> {
  const { workflow, shop, binding } = scope;
  if (!workflow || scope.kind !== undefined) {
    throw refuseWatch(
      'WATCH_SCOPE_INVALID',
      'a `workflow_runs` watch names the workflow whose run log it reads, by its code, and nothing else: `"scope": {"workflow": "<workflow code>"}`, with `"shop"` only where the project connects more than one store, and `"binding"` (a binding id) where two bindings connect the same store.',
      'scope',
    );
  }
  const found = await findRunLogWorkflow(projectId, workflow, { shop, binding });
  switch (found.kind) {
    case 'found':
      return { workflow, shop: found.store.shop, binding: found.store.binding };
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
        `workflow \`${workflow}\` is in more than one connected store, each named by its binding: ${await storesNamed(projectId, found.stores)}. Name the one to watch in \`scope.binding\`.`,
        'scope.binding',
      );
    case 'store_unknown': {
      const sent = binding !== undefined ? `binding \`${binding}\`` : `store \`${shop}\``;
      throw refuseWatch(
        'WATCH_WORKFLOW_UNKNOWN',
        `no connected ${sent}${binding !== undefined && shop !== undefined ? ` of store \`${shop}\`` : ''}; the project connects ${await storesNamed(projectId, found.stores)}. Name one by its binding in \`scope.binding\`.`,
        binding !== undefined ? 'scope.binding' : 'scope.shop',
      );
    }
    case 'absent': {
      const held = found.held
        .map(({ store, codes }) => `${store.shop}: ${codes.length > 0 ? codes.join(', ') : 'none'}`)
        .join('; ');
      throw refuseWatch(
        'WATCH_WORKFLOW_UNKNOWN',
        `no connected store holds a workflow with code \`${workflow}\`. The stores hold ${held}.`,
        'scope.workflow',
      );
    }
  }
}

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
  // scrubbed before it is cut, so a cut never leaves half a secret the scrubber cannot see
  excerpt: scrubPersonalData(`${s.node}: ${s.text}`.slice(0, 4 * EXCERPT)).text.slice(0, EXCERPT),
});

export async function readRunLog(args: {
  projectId: string;
  scope: WatchScope;
  since: Date;
  badPattern: string;
  expectedPattern: string;
  limit: number;
}): Promise<RunLogMatch> {
  const { workflow, shop, binding } = args.scope;
  if (!workflow || !shop) {
    return { ok: false, reason: 'the watch names no workflow and store to read' };
  }
  const read = await readRunLogSince(args.projectId, {
    shop,
    binding,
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
