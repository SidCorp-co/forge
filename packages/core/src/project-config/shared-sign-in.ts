// ISS-2413 c9: no write of a project changes an org set, so the acts that change what its check finds run it

import { secretRefOf } from '@forge/contracts/project-config';
import { db } from '../db/client.js';
import { decryptSecret, isVaultConfigured } from '../integrations/index.js';
import { stableStringify } from '../lib/canonical-json.js';
import { logger } from '../lib/logger.js';
import { declaredSharedSecrets, projectsDeclaringSets } from './org-secrets-store.js';
import type { TestingProfile } from './policy-schema.js';
import type { ProjectDocument } from './schema.js';
import { checksOf } from './secret-write.js';
import { listTestingProfiles } from './service.js';
import { type SignInCheck, signInStandings } from './sign-in-standing.js';
import { insertEvents } from './variables-store.js';

export type SharedCheckCause =
  | 'org-write'
  | 'declaration'
  | 'testing-profile'
  | 'environments'
  | 'sweep';

export interface SharedChecker {
  userId: string | null;
  tokenId: string | null;
  agency: 'human' | 'agent' | null;
}

export async function checkSharedSignIns(
  projectId: string,
  why: SharedCheckCause,
  by: SharedChecker,
  refs?: ReadonlySet<string>,
): Promise<Map<string, SignInCheck[]>> {
  const found = new Map<string, SignInCheck[]>();
  if (!isVaultConfigured()) return found;
  try {
    const named = new Set(
      (await listTestingProfiles(projectId)).flatMap((p) =>
        Object.values(p.document.actors).map((a) => a.credential),
      ),
    );
    for (const set of await declaredSharedSecrets(projectId)) {
      const ref = secretRefOf(set.scope, set.name);
      if (!named.has(ref) || (refs && !refs.has(ref))) continue;
      const at = { projectId, scope: set.scope, name: set.name, ref };
      const signIn = await checksOf(at, decryptSecret(set.valueEnc));
      if (signIn.length === 0) continue;
      await insertEvents(db, [
        {
          projectId,
          variableId: set.declarationId,
          act: 'delivered',
          key: ref,
          environment: null,
          actorId: by.userId,
          actorTokenId: by.tokenId,
          agency: by.agency,
          detail: {
            secret: true,
            shared: { orgSecretId: set.id, version: set.version },
            checked: why,
            signIn,
          },
        },
      ]);
      found.set(ref, signIn);
    }
  } catch (err) {
    logger.warn(
      { err, projectId, why },
      'shared sign-in: the check of an org account set failed; its status keeps the last check',
    );
  }
  return found;
}

const attachments = (doc: ProjectDocument | undefined) =>
  stableStringify(
    Object.entries(doc?.environments ?? {})
      .filter(([, e]) => e.testing !== undefined)
      .map(([name, e]) => [name, e.testing, e.url ?? null, e.deployment ?? null]),
  );

export async function checkOnEnvironments(
  projectId: string,
  before: ProjectDocument | undefined,
  after: ProjectDocument,
  by: SharedChecker,
): Promise<void> {
  if (attachments(before) === attachments(after)) return;
  await checkSharedSignIns(projectId, 'environments', by);
}

export async function checkOnProfile(
  projectId: string,
  written: { ok: boolean; held?: { document: TestingProfile } },
  by: SharedChecker,
): Promise<void> {
  if (!written.ok || !written.held) return;
  const refs = new Set(Object.values(written.held.document.actors).map((a) => a.credential));
  if (refs.size > 0) await checkSharedSignIns(projectId, 'testing-profile', by, refs);
}

const SWEEPER: SharedChecker = { userId: null, tokenId: null, agency: null };

/** ISS-2413 c10: a set named by a profile with no check on record, as one declared before c9 reads, checked at boot with no write. */
export async function sweepUncheckedSharedSignIns(): Promise<{
  projects: number;
  checked: number;
}> {
  let projects = 0;
  let checked = 0;
  for (const projectId of await projectsDeclaringSets()) {
    let unchecked: Set<string>;
    try {
      const standings = await signInStandings(projectId, await listTestingProfiles(projectId));
      unchecked = new Set(
        [...standings.values()].flatMap((p) =>
          Object.values(p.actors).flatMap((a) => (a.checks.length === 0 ? [a.credential] : [])),
        ),
      );
    } catch (err) {
      logger.warn({ err, projectId }, 'shared sign-in sweep: the profiles did not read');
      continue;
    }
    if (unchecked.size === 0) continue;
    const found = await checkSharedSignIns(projectId, 'sweep', SWEEPER, unchecked);
    if (found.size === 0) continue;
    projects += 1;
    checked += found.size;
  }
  return { projects, checked };
}
