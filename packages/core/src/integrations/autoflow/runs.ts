/**
 * A Backend Builder workflow's run log, read for an issue watch (ISS-2283): the workflow codes the
 * store holds, and a workflow's runs started since a time with each step's logged text. The
 * platform pages runs newest first (`backendRuns(workflow:)`) and serves a run's steps in order
 * (`backendRunSteps(id:)`, `backendbuilder.graphql:BackendRunStep`).
 */

import type {
  StorefrontTargetArgs,
  WorkflowRun,
  WorkflowRunLogRead,
  WorkflowRunLogReader,
} from '../types.js';
import { autoflowLiveRead } from './live-read.js';
import type { AutoflowConfig } from './types.js';

const CODES_QUERY = 'query ForgeAutoflowWorkflowCodes { backendWorkflows { code } }';

const runsQuery = (workflow: string, limit: number) =>
  `query ForgeAutoflowRuns { backendRuns(workflow: ${JSON.stringify(workflow)}, limit: ${limit}) { items { id status started_at } } }`;

const stepsQuery = (ids: readonly string[]) =>
  `query ForgeAutoflowRunSteps { ${ids
    .map(
      (id, i) =>
        `r${i}: backendRunSteps(id: ${JSON.stringify(id)}) { seq node_id node_type status error logs output }`,
    )
    .join(' ')} }`;

interface RunRow {
  id?: string | null;
  status?: string | null;
  started_at?: string | null;
}

interface StepRow {
  seq?: number | null;
  node_id?: string | null;
  node_type?: string | null;
  status?: string | null;
  error?: string | null;
  logs?: string[] | null;
  output?: unknown;
}

/** What a step said: its node, status, error, printed lines and output, as one searchable text. */
const stepText = (s: StepRow) =>
  [
    s.node_id,
    s.node_type,
    s.status,
    s.error,
    ...(s.logs ?? []),
    s.output == null ? '' : JSON.stringify(s.output),
  ]
    .filter((part) => typeof part === 'string' && part.length > 0)
    .join(' ');

async function workflowCodes(args: StorefrontTargetArgs): Promise<WorkflowRunLogRead<string[]>> {
  const read = await autoflowLiveRead(args, args.config as AutoflowConfig, CODES_QUERY);
  if (!read.ok) return { ok: false, reason: read.reason };
  const rows = (read.data.backendWorkflows as Array<{ code?: string | null }> | null) ?? [];
  return { ok: true, value: rows.flatMap((w) => (w.code ? [w.code] : [])) };
}

async function runsSince(
  args: StorefrontTargetArgs & { workflow: string; since: Date; limit: number },
): Promise<WorkflowRunLogRead<WorkflowRun[]>> {
  const config = args.config as AutoflowConfig;
  const page = await autoflowLiveRead(args, config, runsQuery(args.workflow, args.limit));
  if (!page.ok) return { ok: false, reason: page.reason };
  const items = ((page.data.backendRuns as { items?: RunRow[] | null } | null)?.items ?? []).filter(
    (r): r is RunRow & { id: string; started_at: string } =>
      !!r.id &&
      !!r.started_at &&
      // the platform stamps a start to the second: a run in the second the watch was armed counts
      Date.parse(r.started_at) >= Math.floor(args.since.getTime() / 1000) * 1000,
  );
  if (items.length === 0) return { ok: true, value: [] };
  const steps = await autoflowLiveRead(args, config, stepsQuery(items.map((r) => r.id)));
  if (!steps.ok) return { ok: false, reason: steps.reason };
  return {
    ok: true,
    value: items.map((run, i) => ({
      id: run.id,
      startedAt: new Date(run.started_at).toISOString(),
      status: run.status ?? '',
      steps: ((steps.data[`r${i}`] as StepRow[] | null) ?? []).map((s) => ({
        seq: s.seq ?? 0,
        node: s.node_id ?? '',
        status: s.status ?? '',
        text: stepText(s),
      })),
    })),
  };
}

export const autoflowWorkflowRunLog: WorkflowRunLogReader = {
  label: 'SidCorp Auto',
  workflowCodes,
  runsSince,
};
