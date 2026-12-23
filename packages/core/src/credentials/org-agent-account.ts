// The one agent account of each kind an organization's agents write as (REQ-137 BC-4, BC-6).

import type { ProjectPermission } from '@forge/contracts/permissions';
import { and, eq } from 'drizzle-orm';
import { insertAgentAccount, setUserDisplayName } from '../auth/index.js';
import { db } from '../db/client.js';
import { projectMembers, projects } from '../db/schema.js';
import { type OrgAgentKind, orgAgentAccounts } from '../db/schema-org-agent-accounts.js';
import { lockXact } from '../lib/advisory-lock.js';
import { effectiveProjectRole } from '../lib/authz.js';
import { addProjectMembers, holds } from '../permissions/index.js';
import type { PatPermission } from './pat-permissions.js';
import {
  CHAT_TURN_MENU,
  mintTurnCredential,
  type TurnAuthority,
  type TurnCredential,
} from './turn-credential.js';

/** The name each kind's account is read by in a record. */
export const AGENT_ACCOUNT_NAMES: Record<OrgAgentKind, string> = {
  babo: 'Babo',
  'room-agent': 'Room agent',
};

/** What an agent account holds on a project it acts in: it writes there, and the person it answers bounds each token. */
export const AGENT_ACCOUNT_GRANTS: readonly ProjectPermission[] = ['project.write'];

/**
 * The organization's account of this kind, minted on its first turn, and its membership of the
 * project, added on its first turn there. The account is one per organization, never one per person.
 */
export async function agentAccountOf(projectId: string, kind: OrgAgentKind): Promise<string> {
  const minted = await db.transaction(async (tx) => {
    const [project] = await tx
      .select({ orgId: projects.orgId })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project) throw new Error(`${kind} account: project ${projectId} does not exist`);
    await lockXact(tx, 'agentAccount', `${project.orgId}:${kind}`);
    const [held] = await tx
      .select({ userId: orgAgentAccounts.userId })
      .from(orgAgentAccounts)
      .where(and(eq(orgAgentAccounts.orgId, project.orgId), eq(orgAgentAccounts.kind, kind)))
      .limit(1);
    let userId = held?.userId;
    if (!userId) {
      userId = (await insertAgentAccount(tx, kind)).id;
      await tx.insert(orgAgentAccounts).values({ orgId: project.orgId, kind, userId });
    }
    const [member] = await tx
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)))
      .limit(1);
    if (!member) {
      await addProjectMembers(tx, [
        { projectId, userId, role: 'viewer', grants: [...AGENT_ACCOUNT_GRANTS] },
      ]);
    }
    return { userId, created: !held };
  });
  if (minted.created) await setUserDisplayName(minted.userId, AGENT_ACCOUNT_NAMES[kind]);
  return minted.userId;
}

/**
 * A turn's token held by the organization's agent account of `kind`, the person it answers kept as
 * its `onBehalfOf`. It never writes where that person could not: one without `project.write`, or
 * whose own token grants no write, is handed the reads alone.
 */
export async function mintAgentTurnCredential(args: {
  kind: OrgAgentKind;
  authority: TurnAuthority;
  menu?: readonly PatPermission[];
  name?: string;
  deviceId?: string | null;
  ttlMs: number;
}): Promise<TurnCredential> {
  const { authority } = args;
  const menu = args.menu ?? CHAT_TURN_MENU;
  const person = await effectiveProjectRole(authority.userId, authority.projectId);
  const mayWrite = person !== null && holds(person, 'project.write');
  return mintTurnCredential({
    authority: mayWrite
      ? authority
      : { ...authority, scopes: authority.scopes.filter((s) => s === 'read') },
    menu: mayWrite ? menu : menu.filter((p) => p.endsWith(':read')),
    holder: await agentAccountOf(authority.projectId, args.kind),
    ...(args.name ? { name: args.name } : {}),
    ...(args.deviceId !== undefined ? { deviceId: args.deviceId } : {}),
    ttlMs: args.ttlMs,
  });
}
