// A bound channel's page under Product (REQ-75 r6 BC-30): its record for a project reader, and what
// a person writes there — a member's roles and what to ask them for, written confirmed (BC-33),
// rules added or removed by hand, and a common issue added by hand (ISS-1184). The session writes
// through `/support/session/*` instead.

import { chatUsernameSchema } from '@forge/contracts/support';
import {
  type ChannelCommonIssueWrite,
  type ChannelMemberWrite,
  channelAgentWriteSchema,
  channelCommonIssueWriteSchema,
  channelMemberWriteSchema,
  channelRuleWriteSchema,
  channelSwitchOutsideStoppedSchema,
  channelSwitchOwnerWordSchema,
  channelSwitchPassSchema,
  channelSwitchPlanSchema,
  channelSwitchProvenSchema,
} from '@forge/contracts/support-channel';
import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requireDeclaredOn, requiresOnParam } from '../permissions/index.js';
import { agentRolesOf, declareOutsideAgent } from './agent-roles.js';
import { privateRefusal, questionKey } from './channel.js';
import { addRule, removeRule } from './channel-notebook-store.js';
import { channelsOf, channelViewOf } from './channel-read.js';
import {
  channelIsBound,
  commonIssueByKey,
  ensureChannel,
  writeCommonIssue,
  writeMember,
} from './channel-store.js';
import { no, type Outcome } from './outcome.js';
import { recordOutsideStopped } from './switch-outside.js';
import {
  applySwitch,
  giveOwnerWord,
  markProven,
  passDuty,
  planSwitch,
  readSwitch,
} from './switches.js';

const rid = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, 'a Rocket.Chat room id');
const channelParam = zValidator(
  'param',
  z.object({ id: z.uuid(), rid }),
  invalid('invalid path: a project uuid and a Rocket.Chat room id'),
);
const memberParam = zValidator(
  'param',
  z.object({ id: z.uuid(), rid, username: chatUsernameSchema }),
  invalid('invalid path: a project uuid, a Rocket.Chat room id and a username'),
);
const ruleParam = zValidator(
  'param',
  z.object({ id: z.uuid(), rid, ruleId: z.uuid() }),
  invalid('invalid path: a project uuid, a Rocket.Chat room id and a rule uuid'),
);
const projectParam = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: the project id is a uuid'),
);
const dutyParam = zValidator(
  'param',
  z.object({ id: z.uuid(), rid, key: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/) }),
  invalid('invalid path: a project uuid, a Rocket.Chat room id and a duty key'),
);

const READ = requiresOnParam('project.read', 'id');
const WRITE = requiresOnParam('project.write', 'id');
const ADMIN = requiresOnParam('project.admin', 'id');

const unknownChannel = <T>(rid: string): Outcome<T> =>
  no('SUPPORT_CHANNEL_UNKNOWN', '/rid', `no binding of this project attaches the group ${rid}`);

/** The channel a person writes to: one a binding of the project attaches, whoever answers it. */
async function writableChannel(viewer: string, projectId: string, rid: string) {
  await requireDeclaredOn(projectId, viewer, 'project.write');
  if (!(await channelIsBound(projectId, rid))) return null;
  return ensureChannel(projectId, rid);
}

/** A person's correction of a member: written confirmed, whatever the bot inferred (BC-33). */
export async function confirmMember(
  viewer: string,
  projectId: string,
  rid: string,
  username: string,
  write: ChannelMemberWrite,
): Promise<Outcome<{ username: string }>> {
  const refusedPrivate = privateRefusal<{ username: string }>('/askFor', write.askFor);
  if (refusedPrivate) return refusedPrivate;
  const channel = await writableChannel(viewer, projectId, rid);
  if (!channel) return unknownChannel(rid);
  const row = await writeMember({
    channelId: channel.id,
    username,
    roles: write.roles,
    askFor: write.askFor,
    address: write.address,
    state: 'confirmed',
    confirmedBy: viewer,
    sourceMessage: null,
  });
  if (!row) throw new Error(`support: confirming member ${username} wrote no row`);
  return { ok: true, value: { username: row.username } };
}

