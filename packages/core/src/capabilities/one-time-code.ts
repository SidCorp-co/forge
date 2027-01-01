// Whose a test account's one-time code is (ISS-2413 c5, FB-1910): on a non-production environment the
// project enrolls its own test account and stores the authenticator's seed as a test secret its master may
// write, judge-login making the code from it; only a production account's code comes from the owner.

import { secretRefOf, TEST_SECRET_SCOPE } from '@forge/contracts/project-config';
import type { CapabilityAudience } from '@forge/contracts/capability-check';
import { namedSecretWriteDoor } from '../project-config/named-secret-door.js';
import type { HeldEnvironment } from './holdings.js';

/** Which tier the want names: `production`, `other` (a non-production one), or neither. */
export type OneTimeTier = 'production' | 'other' | null;

const PRODUCTION_WORDS = /\b(prod|production|live)\b/i;
const OTHER_WORDS = /\b(dev|develop|development|staging|stage|stg|preview|sandbox|demo|qa|uat|local|test (site|server|env|environment|tenant))\b/i;

const wordsOf = (s: string) => s.toLowerCase().split(/[^a-z0-9_-]+/).filter(Boolean);

/** The environment the want names, by its declared name, else the tier its words read as. */
export function oneTimeTierOf(
  want: string,
  environments: readonly HeldEnvironment[],
): { tier: OneTimeTier; environment: HeldEnvironment | null } {
  const words = wordsOf(want);
  const named = environments.filter((e) => words.includes(e.name.toLowerCase()));
  if (named.length === 1) {
    const [e] = named;
    if (e) return { tier: e.tier === 'production' ? 'production' : 'other', environment: e };
  }
  const production = PRODUCTION_WORDS.test(want);
  const other = OTHER_WORDS.test(want);
  if (production === other) return { tier: null, environment: null };
  return { tier: production ? 'production' : 'other', environment: null };
}

const OWNER_SAID =
  "Forge holds no one-time code (TOTP or MFA) for this project, and a test account's password does not stand for one: it is not held, and the owner supplies it. Say so in one line.";

/** The enrollment a non-production one-time code asks, with the door for the agent that asked. */
function enrollSaid(
  projectId: string,
  audience: CapabilityAudience,
  environment: HeldEnvironment | null,
): string {
  const where = environment ? `environment \`${environment.name}\`` : 'a non-production environment';
  const profile = environment?.testing ?? '<the profile its environment names>';
  const ref = secretRefOf(TEST_SECRET_SCOPE, '<account>');
  const value =
    '{"loginRoute":…,"email":…,"password":…,"totpSeed":"<base32 seed>","totpField":"<the body field the code is sent in>"}';
  const door =
    audience === 'master'
      ? `${namedSecretWriteDoor(projectId, ref)}, its value ${value}, then name it as an actor of the profile: PUT /api/projects/${projectId}/testing-profiles/${profile}`
      : 'support.ask_master to enroll it and store it: a room never holds the value';
  return `Forge holds no one-time code for ${where}, and it is not the owner's to supply there: the project enrolls its own test account in that app, turns on its two-step sign-in and keeps the authenticator's base32 seed, and stores the whole sign-in as a new \`${TEST_SECRET_SCOPE}\` secret with \`totpSeed\` and \`totpField\` (or a \`$totp\` leaf in \`loginBody\`); judge-login makes the code from the seed at each sign-in. The project's master may write that new secret: ${door}.`;
}

/** What to say where no held item names a one-time code. */
export function oneTimeUnheldSaid(
  projectId: string,
  want: string,
  environments: readonly HeldEnvironment[],
  audience: CapabilityAudience,
): string {
  const { tier, environment } = oneTimeTierOf(want, environments);
  if (tier === 'production') return OWNER_SAID;
  const enroll = enrollSaid(projectId, audience, environment);
  return tier === 'other'
    ? enroll
    : `${enroll} Only a production account's one-time code comes from the owner: there it is not held, and the owner supplies it.`;
}
