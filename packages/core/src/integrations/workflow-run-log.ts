/**
 * The workflow run logs a project's connected platforms keep (ISS-2283), for an issue watch: which
 * connected store holds a named workflow, and that workflow's runs since a time. Any provider
 * declaring `workflowRunLog` is read alike; a project with none is told so, never left to watch silence.
 */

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

interface RunLogPlace {
  readonly shop: string;
  readonly reader: WorkflowRunLogReader;
  readonly args: StorefrontTargetArgs;
}

/** Where a workflow named for a watch was found, or why it was not. */
export type RunLogWorkflow =
  | { readonly kind: 'found'; readonly shop: string; readonly platform: string }
  | { readonly kind: 'not_connected' }
  | { readonly kind: 'unreadable'; readonly reasons: readonly string[] }
  | { readonly kind: 'absent'; readonly held: Readonly<Record<string, readonly string[]>> }
  | { readonly kind: 'ambiguous'; readonly shops: readonly string[] }
  | { readonly kind: 'shop_unknown'; readonly shops: readonly string[] };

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

/** The connected store holding `workflow` (narrowed to `shop` where given), or why none does. */
export async function findRunLogWorkflow(
  projectId: string,
  workflow: string,
  shop?: string,
): Promise<RunLogWorkflow> {
  const every = await placesOf(projectId);
  if (every.length === 0) return { kind: 'not_connected' };
  const places = shop ? every.filter((p) => p.shop === shop) : every;
  if (places.length === 0) return { kind: 'shop_unknown', shops: every.map((p) => p.shop) };
  const held: Record<string, string[]> = {};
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
    held[place.shop] = codes.value;
    if (codes.value.includes(workflow)) found.push(place);
  }
  if (found.length > 1) return { kind: 'ambiguous', shops: found.map((p) => p.shop) };
  const [one] = found;
  if (one) return { kind: 'found', shop: one.shop, platform: one.reader.label };
  if (reasons.length > 0) return { kind: 'unreadable', reasons };
  return { kind: 'absent', held };
}

/** The runs of `workflow` in the store `shop` started at or after `since`, newest first, or why not. */
export async function readRunLogSince(
  projectId: string,
  args: { shop: string; workflow: string; since: Date; limit: number },
): Promise<WorkflowRunLogRead<WorkflowRun[]>> {
  const place = (await placesOf(projectId)).find((p) => p.shop === args.shop);
  if (!place) {
    return {
      ok: false,
      reason: `the project holds no connected store \`${args.shop}\` any more, so its run log cannot be read`,
    };
  }
  try {
    return await place.reader.runsSince({ ...place.args, ...args });
  } catch (err) {
    return {
      ok: false,
      reason: `the ${place.reader.label} read failed: ${(err as Error).message}`,
    };
  }
}