/** A rule a person adds on the channel's page: nothing private in it, on a channel a binding attaches. */
async function addRuleByHand(
  viewer: string,
  projectId: string,
  rid: string,
  text: string,
): Promise<Outcome<{ id: string; text: string }>> {
  const refusedPrivate = privateRefusal<{ id: string; text: string }>('/text', text);
  if (refusedPrivate) return refusedPrivate;
  const channel = await writableChannel(viewer, projectId, rid);
  if (!channel) return unknownChannel(rid);
  const rule = await addRule({ channelId: channel.id, text, addedBy: viewer });
  return { ok: true, value: { id: rule.id, text: rule.text } };
}

/**
 * A common issue a person adds (ISS-1184), under the rule write's permission and checks: nothing
 * private in it, on a channel a binding attaches. Over a question already held it replaces the
 * answer and keeps the threads it was asked in.
 */
export async function addCommonIssue(
  viewer: string,
  projectId: string,
  rid: string,
  write: ChannelCommonIssueWrite,
): Promise<Outcome<{ id: string; question: string; answer: string }>> {
  for (const [path, text] of [
    ['/question', write.question],
    ['/answer', write.answer],
  ] as const) {
    const refusedPrivate = privateRefusal<never>(path, text);
    if (refusedPrivate) return refusedPrivate;
  }
  const channel = await writableChannel(viewer, projectId, rid);
  if (!channel) return unknownChannel(rid);
  const key = questionKey(write.question);
  const before = await commonIssueByKey(channel.id, key);
  const row = await writeCommonIssue({
    channelId: channel.id,
    question: write.question,
    questionKey: key,
    answer: write.answer,
    threads: before?.threads ?? [],
    feedbackId: before?.feedbackId ?? null,
  });
  return { ok: true, value: { id: row.id, question: row.question, answer: row.answer } };
}

const rolesQuery = zValidator(
  'query',
  z.object({ role: z.string().trim().min(1).max(80).optional() }),
  invalid('invalid query: role is a role name, at most 80 characters'),
);

