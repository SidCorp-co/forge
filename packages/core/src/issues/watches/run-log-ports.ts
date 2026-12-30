// What a `workflow_runs` watch reads through the adapters, which the issue kernel may not import: the
// connected store holding a workflow, and that workflow's runs since a time. The composition root
// provides them (`watch-ports.ts`) from `integrations/workflow-run-log.ts`.

import { portSlot } from '../../lib/port-slot.js';

/** A workflow run as a watch reads it (`integrations/types.ts:WorkflowRun`). */
export interface RunLogRun {
  readonly id: string;
  readonly startedAt: string;
  readonly status: string;
  readonly steps: ReadonlyArray<{ seq: number; node: string; status: string; text: string }>;
}

/** Where a watched workflow was found, or why not (`integrations/workflow-run-log.ts:RunLogWorkflow`). */
export type RunLogWorkflow =
  | { readonly kind: 'found'; readonly shop: string; readonly platform: string }
  | { readonly kind: 'not_connected' }
  | { readonly kind: 'unreadable'; readonly reasons: readonly string[] }
  | { readonly kind: 'absent'; readonly held: Readonly<Record<string, readonly string[]>> }
  | { readonly kind: 'ambiguous'; readonly shops: readonly string[] }
  | { readonly kind: 'shop_unknown'; readonly shops: readonly string[] };

export interface WatchRunLogPorts {
  findRunLogWorkflow: (
    projectId: string,
    workflow: string,
    shop?: string,
  ) => Promise<RunLogWorkflow>;
  readRunLogSince: (
    projectId: string,
    args: { shop: string; workflow: string; since: Date; limit: number },
  ) => Promise<
    | { readonly ok: true; readonly value: readonly RunLogRun[] }
    | { readonly ok: false; readonly reason: string }
  >;
}

const slot = portSlot<WatchRunLogPorts>('issue watches', 'provideWatchRunLogPorts');
export const provideWatchRunLogPorts = slot.provide;
export const findRunLogWorkflow = slot.port('findRunLogWorkflow');
export const readRunLogSince = slot.port('readRunLogSince');
