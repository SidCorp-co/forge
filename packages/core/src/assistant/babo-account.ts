// The one agent account Babo's chat turns write as in an organization (REQ-137 BC-4, BC-6): minted
// lazily on the first turn there, a member of each project it acts in, granted per project. Its role
// is `viewer` with `project.write` as a grant and nothing a role would add, as the steward's is
// (`steward/account.ts`); a turn's token is cut further to what the person it answers may do.

import type { ProjectPermission } from '@forge/contracts/permissions';
import { and, eq } from 'drizzle-orm';
import { insertAgentAccount, setUserDisplayName } from '../auth/index.js';
import {
  CHAT_TURN_MENU,
  mintTurnCredential,
  type TurnAuthority,
  type TurnCredential,
} from '../credentials/turn-credential.js';
import { db } from '../db/client.js';
import { projectMembers, projects } from '../db/schema.js';
import { orgAgentAccounts } from '../db/schema-org-agent-accounts.js';
import { lockXact } from '../lib/advisory-lock.js';
import { effectiveProjectRole } from '../lib/authz.js';
import { addProjectMembers, holds } from '../permissions/index.js';

export const BABO_ACCOUNT_NAME = 'Babo';

export const BABO_GRANTS: readonly ProjectPermission[] = ['project.write'];

/** Babo's account in `projectId`'s organization and a member of that project; minted where missing. */
export async function baboAccountOf(projectId: string): Promise<string> {
  const minted = await db.transaction(async (tx) => {
    const [project] = await tx
      .select({ orgId: projects.orgId })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project) throw new Error(`babo: project ${projectId} does not exist`);
    await lockXact(tx, 'baboAccount', project.orgId);
    const [held] = await tx
      .select({ userId: orgAgentAccounts.userId })
      .from(orgAgentAccounts)
      .where(and(eq(orgAgentAccounts.orgId, project.orgId), eq(orgAgentAccounts.kind, 'babo')))
      .limit(1);
    let userId = held?.userId;
    if (!userId) {
      userId = (await insertAgentAccount(tx, 'babo')).id;
      await tx.insert(orgAgentAccounts).values({ orgId: project.orgId, kind: 'babo', userId });
    }
    const [member] = await tx
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)))
      .limit(1);
    if (!member) {
      await addProjectMembers(tx, [
        { projectId, userId, role: 'viewer', grants: [...BABO_GRANTS] },
      ]);
    }
    return { userId, created: !held };
  });
  if (minted.created) await setUserDisplayName(minted.userId, BABO_ACCOUNT_NAME);
  return minted.userId;
}

/**
 * The token a Babo chat turn acts under: held by Babo's account, so every write names Babo, and
 * `onBehalfOf` the person the turn answers, whose own reach bounds it. Babo's account holds
 * `project.write`, so a person who holds none is handed the reads alone: the agent never writes
 * where the person it answers could not.
 */
export async function mintBaboTurnCredential(args: {
  authority: TurnAuthority;
  ttlMs: number;
}): Promise<TurnCredential> {
  const { authority } = args;
  const person = await effectiveProjectRole(authority.userId, authority.projectId);
  const mayWrite = person !== null && holds(person, 'project.write');
  return mintTurnCredential({
    authority: mayWrite
      ? authority
      : { ...authority, scopes: authority.scopes.filter((s) => s === 'read') },
    menu: mayWrite ? CHAT_TURN_MENU : CHAT_TURN_MENU.filter((p) => p.endsWith(':read')),
    holder: await baboAccountOf(authority.projectId),
    ttlMs: args.ttlMs,
  });
}
