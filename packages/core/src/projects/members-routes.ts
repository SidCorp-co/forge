import { PROJECT_PERMISSIONS, type ProjectPermission } from '@forge/contracts/permissions';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { projectMemberRoles } from '../db/schema.js';
import { loadOrgRole, loadProjectAccess } from '../lib/authz.js';
import { env } from '../lib/env.js';
import { mailInvitation, refuseUnmailable } from '../lib/invitation-mail.js';
import { logger } from '../lib/logger.js';
import { NOT_ORG_MEMBER_TEXT } from '../lib/membership-refusal-texts.js';
import { RefusalError } from '../lib/refusal.js';
import {
  type AuthVars,
  assertEmailVerified,
  readAuthUser,
  requireAuth,
} from '../middleware/auth.js';
import { gatedRoutes } from '../middleware/gated-routes.js';
import { forbidden } from '../middleware/route-errors.js';
import { noQuery, zValidator } from '../middleware/zod-validator.js';
import { requireHeld, requiresOnParam, requiresSelf } from '../permissions/index.js';
import { sendInvitationEmail } from './invitation-email.js';
import { issueInvitationToken } from './invitation-token.js';
import { projectsPorts } from './ports.js';
import {
  accountIdByEmail,
  listPendingProjectInvitations,
  listProjectMembers,
  projectMemberRole,
  projectName,
} from './read.js';
import { refuse } from './refuse.js';
import {
  addProjectMemberIfAbsent,
  changeProjectMember,
  dropProjectMember,
  revokeProjectInvitation,
} from './service.js';

// Every project role is assignable (admin|member|viewer) — there is no
// project 'owner' anymore; the org tier carries ownership.
const inviteSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  role: z.enum(projectMemberRoles),
});

// Direct-add (no email-token round trip) — only for users who are ALREADY a
// member of the project's org; everyone else goes through the invite flow.
const directAddSchema = z.object({
  userId: z.uuid(),
  role: z.enum(projectMemberRoles),
});

// `grants` replaces the membership's grant list whole and is refused when it would drop a held grant
// unless `replace: true` (ISS-1953); `addGrants` / `removeGrants` change named grants and restate
// nothing. Every name is from `@forge/contracts/permissions:PROJECT_PERMISSIONS`.
// a key dropped in silence turned a grant asked "for a time" into a permanent one
const NOT_TAKEN = `this door takes role, grants, addGrants, removeGrants and replace, and no other field. A grant has no end here: nothing expires it or restores what a \`grants\` list replaced, so nothing was written. To lend a permission, send \`addGrants\` and, when the time is up, \`removeGrants\` with the same names.`;

const patchMemberSchema = z
  .strictObject(
    {
      role: z.enum(projectMemberRoles).optional(),
      grants: z.array(z.string()).optional(),
      addGrants: z.array(z.string()).optional(),
      removeGrants: z.array(z.string()).optional(),
      replace: z.boolean().optional(),
    },
    {
      error: (issue) =>
        issue.code === 'unrecognized_keys'
          ? `\`${issue.keys.join('\`, \`')}\`: ${NOT_TAKEN}`
          : undefined,
    },
  )
  .refine(
    (b) =>
      b.role !== undefined ||
      b.grants !== undefined ||
      b.addGrants !== undefined ||
      b.removeGrants !== undefined,
    { message: 'send role, grants, addGrants, removeGrants or a combination' },
  );

function grantRefusals(grants: readonly string[], field = 'grants') {
  return grants.flatMap((g, i) =>
    (PROJECT_PERMISSIONS as readonly string[]).includes(g)
      ? []
      : [
          {
            code: 'MEMBER_GRANT_UNKNOWN_PERMISSION',
            path: `/${field}/${i}`,
            detail: `"${g}" is not a project permission; a grant names permissions from: ${PROJECT_PERMISSIONS.join(', ')}.`,
          },
        ],
  );
}

type PatchBody = z.infer<typeof patchMemberSchema>;

