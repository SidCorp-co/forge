/**
 * A project secret written, and the sign-in check a testing profile's actor secret gets on the way
 * in (ISS-937). forge's `secret://dev/qa` drifted from the QA member's password and sat five weeks
 * until a judge's `POST /api/auth/local` answered 401; the write is where that is cheap to see.
 *
 * Refuse or flag, decided by what the environment said:
 * - The environment answered and gave no session (a 4xx, a redirect, a success with no token or
 *   cookie): the write is REFUSED by name, `SECRET_DOES_NOT_SIGN_IN`, naming the profile, actor,
 *   environment, route, status and code. Nothing is written, so a stored value that signs in is
 *   never replaced by one that does not, and the writer learns it at the write.
 * - The environment could not answer (unreachable, timed out, 5xx, 408, 429): the value is
 *   STORED and the actor FLAGGED unusable on its profile with when and why, since refusing would
 *   lose a write made while an environment is down. A later write that signs in clears it.
 * - A value no actor can sign in with, a bare one beside no `signIn` included, is REFUSED,
 *   `SECRET_SHAPE_NOT_SIGN_IN`; a path no origin answers or a service's credential is stored, named.
 *
 * What is kept is the check alone, in the write's own row of the project's credential audit
 * (`project_variable_events`, act `created`/`updated`, keyed by the ref, `detail.signIn`): never
 * the value, its account, its length or any part of it.
 */

import { secretRefOf } from '@forge/contracts/project-config';
import { shortAccountFieldOf } from '@forge/contracts/test-account-fields';
import { SCRUB_MIN_SECRET_LENGTH } from '@forge/observability';
import { db, type Tx } from '../db/client.js';
import { type SignInAnswer, trySignIn } from '../integrations/deploy/index.js';
import { encryptSecret, fingerprintSecret, isVaultConfigured } from '../integrations/index.js';
import {
  BARE_NEEDS_SIGN_IN,
  isBareSecret,
  parseActorSecret,
  type SecretAt,
  SIGN_IN_SHAPES,
  STORAGE_KEYS,
  sessionKeysRefusal,
  signInUrl,
  withProfileSignIn,
} from './actor-sign-in.js';
import { type ApiRefusal, pointer } from './documents.js';
import { declaredSharedByName, lockSecretRef } from './org-secrets-store.js';
import { environmentsOf } from './promotion-path.js';
import { readProjectSecrets } from './secret-read.js';
import { listTestingProfiles, readProjectConfig, SECRET_VALUE_MAX } from './service.js';
import { SERVICE_NOT_PROBED, type SignInCheck, whose } from './sign-in-standing.js';
import { drizzleConfigStore, type SecretName } from './store.js';
import { judgedDeployment } from './testing-secret-values.js';
import { holdNamedSecret, insertEvents } from './variables-store.js';

/** The sign-in each profile naming `ref` makes with `value`; none where no profile names it. */
export async function checksOf(
  at: SecretAt & { ref: string },
  value: string,
): Promise<SignInCheck[]> {
  const { projectId, ref } = at;
  const profiles = (await listTestingProfiles(projectId)).filter(
    (p) =>
      Object.values(p.document.actors).some((a) => a.credential === ref) ||
      Object.values(p.document.services).some((s) => s.credential === ref),
  );
  if (profiles.length === 0) return [];
  const project = await readProjectConfig(projectId);
  const tried = new Map<string, Promise<SignInAnswer>>();
  const checks: SignInCheck[] = [];
  for (const { profileId: profile, document } of profiles) {
    const environments = project
      ? environmentsOf(project.document)
          .filter((e) => e.declaration.testing === profile)
          .map((e) => e.name)
      : [];
    for (const [actor, declared] of Object.entries(document.actors)) {
      if (declared.credential !== ref) continue;
      const parsed = parseActorSecret(withProfileSignIn(value, declared.signIn), at);
      if ('why' in parsed) {
        checks.push({ profile, actor, environment: null, answer: 'unprobeable', says: parsed.why });
        continue;
      }
      for (const environment of environments.length > 0 ? environments : [null]) {
        const target = signInUrl(
          parsed.secret.route,
          judgedDeployment(project?.document, environment),
        );
        if ('why' in target) {
          checks.push({ profile, actor, environment, answer: 'unprobeable', says: target.why });
          continue;
        }
        // one sign-in per origin and route, however many profiles or environments name it
        const href = target.url.href;
        const pending = tried.get(href) ?? trySignIn(parsed.secret, target.url);
        tried.set(href, pending);
        const answered = await pending;
        checks.push({
          profile,
          actor,
          environment,
          answer: answered.answer,
          at: answered.at,
          status: answered.status,
          code: answered.answer === 'refused' ? answered.code : null,
          says: sayAnswer(answered),
        });
      }
    }
    for (const [service, declared] of Object.entries(document.services)) {
      if (declared.credential !== ref) continue;
      checks.push({
        profile,
        service,
        environment: null,
        answer: 'unprobeable',
        says: SERVICE_NOT_PROBED,
      });
    }
  }
  return checks;
}

