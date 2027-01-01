// `PATCH /api/projects/:id/variables/:variable`: sign-in keys merged into a named secret's JSON value,
// under the variables write rule and the secret merge rule both (ISS-2411 c1, c2).

import { secretRefOf } from '@forge/contracts/project-config';
import { SUPPORT_OWNER_CREDENTIAL_SCOPE } from '@forge/contracts/support';
import type { MergeVariableRequest } from '@forge/contracts/variables';
import { db } from '../db/client.js';
import { RefusalError } from '../lib/refusal.js';
import { mergeSetRefusals } from './secret-merge-set.js';
import { adminsSaid, requireSecretMerger } from './secret-merger.js';
import { mergeSecret } from './secret-write.js';
import { secretSignInTier, signInTierRefusal } from './sign-in-tier.js';
import { issueOf, noteOnIssue } from './variables-issue.js';
import {
  callerOf,
  heldOrRefuse,
  refuse,
  requireVault,
  requireWriter,
} from './variables-service.js';
import { namedSecretRefOf } from './variables-store.js';
import { view } from './variables-view.js';

export async function mergeVariable(
  projectId: string,
  userId: string,
  id: string,
  req: MergeVariableRequest,
) {
  const caller = await callerOf(projectId, userId);
  const row = await heldOrRefuse(db, projectId, id);
  const named = namedSecretRefOf(row) !== null;
  const ref = secretRefOf(row.secretScope, row.secretName);
  if (!named || row.secretScope === SUPPORT_OWNER_CREDENTIAL_SCOPE) {
    throw refuse(
      'VARIABLE_NAMED_SECRET',
      !named
        ? `${row.key} is a keyed variable, and PATCH merges keys into a named secret's JSON value alone: change it with PUT /api/projects/${projectId}/variables/${id} { baseVersion, value }. Nothing was changed.`
        : `${ref} holds the owner's credential a support room acts in a product with, which is written only at PUT /api/projects/${projectId}/support/owner-credentials/<support-api binding id>. Nothing was changed.`,
    );
  }
  const issueId = req.issue === undefined ? null : await issueOf(projectId, req.issue);
  const at = { scope: row.secretScope, name: row.secretName };
  const lane = await requireSecretMerger({
    projectId,
    userId,
    agency: caller.agency,
    ...at,
    set: req.set,
  });
  await requireWriter(caller, 'merging into a variable', {
    environment: row.environment,
    sensitive: true,
  });
  requireVault();
  if (lane === 'admin' && caller.agency === 'agent') {
    const denied = signInTierRefusal({
      projectId,
      read: await secretSignInTier(projectId, ref),
      what: ref,
      none: "no environment's testing profile names it",
      act: 'setting its sign-in fields',
      grantors: `${await adminsSaid(projectId)}, a person, with this same PATCH`,
    });
    if (denied) throw denied;
  }
  const bad = mergeSetRefusals(req.set);
  if (bad.length > 0) throw new RefusalError(bad, 'VARIABLE_REFUSED');
  const outcome = await mergeSecret({
    projectId,
    ...at,
    set: req.set,
    actor: { id: userId, tokenId: caller.tokenId, agency: caller.agency },
    detail: {
      via: lane === 'master' ? 'master-sign-in' : 'variables',
      keys: Object.keys(req.set).sort(),
      ...(issueId ? { issue: issueId } : {}),
    },
  });
  if (!outcome.ok && 'refusals' in outcome) {
    throw new RefusalError(outcome.refusals, 'VARIABLE_REFUSED');
  }
  if (!outcome.ok && outcome.code === 'SECRET_NOT_FOUND') {
    throw refuse(
      'VARIABLE_NOT_FOUND',
      `${ref} holds no value to merge into; write it whole with PUT /api/projects/${projectId}/variables/${id} { baseVersion, value }.`,
    );
  }
  if (!outcome.ok) requireVault();
  const written = await heldOrRefuse(db, projectId, id);
  await noteOnIssue(db, caller, issueId, 'changed', written, written.fingerprint);
  return { ...view(written, null), signIn: outcome.ok ? outcome.signIn : [] };
}
