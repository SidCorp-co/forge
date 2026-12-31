// ISS-2283: any provider declaring `workflowRunLog` is read alike, for an issue watch on its run log.

import { listIntegrations } from './registry.js';
import {
  type BindingWithConnection,
  decryptConnectionSecrets,
  effectiveConfig,
  listActiveBindingsForProjectProvider,
} from './store.js';
import type {
  StorefrontTargetArgs,
  WorkflowRun,
  WorkflowRunLogRead,
  WorkflowRunLogReader,
} from './types.js';

/** A connected store a watch can name: the binding connecting it, and the store that binding names. */
export interface RunLogStore {
  readonly binding: string;
  readonly shop: string;
}

interface RunLogPlace extends RunLogStore {
  readonly reader: WorkflowRunLogReader;
  readonly args: StorefrontTargetArgs;
}

/** What a watch names its store by: the store, or the binding where two bindings name one store. */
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

const storeOf = (p: RunLogPlace): RunLogStore => ({ binding: p.binding, shop: p.shop });

const matches = (p: RunLogPlace, named: RunLogNamed): boolean =>
  (named.binding === undefined || p.binding === named.binding) &&
  (named.shop === undefined || p.shop === named.shop);

const shopOf = (pair: BindingWithConnection, config: Record<string, unknown>): string => {
  for (const key of ['shop', 'storeSlug'] as const) {
    const value = config[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  const label = (pair.binding as Record<string, unknown>).label;
  return typeof label === 'string' && label.length > 0 ? label : pair.binding.id;
};

async function placesOf(projectId: string): Promise<RunLogPlace[]> {
  const places: RunLogPlace[] = [];
  for (const decl of listIntegrations()) {
    const reader = decl.workflowRunLog;
    if (!reader) continue;
    for (const pair of await listActiveBindingsForProjectProvider(projectId, decl.provider)) {
      const config = effectiveConfig<Record<string, unknown>>(pair);
      places.push({
        binding: pair.binding.id,
        shop: shopOf(pair, config),
        reader,
        args: {
          connectionId: pair.connection.id,
          config,
          readSecrets: () => decryptConnectionSecrets(pair.connection),
        },
      });
    }
  }
  return places;
}

export async function findRunLogWorkflow(
  projectId: string,
  workflow: string,
  named: RunLogNamed = {},
): Promise<RunLogWorkflow> {
  const every = await placesOf(projectId);
  if (every.length === 0) return { kind: 'not_connected' };
  const places = every.filter((p) => matches(p, named));
  if (places.length === 0) return { kind: 'store_unknown', stores: every.map(storeOf) };
  const held: Array<{ store: RunLogStore; codes: string[] }> = [];
  const reasons: string[] = [];
  const found: RunLogPlace[] = [];
  for (const place of places) {
    const codes = await place.reader
      .workflowCodes(place.args)
      .catch((err: Error): WorkflowRunLogRead<string[]> => ({ ok: false, reason: err.message }));
    if (!codes.ok) {
      reasons.push(`${place.reader.label} store ${place.shop}: ${codes.reason}`);
      continue;
    }
    held.push({ store: storeOf(place), codes: codes.value });
    if (codes.value.includes(workflow)) found.push(place);
  }
  if (found.length > 1) return { kind: 'ambiguous', stores: found.map(storeOf) };
  const [one] = found;
  if (one) return { kind: 'found', store: storeOf(one), platform: one.reader.label };
  if (reasons.length > 0) return { kind: 'unreadable', reasons };
  return { kind: 'absent', held };
}

/** The one place a stored watch names: its binding, or, for a watch stored before it named one, its store. */
function placeNamed(
  every: readonly RunLogPlace[],
  named: RunLogNamed,
): { ok: true; place: RunLogPlace } | { ok: false; reason: string } {
  const places = every.filter((p) => matches(p, named));
  const [place] = places;
  if (places.length === 1 && place) return { ok: true, place };
  if (places.length === 0) {
    const what = named.binding
      ? `binding \`${named.binding}\` naming store \`${named.shop}\``
      : `store \`${named.shop}\``;
    return {
      ok: false,
      reason: `the project holds no connected ${what} any more, so its run log cannot be read`,
    };
  }
  return {
    ok: false,
    reason: `store \`${named.shop}\` is connected by ${places.length} bindings (${places.map((p) => p.binding).join(', ')}) and the watch names none; withdraw it and store one naming its \`scope.binding\``,
  };
}

export async function readRunLogSince(
  projectId: string,
  args: RunLogNamed & { workflow: string; since: Date; limit: number },
): Promise<WorkflowRunLogRead<WorkflowRun[]>> {
  const named = placeNamed(await placesOf(projectId), args);
  if (!named.ok) return named;
  const { place } = named;
  try {
    const { workflow, since, limit } = args;
    return await place.reader.runsSince({ ...place.args, workflow, since, limit });
  } catch (err) {
    return {
      ok: false,
      reason: `the ${place.reader.label} read failed: ${(err as Error).message}`,
    };
  }
}
