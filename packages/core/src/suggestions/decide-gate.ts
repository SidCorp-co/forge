// Who decides a suggestion (ISS-2095 c29, FB-1694, REQ-122 BC-56): a holder of suggestions.approve,
// and for a suggested change to a requirement revision (revision_diff) also the project's master outside
// strict, by the same right that lets it return, accept or sign off that revision. Under strict, or from
// a run's or job's seat, the refusal names who holds it (`permissions/master-acts.ts:masterActRefusal`).

import type { PermissionRefusal } from '@forge/contracts/permissions';
import {
  actorFor,
  type MasterAsk,
  masterActRefusal,
  type PermissionFacts,
  permissionFactsOf,
  permissionRefusal,
  permissionRefusalFor,
  projectResource,
} from '../permissions/index.js';
import { readGateProfile } from '../project-config/index.js';
import type { SuggestionActor } from './read.js';

export function suggestionDecideRefusal(
  facts: PermissionFacts,
  kind: string,
  ask: MasterAsk,
  act?: string,
): PermissionRefusal | null {
  return kind === 'revision_diff'
    ? masterActRefusal(facts, 'suggestions.approve', ask, act)
    : permissionRefusal(facts, 'suggestions.approve', act);
}

export async function suggestionDecideRefusalFor(
  projectId: string,
  actor: SuggestionActor,
  kind: string,
  act: string,
): Promise<PermissionRefusal | null> {
  if (kind !== 'revision_diff') {
    const who = actorFor(actor.userId, actor.agency);
    return permissionRefusalFor(who, 'suggestions.approve', projectResource(projectId), act);
  }
  const facts = await permissionFactsOf(actor.userId, projectId);
  const profile = await readGateProfile(projectId);
  return suggestionDecideRefusal(facts, kind, { agency: actor.agency, profile }, act);
}
