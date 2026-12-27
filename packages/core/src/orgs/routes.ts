import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { memberLenses, orgMemberRoles } from '../db/schema.js';
import { mailDeliveryEnabled, sendMail } from '../integrations/identity/index.js';
import { isUniqueViolation } from '../lib/db-errors.js';
import { env } from '../lib/env.js';
import { buildInvitationLink, escapeInvitationHtml } from '../lib/invitation.js';
import { mailInvitation, refuseUnmailable } from '../lib/invitation-mail.js';
import { logger } from '../lib/logger.js';
import { PERSONAL_ORG_IMMUTABLE_MEMBERS_TEXT } from '../lib/membership-refusal-texts.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { noQuery, zValidator } from '../middleware/zod-validator.js';
import {
  actorFor,
  orgResource,
  requireOrgCan,
  requireOrgHeld,
  requiresByRule,
  requiresOnParam,
  requiresSelf,
} from '../permissions/index.js';
import { agentAccountRoutes } from './agent-accounts-routes.js';
import { issueOrgInvitationToken } from './invitations.js';
import {
  listOrgProjects,
  listPendingOrgInvitations,
  orgInvitationContext,
  orgMemberRole,
  orgOwnerCount,
  orgProjectCount,
  userIdByEmail,
} from './read.js';
import { refuse } from './refuse.js';
import {
  addExistingOrgMember,
  changeOrgMember,
  createTeamOrg,
  deleteOrg,
  dropOrgMember,
  isPersonalOrg,
  listOrgMembers,
  listOrgsForUser,
  revokeOrgInvitation,
  updateOrg,
} from './service.js';
import { tokenExposureRoutes } from './token-exposure-routes.js';

const notFound = (message = 'not found', code = 'NOT_FOUND') =>
  new HTTPException(404, { message, cause: { code } });

const createOrgSchema = z.object({
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/, 'slug must be lowercase letters, digits, or hyphens')
    .min(3)
    .max(64),
  name: z.string().trim().min(1).max(200),
});

const patchOrgSchema = z
  .object({ name: z.string().trim().min(1).max(200).optional() })
  .refine((o) => Object.keys(o).length > 0, { message: 'no fields to update' });

const addMemberSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  role: z.enum(orgMemberRoles),
});

// Both fields optional; at least one required. `role` = permission change (with
// owner-tier guards below); `lenses` = soft working-lens assignment (ISS
// role-aware chat) — orthogonal, deduped, no permission effect.
const patchMemberSchema = z
  .object({
    role: z.enum(orgMemberRoles).optional(),
    lenses: z.array(z.enum(memberLenses)).max(memberLenses.length).optional(),
  })
  .refine((o) => o.role !== undefined || o.lenses !== undefined, {
    message: 'role or lenses required',
  });

const orgParamSchema = z.object({ orgId: z.uuid() });
const memberParamSchema = z.object({ orgId: z.uuid(), userId: z.uuid() });

export const orgRoutes = new Hono<{ Variables: AuthVars }>();

type OrgRole = (typeof orgMemberRoles)[number];

/** Who adds a member: org.admin, and org.own to grant `owner`. */
export async function assertMayAddOrgMember(
  callerId: string,
  orgId: string,
  role: OrgRole,
): Promise<void> {
  const caller = await requireOrgCan(actorFor(callerId), 'org.admin', orgResource(orgId));
  if (role === 'owner') requireOrgHeld(orgId, caller.role, 'org.own');
}

/**
 * Who changes a member: org.admin, and org.own where a role change grants `owner` or touches an
 * owner (the member's row); a lenses-only patch is no permission change. A membership not there is
 * not found, after the admin check.
 */
export async function assertMayChangeOrgMember(
  callerId: string,
  orgId: string,
  targetUserId: string,
  role: OrgRole | undefined,
): Promise<OrgRole> {
  const caller = await requireOrgCan(actorFor(callerId), 'org.admin', orgResource(orgId));
  const targetRole = await orgMemberRole(orgId, targetUserId);
  if (!targetRole) throw notFound('membership not found');
  if (role !== undefined && (role === 'owner' || targetRole === 'owner')) {
    requireOrgHeld(orgId, caller.role, 'org.own');
  }
  return targetRole;
}

/**
 * Who removes a member: the member themself leaving (org.read), else org.admin, and org.own to
 * remove an owner (the member's row); a membership not there is not found, after the role check.
 */
export async function assertMayDropOrgMember(
  callerId: string,
  orgId: string,
  targetUserId: string,
): Promise<OrgRole> {
  const selfLeave = targetUserId === callerId;
  const caller = await requireOrgCan(
    actorFor(callerId),
    selfLeave ? 'org.read' : 'org.admin',
    orgResource(orgId),
  );
  const targetRole = await orgMemberRole(orgId, targetUserId);
  if (!targetRole) throw notFound('membership not found');
  if (targetRole === 'owner' && !selfLeave) requireOrgHeld(orgId, caller.role, 'org.own');
  return targetRole;
}

