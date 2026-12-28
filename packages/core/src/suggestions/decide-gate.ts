// Who decides a suggestion (ISS-2095 c29): a revision_diff also the master outside strict (`masterActRefusal`).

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
