// The routes of the master's record doors (`master-record.ts`): a member's role and a note, written by the
// project's master into a group's channel record (ISS-1885, REQ-128 BC-10), and a decider's release
// decision and a speaker's ruling, said in a room it voices (ISS-2199, ISS-2354).

import { chatUsernameSchema } from '@forge/contracts/support';
import {
  channelAddressSchema,
  channelAskForSchema,
  channelRolesSchema,
  channelRuleTextSchema,
  supportMasterReleaseDecisionRequestSchema,
  supportMasterRulingRequestSchema,
} from '@forge/contracts/support-channel';
import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { noteAsMaster, recordMemberAsMaster } from './master-record.js';
import { decideReleaseAsMaster } from './master-release-decision.js';
import { ruleAsMaster } from './master-ruling.js';

const RID = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, 'a Rocket.Chat room id');
const param = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: a project uuid'),
);

export function mountMasterRecordRoutes(routes: Hono<{ Variables: AuthVars }>): void {
  routes.post(
    '/:id/support/master-members',
    param,
    requiresOnParam('project.write', 'id'),
    strictBody(
      z.strictObject({
        rid: RID,
        member: chatUsernameSchema,
        roles: channelRolesSchema,
        askFor: channelAskForSchema.nullable().optional(),
        address: channelAddressSchema.nullable().optional(),
      }),
      '{ rid: the group, member: their chat username, roles: (user | product | technical | maintenance | bot)[], askFor?: what to ask them, address?: how they are called }',
    ),
    async (c) => {
      const out = await recordMemberAsMaster(
        { userId: c.get('userId'), projectId: c.req.valid('param').id },
        c.req.valid('json'),
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );
  routes.post(
    '/:id/support/master-notes',
    param,
    requiresOnParam('project.write', 'id'),
    strictBody(
      z.strictObject({
        rid: RID,
        text: channelRuleTextSchema,
        replaces: z
          .string()
          .regex(/^[0-9a-f]{8}$/, 'the 8-character mark an entry of the record is shown with')
          .optional(),
      }),
      '{ rid: the group, text: the note, replaces?: the mark of the note this one corrects }',
    ),
    async (c) => {
      const out = await noteAsMaster(
        { userId: c.get('userId'), projectId: c.req.valid('param').id },
        c.req.valid('json'),
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value, 201);
    },
  );
  routes.post(
    '/:id/support/master-release-decisions',
    param,
    requiresOnParam('project.write', 'id'),
    strictBody(
      supportMasterReleaseDecisionRequestSchema,
      "{ rid: the voiced room, thread, message: the decider's own message, project, version, decision: approve | return, reason? }",
    ),
    async (c) => {
      const out = await decideReleaseAsMaster(
        { userId: c.get('userId'), projectId: c.req.valid('param').id },
        c.req.valid('json'),
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value, 201);
    },
  );
  routes.post(
    '/:id/support/master-rulings',
    param,
    requiresOnParam('project.write', 'id'),
    strictBody(
      supportMasterRulingRequestSchema,
      "{ rid: the voiced room, thread, message: the speaker's own message, project, act: issue.rule_production | issue.rule, item: the issue, ruling: { act, environment }, reason? }",
    ),
    async (c) => {
      const out = await ruleAsMaster(
        { userId: c.get('userId'), projectId: c.req.valid('param').id },
        c.req.valid('json'),
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value, 201);
    },
  );
}
