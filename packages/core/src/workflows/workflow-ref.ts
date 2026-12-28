// A workflow named in a path by its id or by its flow name, the flow read within the path's project.

import { and, eq } from 'drizzle-orm';
import type { MiddlewareHandler } from 'hono';
import { db } from '../db/client.js';
import { projectWorkflows } from '../db/schema-workflows.js';
import { notFound } from '../middleware/route-errors.js';
import { requireDeclaredOn } from '../permissions/index.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** The id `ref` names: itself where it is a uuid, else the project's design of that flow, or a 404 naming it. */
export async function workflowIdOf(
  projectId: string,
  ref: string,
  userId: string,
): Promise<string> {
  if (UUID.test(ref)) return ref;
  await requireDeclaredOn(projectId, userId, 'project.read');
  const [row] = await db
    .select({ id: projectWorkflows.id })
    .from(projectWorkflows)
    .where(and(eq(projectWorkflows.projectId, projectId), eq(projectWorkflows.flow, ref)))
    .limit(1);
  if (!row) throw notFound(`project ${projectId} holds no workflow ${ref}`);
  return row.id;
}

type ParamReq = {
  valid(target: 'param'): Record<string, string>;
  addValidatedData(target: 'param', data: Record<string, string>): void;
};

/**
 * After a path validator that took `key` as a uuid or a flow: the handler reads the id, so every
 * workflow call answers alike whichever of the two it was named by.
 */
export function flowResolved(key = 'workflow', project = 'id'): MiddlewareHandler {
  return async (c, next) => {
    const req = c.req as unknown as ParamReq;
    const param = req.valid('param');
    const ref = param[key];
    const projectId = param[project];
    if (ref !== undefined && projectId !== undefined && !UUID.test(ref)) {
      req.addValidatedData('param', {
        ...param,
        [key]: await workflowIdOf(projectId, ref, c.get('userId') as string),
      });
    }
    await next();
  };
}
