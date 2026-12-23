// REQ-137 BC-6: a product question goes to the named decider, else the project owner, else an org owner.

import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { organizationMembers, projects } from '../db/schema.js';
import { namedHolders } from '../permissions/index.js';
import { readProjectDocument } from '../project-config/index.js';
import { refuseQuestion } from './write.js';

export async function productDeciderOf(projectId: string): Promise<string | null> {
  return (await readProjectDocument(projectId))?.document.productDecider?.userId ?? null;
}

export type RepresentativeVia = 'productDecider' | 'projectOwner' | 'orgOwner';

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
  const held = await ownerHolding(projectId, holders);
  if (held) return held;
  throw refuseQuestion(
    'QUESTION_PRODUCT_DECIDER_UNNAMED',
    'this project names no product decider, and neither its owner nor its org owner holds project.write on it, so an owner question has nobody to be asked of: the project owner names one with `productDecider: { userId }` in the project document (GET then PUT /api/projects/<id>/config). Nothing was written',
    '/product',
  );
}

async function ownerHolding(
  projectId: string,
  holders: ReadonlySet<string>,
): Promise<{ userId: string; via: 'projectOwner' | 'orgOwner' } | null> {
  const [owner] = await db
    .select({ userId: projects.createdBy })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (owner?.userId && holders.has(owner.userId)) {
    return { userId: owner.userId, via: 'projectOwner' };
  }
  const orgOwners = await db
    .select({ userId: organizationMembers.userId })
    .from(projects)
    .innerJoin(organizationMembers, eq(organizationMembers.orgId, projects.orgId))
    .where(and(eq(projects.id, projectId), eq(organizationMembers.role, 'owner')))
    .orderBy(asc(organizationMembers.createdAt), asc(organizationMembers.userId));
  const heldOrg = orgOwners.find((o) => holders.has(o.userId));
  return heldOrg ? { userId: heldOrg.userId, via: 'orgOwner' } : null;
}

/**
 * The project's owner, else its org owner, holding `project.write`: whom an agent's ordinary question
 * for a person is addressed to (REQ-137 BC-6). Null where nobody holds it; the ask then names none,
 * as before, and every writer still answers it.
 */
export async function ownerRepresentativeOf(
  projectId: string,
): Promise<{ userId: string; via: 'projectOwner' | 'orgOwner' } | null> {
  const holders = new Set((await namedHolders('project.write', projectId)).map((h) => h.id));
  return ownerHolding(projectId, holders);
}
