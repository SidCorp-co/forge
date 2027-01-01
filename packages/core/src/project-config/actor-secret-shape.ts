// What a testing profile's declare refuses of the credentials it names: a variable it does not hold, the
// variables' own scope, and (ISS-2413 c8, FB-1917) an actor whose stored secret judge-login cannot sign in
// with; a bare value is usable only beside the actor's `signIn`, and the store keeps one with a warning.

import { parseSecretRef } from '@forge/contracts/project-config';
import { parseVariableRef } from '@forge/contracts/variables';
import { VARIABLE_SECRET_SCOPE } from '../db/schema-project-variables.js';
import { decryptSecret } from '../integrations/index.js';
import { stableStringify } from '../lib/canonical-json.js';
import {
  BARE_NEEDS_SIGN_IN,
  isBareSecret,
  parseActorSecret,
  SIGN_IN_SHAPES,
  withProfileSignIn,
} from './actor-sign-in.js';
import { type ApiRefusal, pointer } from './documents.js';
import type { TestingProfile } from './policy-schema.js';
import { drizzleConfigStore } from './store.js';
import { keysHeld } from './variables-store.js';

type Actors = TestingProfile['actors'];

async function unusableActorRefusals(
  projectId: string,
  profileId: string,
  profile: TestingProfile,
): Promise<ApiRefusal[]> {
  const held = await drizzleConfigStore.readTestingProfile(projectId, profileId);
  const before = ((held?.document as { actors?: Actors } | undefined)?.actors ?? {}) as Actors;
  const changed = Object.entries(profile.actors).filter(
    ([name, actor]) =>
      !Object.hasOwn(before, name) || stableStringify(before[name]) !== stableStringify(actor),
  );
  if (changed.length === 0) return [];
  const stored = await drizzleConfigStore.secretValues(
    projectId,
    changed.map(([, a]) => a.credential),
  );
  const refusals: ApiRefusal[] = [];
  for (const [name, actor] of changed) {
    const enc = stored.get(actor.credential);
    if (!enc) continue;
    let value: string;
    try {
      value = decryptSecret(enc);
    } catch {
      continue;
    }
    const parsed = parseActorSecret(withProfileSignIn(value, actor.signIn));
    if (!('why' in parsed)) continue;
    const why = isBareSecret(value) ? `it holds a bare value: ${BARE_NEEDS_SIGN_IN}` : parsed.why;
    refusals.push({
      code: 'TESTING_ACTOR_SECRET_UNUSABLE',
      path: pointer(['actors', name]),
      detail: `actor \`${name}\` signs in with ${actor.credential}, and ${why}. ${SIGN_IN_SHAPES}. Nothing was written.`,
    });
  }
  return refusals;
}

export async function credentialRefusals(
  projectId: string,
  profileId: string,
  profile: TestingProfile,
  refs: readonly { path: string; ref: string }[],
): Promise<ApiRefusal[]> {
  const refusals: ApiRefusal[] = [];
  const variables = await keysHeld(
    projectId,
    refs.flatMap((r) => parseVariableRef(r.ref) ?? []),
  );
  for (const { path, ref } of refs) {
    const key = parseVariableRef(ref);
    if (key !== null) {
      if (!variables.has(key)) {
        refusals.push({
          code: 'VARIABLE_REF_UNKNOWN',
          path,
          detail: `${ref} names no variable of this project; add ${key} with POST /api/projects/${projectId}/variables first.`,
        });
      }
      continue;
    }
    if (parseSecretRef(ref)?.scope === VARIABLE_SECRET_SCOPE) {
      refusals.push({
        code: 'SECRET_SCOPE_RESERVED',
        path,
        detail: `${ref} is under \`${VARIABLE_SECRET_SCOPE}\`, the store of the project's variables, reached only by a variable's own key: name it var://<KEY>.`,
      });
    }
  }
  refusals.push(...(await unusableActorRefusals(projectId, profileId, profile)));
  return refusals;
}
