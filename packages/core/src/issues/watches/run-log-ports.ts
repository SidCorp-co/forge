// What a `workflow_runs` watch reads through the adapters and the project document, which the issue
// kernel may not import: the connected store holding a workflow, that workflow's runs since a time,
// and the environment each binding deploys. The composition root provides them (`watch-ports.ts`)
// from `integrations/workflow-run-log.ts` and the project document's deploy map.

import { portSlot } from '../../lib/port-slot.js';

/** A workflow run as a watch reads it (`integrations/types.ts:WorkflowRun`). */
export interface RunLogRun {
  readonly id: string;
  readonly startedAt: string;
  readonly status: string;
  readonly steps: ReadonlyArray<{ seq: number; node: string; status: string; text: string }>;
}

/** A connected store, by the binding connecting it (`integrations/workflow-run-log.ts:RunLogStore`). */
export interface RunLogStore {
  readonly binding: string;
  readonly shop: string;
}

/** What a watch names its store by (`integrations/workflow-run-log.ts:RunLogNamed`). */
export interface RunLogNamed {
  readonly shop?: string | undefined;
  readonly binding?: string | undefined;
}

/** Where a watched workflow was found, or why not (`integrations/workflow-run-log.ts:RunLogWorkflow`). */
export type RunLogWorkflow =
  | { readonly kind: 'found'; readonly store: RunLogStore; readonly platform: string }
  | { readonly kind: 'not_connected' }
  | { readonly kind: 'unreadable'; readonly reasons: readonly string[] }
  | {
      readonly kind: 'absent';
      readonly held: ReadonlyArray<{ store: RunLogStore; codes: readonly string[] }>;
    }
  | { readonly kind: 'ambiguous'; readonly stores: readonly RunLogStore[] }
  | { readonly kind: 'store_unknown'; readonly stores: readonly RunLogStore[] };

export interface WatchRunLogPorts {
  findRunLogWorkflow: (
    projectId: string,
    workflow: string,
    named?: RunLogNamed,
  ) => Promise<RunLogWorkflow>;
  readRunLogSince: (
    projectId: string,
    args: RunLogNamed & { workflow: string; since: Date; limit: number },
  ) => Promise<
    | { readonly ok: true; readonly value: readonly RunLogRun[] }
    | { readonly ok: false; readonly reason: string }
  >;
  /** Binding id → the project-document environment deploying through it, where one does. */
  bindingEnvironments: (projectId: string) => Promise<ReadonlyMap<string, string>>;
}

const slot = portSlot<WatchRunLogPorts>('issue watches', 'provideWatchRunLogPorts');
export const provideWatchRunLogPorts = slot.provide;
export const findRunLogWorkflow = slot.port('findRunLogWorkflow');
export const readRunLogSince = slot.port('readRunLogSince');
export const bindingEnvironments = slot.port('bindingEnvironments');
