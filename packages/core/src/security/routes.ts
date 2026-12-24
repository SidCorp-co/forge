/**
 * A project's security doors (REQ-149, ISS-2147): the finding record a check's script reports
 * against, its acknowledgement, and the shared IOC list the checks read. Every door is refused
 * `SECURITY_NOT_ENABLED` for a project whose document holds no `security` block.
 */

import { FINDING_STATES, IOC_KINDS, IOC_SCOPES, SECURITY_CHECKS } from '@forge/contracts/security';
import { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import { type AuthVars, assertEmailVerified, requireAuth, restActor } from '../middleware/auth.js';
import { invalid, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { acknowledgeFinding, listFindings, listIocs, reportFindings } from './service.js';

export const projectSecurityRoutes = new Hono<{ Variables: AuthVars }>();

for (const path of ['/:id/security', '/:id/security/*']) {
  projectSecurityRoutes.use(path, requireAuth(), assertEmailVerified());
}

const projectParam = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: the project id is a uuid'),
);
const findingParam = zValidator(
  'param',
  z.object({ id: z.uuid(), findingId: z.uuid() }),
  invalid('invalid path: the project id and the finding id are uuids'),
);

const findingsQuery = zValidator(
  'query',
  z.strictObject({
    state: z.enum(FINDING_STATES).optional(),
    check: z.enum(SECURITY_CHECKS).optional(),
  }),
  invalid(
    `invalid query: state is ${FINDING_STATES.join(' or ')}, check is one of ${SECURITY_CHECKS.join(', ')}`,
  ),
);
const iocQuery = zValidator(
  'query',
  z.strictObject({
    scope: z.enum(IOC_SCOPES).optional(),
    kind: z.enum(IOC_KINDS).optional(),
  }),
  invalid(
    `invalid query: scope is ${IOC_SCOPES.join(' or ')}, kind is ${IOC_KINDS.join(' or ')}`,
  ),
);

projectSecurityRoutes.post(
  '/:id/security/findings/report',
  projectParam,
  requiresOnParam('project.write', 'id'),
  zValidator('json', z.unknown()),
  async (c) => {
    const outcome = await reportFindings({
      projectId: c.req.valid('param').id,
      body: c.req.valid('json'),
    });
    if (!outcome.ok) return refused(c, outcome.refusals, 'SECURITY_REPORT_INVALID');
    return c.json(outcome.value);
  },
);

projectSecurityRoutes.get(
  '/:id/security/findings',
  projectParam,
  requiresOnParam('project.read', 'id'),
  findingsQuery,
  async (c) => {
    const outcome = await listFindings({
      projectId: c.req.valid('param').id,
      ...c.req.valid('query'),
    });
    if (!outcome.ok) return refused(c, outcome.refusals, 'SECURITY_NOT_ENABLED');
    return c.json({ findings: outcome.value });
  },
);

projectSecurityRoutes.post(
  '/:id/security/findings/:findingId/acknowledge',
  findingParam,
  requiresOnParam('project.write', 'id'),
  zValidator('json', z.strictObject({}), invalid('invalid body: {} (no fields)')),
  async (c) => {
    const { id, findingId } = c.req.valid('param');
    const outcome = await acknowledgeFinding({
      projectId: id,
      findingId,
      userId: restActor(c).id,
    });
    if (!outcome.ok) return refused(c, outcome.refusals, 'SECURITY_FINDING_NOT_FOUND');
    return c.json(outcome.value);
  },
);

projectSecurityRoutes.get(
  '/:id/security/iocs',
  projectParam,
  requiresOnParam('project.read', 'id'),
  iocQuery,
  async (c) => {
    const outcome = await listIocs({
      projectId: c.req.valid('param').id,
      ...c.req.valid('query'),
    });
    if (!outcome.ok) return refused(c, outcome.refusals, 'SECURITY_NOT_ENABLED');
    return c.json({ iocs: outcome.value });
  },
);
