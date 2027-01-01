// ISS-2413 c8 (FB-1917): a profile actor whose stored secret judge-login cannot sign in with is refused at the declare.

import { decryptSecret } from '../integrations/index.js';
import { stableStringify } from '../lib/canonical-json.js';
import { parseActorSecret, SIGN_IN_SHAPES, withProfileSignIn } from './actor-sign-in.js';
import { type ApiRefusal, pointer } from './documents.js';
import type { TestingProfile } from './policy-schema.js';
import { drizzleConfigStore } from './store.js';

type Actors = TestingProfile['actors'];

export async function unusableActorRefusals(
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
    refusals.push({
      code: 'TESTING_ACTOR_SECRET_UNUSABLE',
      path: pointer(['actors', name]),
      detail: `actor \`${name}\` signs in with ${actor.credential}, and ${parsed.why}. ${SIGN_IN_SHAPES}. Nothing was written.`,
    });
  }
  return refusals;
}
