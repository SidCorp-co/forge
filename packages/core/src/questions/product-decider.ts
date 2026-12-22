// The project's product decider (REQ-136, ISS-1978): the one member who decides what the product should
// do where no requirement settles it. A project names them in its document (`productDecider`); a
// master's product question (`product: true`) is then asked of them alone (`askedOfUserId`), so
// Needs you, the waits list, the reminders and the owner-wait hand-over name them as owing the answer
// and no other member (`needs-you-read.ts`, ISS-1863). The owner's release approval is not theirs.

import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { organizationMembers, projects } from '../db/schema.js';
import { projectOwnerOf } from '../issues/project-people.js';
import { namedHolders } from '../permissions/index.js';
import { readProjectDocument } from '../project-config/index.js';
import { refuseQuestion } from './write.js';

/** The account the project's document names as its product decider, or null where it names none. */
export async function productDeciderOf(projectId: string): Promise<string | null> {
  return (await readProjectDocument(projectId))?.document.productDecider?.userId ?? null;
}

/** Who stands for a project's group where an owner question needs one person to answer it. */
export type RepresentativeVia = 'productDecider' | 'projectOwner' | 'orgOwner';

/**
 * The one person an owner question of this project goes through (REQ-137 BC-6, ISS-1993; owner
 * delegation 2026-12-22): the product decider the project document names; where it names none, the
 * project's owner (the account that created it); where that account is no longer a holder, the
 * org's longest-standing owner. Each must hold `project.write` there, so the question reaches someone
 * who can see it. A decider the document names who holds no `project.write` is refused by name, never
 * passed over for the next in the chain: that is a document the project owner has to correct.
 * Refused too where nobody in the chain can be asked. Nothing is written on a refusal.
 */
export async function representativeOf(
  projectId: string,
): Promise<{ userId: string; via: RepresentativeVia }> {
  const holders = new Set((await namedHolders('project.write', projectId)).map((h) => h.id));
  const named = await productDeciderOf(projectId);
  if (named) {
    if (!holders.has(named)) {
      throw refuseQuestion(
        'QUESTION_PRODUCT_DECIDER_NOT_MEMBER',
        `the project's product decider ${named} holds no project.write on it, so nobody there could be asked: the project owner names a member in \`productDecider\` of the project document. Nothing was written`,
        '/product',
      );
    }
    return { userId: named, via: 'productDecider' };
  }
  const owner = await projectOwnerOf(projectId);
  if (owner && holders.has(owner.userId)) return { userId: owner.userId, via: 'projectOwner' };
  const orgOwners = await db
    .select({ userId: organizationMembers.userId })
    .from(projects)
    .innerJoin(organizationMembers, eq(organizationMembers.orgId, projects.orgId))
    .where(and(eq(projects.id, projectId), eq(organizationMembers.role, 'owner')))
    .orderBy(asc(organizationMembers.createdAt), asc(organizationMembers.userId));
  const held = orgOwners.find((o) => holders.has(o.userId));
  if (held) return { userId: held.userId, via: 'orgOwner' };
  throw refuseQuestion(
    'QUESTION_PRODUCT_DECIDER_UNNAMED',
    'this project names no product decider, and neither its owner nor its org owner holds project.write on it, so an owner question has nobody to be asked of: the project owner names one with `productDecider: { userId }` in the project document (GET then PUT /api/projects/<id>/config). Nothing was written',
    '/product',
  );
}
