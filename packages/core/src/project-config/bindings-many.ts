import { randomUUID } from 'node:crypto';
import type { TxOnly } from '../db/client.js';
import type { AlongsideBinding, IntegrationConnectionRow } from '../integrations/index.js';
import { drizzleBindingStore } from './binding-store.js';
import { encodeTarget } from './binding-target-codec.js';
import {
  type BindingPlan,
  casRefusal,
  casWriteOf,
  effectsOf,
  type PlannedBinding,
  planBinding,
  writtenDocumentOf,
} from './bindings.js';
import { type ApiRefusal, parseVersionedDocument } from './documents.js';
import { type BindingDocument, bindingDocumentSchema } from './schema.js';

const store = drizzleBindingStore;

/** One binding of a {@link writeBindings} call: a project, and the binding-v1 document for it. */
export interface BindingsItem {
  projectId: string;
  bindingId: string;
  baseRevision: number | null;
  raw: unknown;
}

type BindingsOutcome =
  | {
      ok: true;
      held: Array<{
        projectId: string;
        revision: number;
        document: BindingDocument;
        created: boolean;
        effects: Record<string, unknown>;
      }>;
    }
  | { ok: false; refusals: Array<ApiRefusal & { index: number }> };

/**
 * Several binding documents written as one: every check runs for every item, and a single refusal
 * writes none of them, `pending` included. `pending` is the connection the same call creates; it
 * is stored in the same transaction as the bindings, so a refused bind never leaves a connection
 * behind (FB-128). Each refusal carries the index of the item it is about.
 */
export async function writeBindings(input: {
  userId: string;
  items: readonly BindingsItem[];
  pending?: IntegrationConnectionRow | null;
  storePending?: (tx: TxOnly) => Promise<void>;
  /** The organisation connection Forge binds for a project master's create act (ISS-2362). */
  orgConnectionByForge?: string;
}): Promise<BindingsOutcome> {
  const pending = input.pending ?? null;
  const alongside = alongsideOf(input.items, pending);
  const planned = await Promise.all(
    input.items.map((item) =>
      planBinding({
        ...item,
        userId: input.userId,
        pending,
        alongside,
        ...(input.orgConnectionByForge ? { orgConnectionByForge: input.orgConnectionByForge } : {}),
      }),
    ),
  );
  const refusals = planned.flatMap((p, index) =>
    p.ok ? [] : p.refusals.map((r) => ({ ...r, index })),
  );
  if (refusals.length > 0) return { ok: false, refusals };
  const plans = planned.map((p) => (p as Extract<BindingPlan, { ok: true }>).plan);

  const committed = await store.casBindings(
    plans.map((plan) => casWriteOf(plan, pending)),
    input.storePending,
  );
  if (!committed.ok) {
    const plan = plans[committed.index] as PlannedBinding;
    return {
      ok: false,
      refusals: [
        {
          ...casRefusal(committed.result, {
            baseRevision: plan.baseRevision,
            bindingId: plan.bindingId,
            doc: plan.doc,
            encoded: plan.encoded,
          }),
          index: committed.index,
        },
      ],
    };
  }
  const held = [];
  for (const [i, plan] of plans.entries()) {
    const result = committed.results[i] as (typeof committed.results)[number];
    held.push({
      projectId: plan.projectId,
      revision: result.stored.revision,
      document: writtenDocumentOf(plan),
      created: result.created,
      effects: await effectsOf(plan, result),
    });
  }
  return { ok: true, held };
}

/**
 * Every item as a check across bindings reads it, before any is stored: two items of one call can
 * clash with each other as much as with a stored binding. An item that does not parse is left out;
 * its own plan refuses it by name.
 */
function alongsideOf(
  items: readonly BindingsItem[],
  pending: IntegrationConnectionRow | null,
): AlongsideBinding[] {
  return items.flatMap((item) => {
    const parsed = parseVersionedDocument(bindingDocumentSchema, item.raw, 'binding');
    if (!parsed.ok) return [];
    const doc = parsed.value;
    const encoded = encodeTarget(doc.target);
    return [
      {
        projectId: item.projectId,
        bindingId: item.bindingId,
        provider: encoded.provider,
        label: encoded.label,
        config: encoded.config,
        active: doc.active ?? true,
        displayName: pending?.id === doc.connection ? (pending.displayName ?? null) : null,
      },
    ];
  });
}

/**
 * The binding a new document for (project, provider, label) writes: the switched-off service
 * binding already holding that slot, at its revision, or a new id. A switched-off row keeps its
 * slot (`integration_bindings_service_uq` has no `active` predicate), so binding again writes it,
 * and `rewrites` names the row it wrote over so the caller can say so: a normalization nobody
 * reports is a guess.
 */
export async function slotFor(
  projectId: string,
  provider: string,
  label: string,
  role: string,
): Promise<{ bindingId: string; baseRevision: number | null; rewrites: SwitchedOffSlot | null }> {
  if (role === 'service') {
    const held = (await store.listProjectBindings(projectId)).find(
      (b) => b.role === 'service' && b.provider === provider && b.label === label && !b.active,
    );
    if (held) {
      return {
        bindingId: held.id,
        baseRevision: held.revision,
        rewrites: { revision: held.revision, connection: held.connectionId },
      };
    }
  }
  return { bindingId: randomUUID(), baseRevision: null, rewrites: null };
}

/** The switched-off binding a bind wrote over: the revision it was read at, and the connection it named. */
export type SwitchedOffSlot = { revision: number; connection: string };