orgRoutes.use('*', requireAuth(), assertEmailVerified());

// My orgs + my role. The personal org is included (isPersonal flag lets the
// UI pin/sort it).
orgRoutes.get(
  '/',
  requiresSelf("the caller's own organizations and their role in each"),
  noQuery,
  async (c) => {
    const userId = c.get('userId');
    return c.json(await listOrgsForUser(userId));
  },
);

orgRoutes.post(
  '/',
  requiresSelf('a team organization the caller creates, and owns'),
  zValidator('json', createOrgSchema),
  async (c) => {
    const { slug, name } = c.req.valid('json');
    const userId = c.get('userId');
    try {
      const created = await createTeamOrg(userId, { slug, name });
      return c.json({ ...created, role: 'owner' as const }, 201);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw refuse('SLUG_TAKEN', 'this org slug is already taken; pick another', '/slug');
      }
      throw err;
    }
  },
);

orgRoutes.patch(
  '/:orgId',
  zValidator('param', orgParamSchema),
  requiresOnParam('org.own', 'orgId'),
  zValidator('json', patchOrgSchema),
  async (c) => {
    const { orgId } = c.req.valid('param');
    const patch = c.req.valid('json');

    const updated = await updateOrg(orgId, patch);
    if (!updated) throw notFound('organization not found');
    return c.json(updated);
  },
);

// Delete a TEAM org: owner-only, refused while any project still lives in it
// (move or delete projects first) and always refused for personal orgs.
orgRoutes.delete(
  '/:orgId',
  zValidator('param', orgParamSchema),
  requiresOnParam('org.own', 'orgId'),
  async (c) => {
    const { orgId } = c.req.valid('param');
    if (await isPersonalOrg(orgId)) {
      throw refuse('PERSONAL_ORG_IMMUTABLE', 'a personal org cannot be deleted');
    }
    if ((await orgProjectCount(orgId)) > 0) {
      throw refuse(
        'ORG_NOT_EMPTY',
        'the org still has projects; delete or move its projects first',
      );
    }

    await deleteOrg(orgId);
    return c.body(null, 204);
  },
);

// In-org transparency: any org member can SEE which projects the org holds
// (name+slug only) — access to a project's content still requires an
// effective role on it.
orgRoutes.get(
  '/:orgId/projects',
  zValidator('param', orgParamSchema),
  requiresOnParam('org.read', 'orgId'),
  noQuery,
  async (c) => {
    const { orgId } = c.req.valid('param');

    return c.json(await listOrgProjects(orgId));
  },
);

orgRoutes.get(
  '/:orgId/members',
  zValidator('param', orgParamSchema),
  requiresOnParam('org.read', 'orgId'),
  noQuery,
  async (c) => {
    const { orgId } = c.req.valid('param');

    return c.json(await listOrgMembers(orgId));
  },
);

// Direct-add an EXISTING user by email (v1 — no email-token flow at the org
// tier; project invitations keep theirs). Granting `owner` requires owner.
orgRoutes.post(
  '/:orgId/members',
  zValidator('param', orgParamSchema),
  requiresByRule(
    'orgs/routes.ts:assertMayAddOrgMember',
    'org.admin on the organization, and org.own to grant owner (the body)',
  ),
  zValidator('json', addMemberSchema),
  async (c) => {
    const { orgId } = c.req.valid('param');
    const { email, role } = c.req.valid('json');
    const callerId = c.get('userId');

    await assertMayAddOrgMember(callerId, orgId, role);
    if (await isPersonalOrg(orgId)) {
      throw refuse('PERSONAL_ORG_IMMUTABLE', PERSONAL_ORG_IMMUTABLE_MEMBERS_TEXT);
    }

    const targetId = await userIdByEmail(email);

    // No account yet → fall back to an email-token invitation (accepting
    // after signup inserts the membership). 'owner' is never invitable.
    if (!targetId) {
      if (role === 'owner') {
        throw refuse(
          'OWNER_NOT_INVITABLE',
          'the owner role cannot be granted by email invitation; invite as admin and promote once they join',
          '/role',
        );
      }
      refuseUnmailable(env, refuse);
      const invite = await orgInvitationContext(orgId, callerId);
      const { token, expiresAt } = await issueOrgInvitationToken({
        orgId,
        inviterId: callerId,
        email,
        role,
      });
      await mailInvitation({
        email,
        send: () =>
          sendOrgInvitationEmail(email, {
            orgName: invite.orgName ?? 'an organization',
            inviterEmail: invite.inviterEmail ?? 'a teammate',
            token,
          }),
        withdraw: () => revokeOrgInvitation(orgId, email),
        refuse,
      });
      const body: { invited: true; expiresAt: Date; token?: string } = { invited: true, expiresAt };
      if (env.SMTP_DEBUG || env.NODE_ENV === 'test') body.token = token;
      return c.json(body, 202);
    }

    const inserted = await addExistingOrgMember(orgId, targetId, role);
    if (!inserted) throw refuse('ALREADY_MEMBER', 'this user is already an org member', '/email');
    return c.json(
      { userId: inserted.userId, role: inserted.role, createdAt: inserted.createdAt, email },
      201,
    );
  },
);

