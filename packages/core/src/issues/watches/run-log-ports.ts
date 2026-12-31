// What a `workflow_runs` watch reads beyond the issue kernel, provided by `watch-ports.ts`.

import { portSlot } from '../../lib/port-slot.js';

export interface RunLogRun {
  readonly id: string;
  readonly startedAt: string;
  readonly status: string;
  readonly steps: ReadonlyArray<{ seq: number; node: string; status: string; text: string }>;
}

export interface RunLogStore {
  readonly binding: string;
  readonly shop: string;
}

export interface RunLogNamed {
  readonly shop?: string | undefined;
  readonly binding?: string | undefined;
}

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
  bindingEnvironments: (projectId: string) => Promise<ReadonlyMap<string, string>>;
}

const slot = portSlot<WatchRunLogPorts>('issue watches', 'provideWatchRunLogPorts');

export const provideWatchRunLogPorts = slot.provide;

export const findRunLogWorkflow = slot.port('findRunLogWorkflow');

export const readRunLogSince = slot.port('readRunLogSince');

export const bindingEnvironments = slot.port('bindingEnvironments');