/** Refuses a request whose grant fields contradict each other, by name; the unknown names first. */
function refuseGrantRequest(b: PatchBody): void {
  if (b.grants !== undefined && (b.addGrants !== undefined || b.removeGrants !== undefined)) {
    throw new RefusalError(
      [
        {
          code: 'PROJECT_MEMBER_GRANTS_WITH_DELTA',
          path: '/grants',
          detail:
            'send either `grants` (the whole list, replacing the held one) or `addGrants` / `removeGrants` (named changes), never both.',
        },
      ],
      'PROJECT_MEMBER_GRANTS_WITH_DELTA',
    );
  }
  if (b.replace !== undefined && b.grants === undefined) {
    throw new RefusalError(
      [
        {
          code: 'PROJECT_MEMBER_REPLACE_WITHOUT_GRANTS',
          path: '/replace',
          detail:
            '`replace` only confirms that a `grants` list may drop held grants; this request carries no `grants`. Drop `replace`, or send the list.',
        },
      ],
      'PROJECT_MEMBER_REPLACE_WITHOUT_GRANTS',
    );
  }
  const unknown = [
    ...grantRefusals(b.grants ?? []),
    ...grantRefusals(b.addGrants ?? [], 'addGrants'),
    ...grantRefusals(b.removeGrants ?? [], 'removeGrants'),
  ];
  if (unknown.length > 0) throw new RefusalError(unknown, 'MEMBER_GRANT_UNKNOWN_PERMISSION');
}

/** The grant list a request ends the member with, from the grants held now; null when it names none. */
function grantsResolver(b: PatchBody) {
  if (b.grants === undefined && b.addGrants === undefined && b.removeGrants === undefined)
    return undefined;
  return (held: string[]): ProjectPermission[] => {
    if (b.grants !== undefined) {
      const dropped = held.filter((g) => !b.grants?.includes(g));
      if (dropped.length > 0 && b.replace !== true) {
        throw new RefusalError(
          [
            {
              code: 'PROJECT_MEMBER_GRANTS_WOULD_DROP',
              path: '/grants',
              detail: `this \`grants\` list replaces the whole held list and would remove: ${dropped.join(', ')}. Nothing was written. Either list them too, use \`addGrants\` to add without restating the list (\`removeGrants\` to take one away), or send \`replace: true\` to drop them on purpose.`,
            },
          ],
          'PROJECT_MEMBER_GRANTS_WOULD_DROP',
        ).withDetails({ wouldRemove: dropped });
      }
      return b.grants as ProjectPermission[];
    }
    const removing = new Set(b.removeGrants ?? []);
    return [...held, ...(b.addGrants ?? [])].filter((g) => !removing.has(g)) as ProjectPermission[];
  };
}

const projectParamSchema = z.object({ projectId: z.uuid() });
const memberParamSchema = z.object({ projectId: z.uuid(), userId: z.uuid() });

// Revoke targets a pending invitation by email (query param, not path — avoids
// putting an `@`/`.`-laden email in the URL path).
const revokeInvitationQuerySchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
});

const notFound = (code = 'NOT_FOUND', message = 'not found') =>
  new HTTPException(404, { message, cause: { code } });

export const memberRoutes = gatedRoutes<{ Variables: AuthVars }>(
  requireAuth(),
  assertEmailVerified(),
);

memberRoutes.get(
  '/:projectId/members',
  zValidator('param', projectParamSchema),
  requiresOnParam('project.read', 'projectId'),
  noQuery,
  async (c) => {
    const { projectId } = c.req.valid('param');

    // `kind` and `displayName` are here because an agent account IS a project
    // member (ISS-932) and a reader that is only told its synthesized address
    // cannot name it (ISS-1137) — which is why the issue list's creator filter
    // offered every agent as a fake person for as long as it did.
    return c.json(await listProjectMembers(projectId));
  },
);

memberRoutes.get(
  '/:projectId/members/invitations',
  zValidator('param', projectParamSchema),
  requiresOnParam('members.admin', 'projectId'),
  noQuery,
  async (c) => {
    const { projectId } = c.req.valid('param');

    const rows = await listPendingProjectInvitations(projectId);

    // Never leak `token` (the accept secret / PK). Surface an `expired` flag so
    // the UI can hint at stale invites that are still cancellable.
    const now = Date.now();
    return c.json(rows.map((r) => ({ ...r, expired: new Date(r.expiresAt).getTime() < now })));
  },
);

memberRoutes.post(
  '/:projectId/members',
  zValidator('param', projectParamSchema),
  requiresOnParam('members.admin', 'projectId'),
  zValidator('json', directAddSchema),
  async (c) => {
    const { projectId } = c.req.valid('param');
    const { userId: targetUserId, role } = c.req.valid('json');
    const callerId = c.get('userId');
    const access = await loadProjectAccess(projectId, callerId);

    // Same-org guard: direct-add skips the email handshake, which is only
    // safe for someone the org has already vetted.
    const targetOrgRole = await loadOrgRole(access.orgId, targetUserId);
    if (!targetOrgRole) {
      throw refuse('NOT_ORG_MEMBER', NOT_ORG_MEMBER_TEXT, '/userId');
    }

    const inserted = await addProjectMemberIfAbsent(projectId, targetUserId, role);
    if (!inserted)
      throw refuse('ALREADY_MEMBER', 'this user is already a member of the project', '/userId');

    const target = await readAuthUser(targetUserId);
    return c.json(
      {
        userId: inserted.userId,
        projectId: inserted.projectId,
        role: inserted.role,
        createdAt: inserted.createdAt,
        email: target?.email ?? null,
      },
      201,
    );
  },
);

