import type { ProjectPermission } from '@forge/contracts/permissions';
import { and, eq } from 'drizzle-orm';
import { insertAgentAccount, setUserDisplayName } from '../auth/index.js';
import type { PatPermission } from '../credentials/pat-permissions.js';
import {
  CHAT_TURN_MENU,
  mintTurnCredential,
  type TurnAuthority,
  type TurnCredential,
} from '../credentials/turn-credential.js';
import { db } from '../db/client.js';
import { projectMembers, projects } from '../db/schema.js';
import { type OrgAgentKind, orgAgentAccounts } from '../db/schema-org-agent-accounts.js';
import { lockXact } from '../lib/advisory-lock.js';
import { effectiveProjectRole } from '../lib/authz.js';
import { addProjectMembers, holds } from '../permissions/index.js';

// One account per organization and kind, never per person; the asker stays the token's onBehalfOf.
export const AGENT_ACCOUNT_NAMES: Record<OrgAgentKind, string> = {
  babo: 'Babo',
  'room-agent': 'Room agent',
};

export const AGENT_ACCOUNT_GRANTS: readonly ProjectPermission[] = ['project.write'];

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