export function mountChannelRoutes(routes: Hono<{ Variables: AuthVars }>): void {
  // the project's agent sessions by role, each with where it is reached now (REQ-75 r7 BC-43, BC-44)
  routes.get('/:id/agent-roles', projectParam, READ, rolesQuery, async (c) => {
    const { id } = c.req.valid('param');
    const sessions = await agentRolesOf(c.get('userId'), id, c.req.valid('query').role);
    return c.json({ sessions });
  });

  // an agent outside Forge declares itself on the group it answers, again on each restart (BC-42)
  routes.put(
    '/:id/support/channels/:rid/agent',
    channelParam,
    WRITE,
    strictBody(channelAgentWriteSchema, '{ role, box, address }'),
    async (c) => {
      const { id, rid } = c.req.valid('param');
      const out = await declareOutsideAgent(c.get('userId'), id, rid, c.req.valid('json'));
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json({ agent: out.value });
    },
  );

  // a group's switch from its outside bot to the channel agent (REQ-77 BC-16..BC-19)
  routes.get('/:id/support/channels/:rid/switch', channelParam, READ, noQuery, async (c) => {
    const { id, rid } = c.req.valid('param');
    const out = await readSwitch(c.get('userId'), id, rid);
    if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
    return c.json({ switch: out.value });
  });

  routes.put(
    '/:id/support/channels/:rid/switch',
    channelParam,
    ADMIN,
    strictBody(
      channelSwitchPlanSchema,
      '{ outsideBot: { userId, username? }, duties: { key, text }[], after?: <switch uuid>, ownerWord?: boolean }',
    ),
    async (c) => {
      const { id, rid } = c.req.valid('param');
      const out = await planSwitch(c.get('userId'), id, rid, c.req.valid('json'));
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json({ switch: out.value });
    },
  );

  routes.post(
    '/:id/support/channels/:rid/switch/duties/:key/pass',
    dutyParam,
    WRITE,
    strictBody(channelSwitchPassSchema, '{ evidence }'),
    async (c) => {
      const { id, rid, key } = c.req.valid('param');
      const out = await passDuty(c.get('userId'), id, rid, key, c.req.valid('json').evidence);
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json({ switch: out.value });
    },
  );

  routes.post(
    '/:id/support/channels/:rid/switch/owner-word',
    channelParam,
    ADMIN,
    strictBody(channelSwitchOwnerWordSchema, '{ words }'),
    async (c) => {
      const { id, rid } = c.req.valid('param');
      const out = await giveOwnerWord(c.get('userId'), id, rid, c.req.valid('json').words);
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json({ switch: out.value });
    },
  );

  routes.post('/:id/support/channels/:rid/switch/apply', channelParam, ADMIN, async (c) => {
    const { id, rid } = c.req.valid('param');
    const out = await applySwitch(c.get('userId'), id, rid);
    if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
    return c.json({ switch: out.value });
  });

  routes.post(
    '/:id/support/channels/:rid/switch/proven',
    channelParam,
    WRITE,
    strictBody(channelSwitchProvenSchema, '{ note }'),
    async (c) => {
      const { id, rid } = c.req.valid('param');
      const out = await markProven(c.get('userId'), id, rid, c.req.valid('json').note);
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json({ switch: out.value });
    },
  );

  // the operator's record that an outside bot on the binding's own account is stopped (ISS-775)
  routes.post(
    '/:id/support/channels/:rid/switch/outside-stopped',
    channelParam,
    ADMIN,
    strictBody(channelSwitchOutsideStoppedSchema, '{ note }'),
    async (c) => {
      const { id, rid } = c.req.valid('param');
      const out = await recordOutsideStopped(c.get('userId'), id, rid, c.req.valid('json').note);
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json({ switch: out.value });
    },
  );

  routes.get('/:id/support/channels', projectParam, READ, noQuery, async (c) => {
    const channels = await channelsOf(c.get('userId'), c.req.valid('param').id);
    return c.json({ channels });
  });

  routes.get('/:id/support/channels/:rid', channelParam, READ, noQuery, async (c) => {
    const { id, rid } = c.req.valid('param');
    const channel = await channelViewOf(c.get('userId'), id, rid);
    if (!channel) {
      const out = unknownChannel(rid);
      return refused(c, out.ok ? [] : out.refusals, 'SUPPORT_REFUSED');
    }
    return c.json({ channel });
  });

  routes.put(
    '/:id/support/channels/:rid/members/:username',
    memberParam,
    WRITE,
    strictBody(
      channelMemberWriteSchema,
      '{ roles: (user | product | technical | maintenance | bot)[], askFor?: string | null, address?: string | null }',
    ),
    async (c) => {
      const { id, rid, username } = c.req.valid('param');
      const out = await confirmMember(c.get('userId'), id, rid, username, c.req.valid('json'));
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      const channel = await channelViewOf(c.get('userId'), id, rid);
      return c.json({ member: channel?.memberRows.find((m) => m.username === out.value.username) });
    },
  );

  routes.post(
    '/:id/support/channels/:rid/rules',
    channelParam,
    WRITE,
    strictBody(channelRuleWriteSchema, '{ text }'),
    async (c) => {
      const { id, rid } = c.req.valid('param');
      const out = await addRuleByHand(c.get('userId'), id, rid, c.req.valid('json').text);
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json({ rule: out.value }, 201);
    },
  );

  routes.post(
    '/:id/support/channels/:rid/common-issues',
    channelParam,
    WRITE,
    strictBody(channelCommonIssueWriteSchema, '{ question, answer }'),
    async (c) => {
      const { id, rid } = c.req.valid('param');
      const out = await addCommonIssue(c.get('userId'), id, rid, c.req.valid('json'));
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json({ commonIssue: out.value }, 201);
    },
  );

  routes.delete('/:id/support/channels/:rid/rules/:ruleId', ruleParam, WRITE, async (c) => {
    const { id, rid, ruleId } = c.req.valid('param');
    const channel = await writableChannel(c.get('userId'), id, rid);
    if (!channel || !(await removeRule(channel.id, ruleId))) {
      return refused(
        c,
        [
          {
            code: 'SUPPORT_RULE_UNKNOWN',
            path: '/ruleId',
            detail: `this channel holds no rule ${ruleId}`,
          },
        ],
        'SUPPORT_REFUSED',
      );
    }
    return c.body(null, 204);
  });
}