memberRoutes.post(
  '/:projectId/members/invite',
  zValidator('param', projectParamSchema),
  requiresOnParam('members.admin', 'projectId'),
  zValidator('json', inviteSchema),
  async (c) => {
    const { projectId } = c.req.valid('param');
    const { email, role } = c.req.valid('json') as {
      email: string;
      role: (typeof projectMemberRoles)[number];
    };
    const inviterId = c.get('userId');

    const name = await projectName(projectId);
    if (name === null) throw notFound('NOT_FOUND', 'project not found');
    const project = { name };

    const inviter = await readAuthUser(inviterId);
    if (!inviter) throw forbidden('inviter not found');

    const existingUserId = await accountIdByEmail(email);

    if (existingUserId) {
      if ((await projectMemberRole(projectId, existingUserId)) !== null) {
        throw refuse(
          'ALREADY_MEMBER',
          'a user with this email is already a member of the project',
          '/email',
        );
      }
    }

    refuseUnmailable(env, refuse);
    const { token, ref, expiresAt } = await issueInvitationToken({
      projectId,
      inviterId,
      email,
      role,
    });

    await mailInvitation({
      email,
      send: () =>
        sendInvitationEmail(email, {
          projectName: project.name,
          inviterEmail: inviter.email,
          token,
        }),
      withdraw: () => revokeProjectInvitation(projectId, email),
      refuse,
    });

    // ISS-597: notify registered invitees in-app so they see the invite
    // in the bell without needing the email. Unregistered users (no userId
    // FK) get email only — the pending list surfaces the invite once they sign up.
    // ISS-1188: the notice names its invitation, so it counts only while that one is pending.
    if (existingUserId) {
      try {
        await projectsPorts().notifyInvitee({
          userId: existingUserId,
          projectId,
          title: `${inviter.email} invited you to ${project.name} as ${role}`,
          invitationRef: ref,
        });
      } catch (notifyErr) {
        logger.error({ err: notifyErr, projectId, email }, 'failed to emit invitation_received');
      }
    }

    const body: { expiresAt: Date; token?: string } = { expiresAt };
    if (env.SMTP_DEBUG || env.NODE_ENV === 'test') {
      body.token = token;
    }
    return c.json(body, 201);
  },
);

memberRoutes.patch(
  '/:projectId/members/:userId',
  zValidator('param', memberParamSchema),
  requiresOnParam('members.admin', 'projectId'),
  zValidator('json', patchMemberSchema),
  async (c) => {
    const { projectId, userId: targetUserId } = c.req.valid('param');
    const body = c.req.valid('json');

    refuseGrantRequest(body);

    if ((await projectMemberRole(projectId, targetUserId)) === null)
      throw notFound('NOT_FOUND', 'membership not found');

    const changed = await changeProjectMember(projectId, targetUserId, {
      role: body.role,
      resolveGrants: grantsResolver(body),
    });
    if (!changed) throw notFound('NOT_FOUND', 'membership not found');

    return c.json({ ...changed.row, added: changed.added, removed: changed.removed });
  },
);

memberRoutes.delete(
  '/:projectId/members/invitations',
  zValidator('param', projectParamSchema),
  requiresOnParam('members.admin', 'projectId'),
  zValidator('query', revokeInvitationQuerySchema),
  async (c) => {
    const { projectId } = c.req.valid('param');
    const { email } = c.req.valid('query');

    if (!(await revokeProjectInvitation(projectId, email)))
      throw notFound('INVITATION_NOT_FOUND', 'pending invitation not found');

    return c.body(null, 204);
  },
);

memberRoutes.delete(
  '/:projectId/members/:userId',
  zValidator('param', memberParamSchema),
  requiresSelf(
    'the caller leaving the project; removing another member needs members.admin, a per-row rule the handler reads',
  ),
  async (c) => {
    const { projectId, userId: targetUserId } = c.req.valid('param');
    const callerId = c.get('userId');

    // a per-row rule the route's `self` declaration names: removing another member needs members.admin
    const selfLeave = targetUserId === callerId;
    if (!selfLeave) {
      requireHeld(await loadProjectAccess(projectId, callerId), 'members.admin');
    }

    if ((await projectMemberRole(projectId, targetUserId)) === null)
      throw notFound('NOT_FOUND', 'membership not found');

    await dropProjectMember(projectId, targetUserId);

    return c.body(null, 204);
  },
);
