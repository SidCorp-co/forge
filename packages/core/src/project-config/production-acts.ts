// ISS-2418 c2: an agent's production act, recorded where a person's approval stood; never a value.

import type { ResourceTier, TierAct } from '@forge/contracts/tiers';
import { currentPatScope, holdUntilSettled } from '../credentials/pat-scope.js';
import { db } from '../db/client.js';
import { productionActs } from '../db/schema-production-acts.js';

export type ProductionActDetail = Record<string, string | number | boolean | null>;

export interface ProductionActInput {
  projectId: string;
  tier: ResourceTier;
  act: TierAct;
  door: string;
  resource: { kind: string; name: string | null };
  userId?: string | null;
  agency?: string | null;
  /** The credential, where the act is not made on the caller's own (an order a person approved later). */
  tokenId?: string | null;
  detail?: ProductionActDetail;
}

const VALUE_KEY = /value|secret|password|token|body|plaintext|cipher/i;

const recorded = new WeakMap<object, Set<string>>();

function firstInRequest(scope: object | null, input: ProductionActInput): boolean {
  if (!scope) return true;
  const ref = input.detail?.ref;
  const what =
    typeof ref === 'string'
      ? ref
      : `${input.resource.kind}:${input.resource.name ?? ''}:${String(input.detail?.key ?? '')}`;
  const id = `${input.projectId}|${input.act}|${what}`;
  const seen = recorded.get(scope) ?? new Set<string>();
  recorded.set(scope, seen);
  if (seen.has(id)) return false;
  seen.add(id);
  return true;
}

export function valueKeysOf(detail: ProductionActDetail | undefined): string[] {
  return Object.keys(detail ?? {}).filter((k) => VALUE_KEY.test(k));
}

export async function recordProductionAct(input: ProductionActInput): Promise<boolean> {
  if (input.tier !== 'production') return false;
  const scope = currentPatScope();
  const userId = input.userId !== undefined ? input.userId : (scope?.userId ?? null);
  const agency = input.agency ?? scope?.agency ?? null;
  if (agency !== 'agent') return false;
  const bad = valueKeysOf(input.detail);
  if (bad.length > 0) {
    throw new Error(
      `a production act's record takes no value, and detail key(s) ${bad.join(', ')} could carry one (door ${input.door})`,
    );
  }
  if (!firstInRequest(scope, input)) return false;
  const own = scope && (userId === null || scope.userId === undefined || scope.userId === userId);
  const row = {
    projectId: input.projectId,
    actorId: userId,
    agency,
    tokenId: input.tokenId !== undefined ? input.tokenId : own ? scope.tokenId : null,
    seat: own && scope.seat ? scope.seat.kind : null,
    runId: own && scope.run ? scope.run.runId : null,
    act: input.act,
    door: input.door,
    resourceKind: input.resource.kind,
    resourceName: input.resource.name,
    tier: input.tier,
    detail: input.detail ?? {},
  };
  const write = async () => {
    await db.insert(productionActs).values(row);
  };
  if (!holdUntilSettled(write)) await write();
  return true;
}
