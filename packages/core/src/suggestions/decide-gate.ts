// Who decides a suggestion (ISS-2095 c29, c65): a revision_diff also the master outside strict; a breakdown is rejected under the switch that accepts it.

import type { PermissionRefusal } from '@forge/contracts/permissions';
import { currentPatScope } from '../credentials/pat-scope.js';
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
import { personGateOf, readGateProfile } from '../project-config/index.js';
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
    const where = projectResource(projectId);
    const refusal = await permissionRefusalFor(who, 'suggestions.approve', where, act);
    // the steward rejects only where its act names the approval (REQ-48 r2 decision 2)
    const steward = currentPatScope()?.seat?.kind === 'steward';
    if (refusal === null || kind !== 'breakdown' || steward) return refusal;
    const gate = await personGateOf(projectId, 'breakdown', 'rejecting a breakdown');
    return permissionRefusalFor(who, gate.permission, where, gate.act);
  }
  const facts = await permissionFactsOf(actor.userId, projectId);
  const profile = await readGateProfile(projectId);
  return suggestionDecideRefusal(facts, kind, { agency: actor.agency, profile }, act);
}