async function shapeRefusals(at: SecretAt & { ref: string }, value: string): Promise<ApiRefusal[]> {
  const refusals: ApiRefusal[] = [];
  const bare = isBareSecret(value);
  for (const { profileId, document } of await listTestingProfiles(at.projectId)) {
    for (const [actor, declared] of Object.entries(document.actors)) {
      if (declared.credential !== at.ref) continue;
      const parsed = parseActorSecret(withProfileSignIn(value, declared.signIn), at);
      if (!('why' in parsed)) continue;
      const why = bare ? `it is a bare value: ${BARE_NEEDS_SIGN_IN}` : parsed.why;
      refusals.push({
        code: 'SECRET_SHAPE_NOT_SIGN_IN',
        path: pointer(['testing-profiles', profileId, 'actors', actor]),
        detail: `testing profile \`${profileId}\` actor \`${actor}\` signs in with ${at.ref}, and ${why}. ${SIGN_IN_SHAPES}. Nothing was written.`,
      });
    }
  }
  return refusals;
}

function sayAnswer(a: SignInAnswer): string {
  if (a.answer === 'signs-in') return `the sign-in at ${a.at} answered ${a.status} with a session`;
  return `the sign-in at ${a.at} ${a.says}`;
}

export type SecretWriteOutcome =
  | { ok: true; secret: SecretName & { ref: string }; signIn: SignInCheck[] }
  | { ok: false; code: 'VAULT_NOT_CONFIGURED' }
  | { ok: false; refusals: ApiRefusal[] };

/**
 * A named secret's write (`POST /api/projects/:id/variables` or `PUT …/variables/:variable`): the value is tried at every environment whose
 * testing profile names it as an actor's credential, refused where one answers no session, and
 * otherwise stored with its check in the write's audit row (see the module's doc).
 */
export async function writeSecret(input: {
  projectId: string;
  scope: string;
  name: string;
  value: string;
  /** Who wrote it: id and agency null where a one-time write URL did, which names no account (ISS-1348, ISS-2430 c3). */
  actor: { id: string | null; tokenId: string | null; agency: 'human' | 'agent' | null };
  /** What the audit row keeps of how the write came (`via`, the ask), never the value. */
  detail?: Record<string, unknown>;
}): Promise<SecretWriteOutcome> {
  if (!isVaultConfigured()) return { ok: false, code: 'VAULT_NOT_CONFIGURED' };
  const { projectId } = input;
  const ref = secretRefOf(input.scope, input.name);
  if (input.value.trim() === '') {
    const detail = `${ref} was given a value of blanks alone, which is no secret; send the value itself. Nothing was written.`;
    return { ok: false, refusals: [{ code: 'SECRET_VALUE_BLANK', path: '/value', detail }] };
  }
  const short = shortAccountFieldOf(input.value, SCRUB_MIN_SECRET_LENGTH);
  if (short !== null) {
    const detail = `${ref} holds a \`${short}\` shorter than ${SCRUB_MIN_SECRET_LENGTH} characters, and a job's output is scrubbed of each field of an account only from ${SCRUB_MIN_SECRET_LENGTH}; store a longer one. Nothing was written.`;
    return {
      ok: false,
      refusals: [{ code: 'SECRET_FIELD_TOO_SHORT_TO_SCRUB', path: '/value', detail }],
    };
  }
  const at = { projectId, scope: input.scope, name: input.name, ref };
  const shapes = await shapeRefusals(at, input.value);
  if (shapes.length > 0) return { ok: false, refusals: shapes };
  const signIn = await checksOf(at, input.value);
  const refused = signIn.filter((c) => c.answer === 'refused');
  if (refused.length > 0) {
    return {
      ok: false,
      refusals: refused.map((c) => ({
        code: 'SECRET_DOES_NOT_SIGN_IN',
        path: pointer(['testing-profiles', c.profile, 'actors', c.actor ?? '']),
        detail: `${whose(c)} does not sign in with this value: ${c.says}. Nothing was written, and the value ${ref} held before is kept; write the value that signs in there.`,
      })),
    };
  }
  const row = await db.transaction(async (tx) => {
    await lockSecretRef(tx, projectId, ref);
    if (await declaredSharedByName(projectId, input.scope, input.name, tx)) return null;
    const stored = await drizzleConfigStore.putSecret(tx, {
      projectId,
      scope: input.scope,
      name: input.name,
      valueEnc: encryptSecret(input.value),
    });
    const fingerprint = fingerprintSecret(projectId, input.value);
    await holdNamedSecret(tx, {
      projectId,
      scope: input.scope,
      name: input.name,
      fingerprint,
      userId: input.actor.id,
    });
    await insertEvents(tx, [
      {
        projectId,
        variableId: null,
        act: stored.created ? 'created' : 'updated',
        key: ref,
        environment: null,
        actorId: input.actor.id,
        actorTokenId: input.actor.tokenId,
        agency: input.actor.agency,
        // the keyed digest the asking thread is told (ISS-1348), never the value
        newFingerprint: fingerprint,
        detail: { ...input.detail, secret: true, signIn },
      },
    ]);
    return stored;
  });
  if (!row) {
    return {
      ok: false,
      refusals: [
        {
          code: 'SECRET_NAME_SHARED',
          path: '/name',
          detail: `this project declares the organization's shared secret ${ref}, which a value of its own would shadow; an org admin replaces the shared value, or remove the declaration first with DELETE /api/projects/${projectId}/org-secrets/${input.scope}/${input.name}. Nothing was written.`,
        },
      ],
    };
  }
  return {
    ok: true,
    secret: { scope: row.scope, name: row.name, updatedAt: row.updatedAt, ref },
    signIn,
  };
}