orgRoutes.get(
  '/:orgId/invitations',
  zValidator('param', orgParamSchema),
  requiresOnParam('org.admin', 'orgId'),
  noQuery,
  async (c) => {
    const { orgId } = c.req.valid('param');

    const rows = await listPendingOrgInvitations(orgId);

    const now = Date.now();
    return c.json(rows.map((r) => ({ ...r, expired: new Date(r.expiresAt).getTime() < now })));
  },
);

orgRoutes.delete(
  '/:orgId/invitations',
  zValidator('param', orgParamSchema),
  requiresOnParam('org.admin', 'orgId'),
  zValidator(
    'query',
    z.object({ email: z.string().trim().toLowerCase().pipe(z.email().max(254)) }),
  ),
  async (c) => {
    const { orgId } = c.req.valid('param');
    const { email } = c.req.valid('query');

    if (!(await revokeOrgInvitation(orgId, email))) {
      throw notFound('pending invitation not found', 'INVITATION_NOT_FOUND');
    }
    return c.body(null, 204);
  },
);

orgRoutes.patch(
  '/:orgId/members/:userId',
  zValidator('param', memberParamSchema),
  requiresByRule(
    'orgs/routes.ts:assertMayChangeOrgMember',
    'org.admin on the organization, and org.own where a role change grants owner or touches one (the row)',
  ),
  zValidator('json', patchMemberSchema),
  async (c) => {
    const { orgId, userId: targetUserId } = c.req.valid('param');
    const { role, lenses } = c.req.valid('json');
    const callerId = c.get('userId');

    // the owner-tier check is the rule's; the last-owner guard, like it, applies ONLY to a
    // permission `role` change: a lenses-only patch has no permission effect
    const targetRole = await assertMayChangeOrgMember(callerId, orgId, targetUserId, role);

    if (role !== undefined) {
      if (targetRole === 'owner' && role !== 'owner') {
        if ((await orgOwnerCount(orgId)) <= 1) {
          throw refuse(
            'LAST_OWNER',
            'the org must keep at least one owner; promote another owner first',
          );
        }
      }
    }

    const updated = await changeOrgMember(orgId, targetUserId, { role, lenses });
    if (!updated) throw notFound('membership not found');
    return c.json({
      userId: updated.userId,
      role: updated.role,
      lenses: updated.lenses,
      createdAt: updated.createdAt,
    });
  },
);

orgRoutes.delete(
  '/:orgId/members/:userId',
  zValidator('param', memberParamSchema),
  requiresByRule(
    'orgs/routes.ts:assertMayDropOrgMember',
    'the member themself leaving (org.read), else org.admin, and org.own to remove an owner (the row)',
  ),
  async (c) => {
    const { orgId, userId: targetUserId } = c.req.valid('param');
    const callerId = c.get('userId');

    const targetRole = await assertMayDropOrgMember(callerId, orgId, targetUserId);

    if (targetRole === 'owner') {
      if ((await orgOwnerCount(orgId)) <= 1) {
        throw refuse(
          'LAST_OWNER',
          'the org must keep at least one owner; promote another owner first',
        );
      }
    }

    await dropOrgMember(orgId, targetUserId);
    return c.body(null, 204);
  },
);

orgRoutes.route('/', agentAccountRoutes);
orgRoutes.route('/', tokenExposureRoutes);

export { orgInvitationRoutes } from './invitations-routes.js';

interface OrgInvitationEmailContext {
  orgName: string;
  inviterEmail: string;
  token: string;
}

/** The project invitation's transport and link landing; `kind=org` selects the org accept endpoint on the web accept page. */
async function sendOrgInvitationEmail(to: string, ctx: OrgInvitationEmailContext): Promise<void> {
  const link = `${buildInvitationLink(ctx.token)}&kind=org`;

  if (!mailDeliveryEnabled()) {
    logger.info({ to, link }, 'org invitation (debug/no-SMTP — not sent)');
    return;
  }

  const subject = `You're invited to join ${ctx.orgName} on Forge`;
  const bodyText = `${ctx.inviterEmail} invited you to join the "${ctx.orgName}" organization on Forge.\n\nAccept the invitation by opening this link (valid for 7 days):\n\n${link}\n`;
  const safeOrgName = escapeInvitationHtml(ctx.orgName);
  const safeInviterEmail = escapeInvitationHtml(ctx.inviterEmail);
  const safeLink = escapeInvitationHtml(link);
  const bodyHtml = `<p><strong>${safeInviterEmail}</strong> invited you to join the "<strong>${safeOrgName}</strong>" organization on Forge.</p><p>Accept the invitation by opening this link (valid for 7 days):</p><p><a href="${safeLink}">${safeLink}</a></p>`;

  await sendMail({
    to,
    subject,
    text: bodyText,
    html: bodyHtml,
  });
}