export type SecretMergeOutcome = SecretWriteOutcome | { ok: false; code: 'SECRET_NOT_FOUND' };

/**
 * `PATCH /api/projects/:id/variables/:variable` on a named secret: the stored value, a JSON object, gains the keys
 * in `set` and is written back through `writeSecret`, so it is checked as a PUT's value is and
 * answered the same. Every other key keeps its value; nothing of the value leaves in an answer.
 */
export async function mergeSecret(input: {
  projectId: string;
  scope: string;
  name: string;
  set: Record<string, unknown>;
  actor: { id: string; tokenId: string | null; agency: 'human' | 'agent' };
  detail?: Record<string, unknown>;
}): Promise<SecretMergeOutcome> {
  if (!isVaultConfigured()) return { ok: false, code: 'VAULT_NOT_CONFIGURED' };
  const ref = secretRefOf(input.scope, input.name);
  const read = await readProjectSecrets(input.projectId, [ref]);
  if (!read.ok && read.code === 'SECRET_VALUE_MISSING')
    return { ok: false, code: 'SECRET_NOT_FOUND' };
  if (!read.ok) {
    return {
      ok: false,
      refusals: [
        {
          code: 'SECRET_MERGE_UNREADABLE',
          path: '',
          detail: `${ref} does not decrypt with this core's INTEGRATION_MASTER_KEY, so there is nothing to merge into; nothing was written. Write the whole value with PUT /api/projects/${input.projectId}/variables/<its id> { baseVersion, value }`,
        },
      ],
    };
  }
  let held: unknown;
  try {
    held = JSON.parse(read.values.get(ref) as string);
  } catch {
    held = null;
  }
  if (held === null || typeof held !== 'object' || Array.isArray(held)) {
    return {
      ok: false,
      refusals: [
        {
          code: 'SECRET_NOT_JSON_OBJECT',
          path: '',
          detail: `${ref} holds no JSON object, so there are no keys to merge into; nothing was written. Write the whole value with PUT /api/projects/${input.projectId}/variables/<its id> { baseVersion, value }`,
        },
      ],
    };
  }
  const merged = { ...(held as Record<string, unknown>), ...input.set };
  // `storageKey`, `storage` and `storageOrigin` are judged together on the merged value: one may
  // already be stored
  const session = STORAGE_KEYS.some((k) => k in input.set) ? sessionKeysRefusal(merged) : null;
  if (session !== null) {
    return {
      ok: false,
      refusals: [
        { code: 'SECRET_STORAGE_INVALID', path: '/set', detail: `${session}; nothing was written` },
      ],
    };
  }
  const value = JSON.stringify(merged);
  if (value.length > SECRET_VALUE_MAX) {
    return {
      ok: false,
      refusals: [
        {
          code: 'SECRET_MERGE_TOO_LONG',
          path: '/set',
          detail: `${ref} with these keys merged is over the ${SECRET_VALUE_MAX} characters a secret holds; nothing was written`,
        },
      ],
    };
  }
  const { set: _set, ...at } = input;
  return writeSecret({ ...at, value });
}

/**
 * A secret core itself rewrites, inside the caller's transaction, its audit row naming no person
 * (ISS-1047: the owner's OAuth credential, rotated by a refresh or ended by a refused one). No
 * sign-in check runs: only a scope no testing profile names is written here, and `why` says what
 * core did, never a value.
 */
export async function rewriteSecretAsCore(
  tx: Tx,
  input: { projectId: string; scope: string; name: string; value: string; why: string },
): Promise<{ updatedAt: Date }> {
  const stored = await drizzleConfigStore.putSecret(tx, {
    projectId: input.projectId,
    scope: input.scope,
    name: input.name,
    valueEnc: encryptSecret(input.value),
  });
  await holdNamedSecret(tx, {
    projectId: input.projectId,
    scope: input.scope,
    name: input.name,
    fingerprint: fingerprintSecret(input.projectId, input.value),
    userId: null,
  });
  await insertEvents(tx, [
    {
      projectId: input.projectId,
      variableId: null,
      act: stored.created ? 'created' : 'updated',
      key: secretRefOf(input.scope, input.name),
      environment: null,
      actorId: null,
      actorTokenId: null,
      agency: null,
      detail: { secret: true, by: 'core', why: input.why },
    },
  ]);
  return { updatedAt: stored.updatedAt };
}

export { type SignInCheck, signInStandings } from './sign-in-standing.js';
