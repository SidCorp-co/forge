// A production read proposed for a binding and decided by a project admin (ISS-2095 c64): held until
// approved, then written into that binding's grant, the one place a declared read is read from.

import {
  type SupportReadDecisionRequest,
  type SupportReadProposalRequest,
  supportGrantsSchema,
  supportReadDecisionSchema,
  supportReadProposalSchema,
} from '@forge/contracts/support';
import { and, desc, eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db/client.js';
import { supportReadProposals } from '../db/schema.js';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { amendBindingConfig } from '../project-config/index.js';
import { DEFAULT_GRANT } from './grants.js';
import { no, type Outcome } from './outcome.js';
import { readBindingsOf } from './read-way-on.js';

type Proposal = typeof supportReadProposals.$inferSelect;
type Bound = Awaited<ReturnType<typeof readBindingsOf>>[number];
type No = Extract<Outcome<never>, { ok: false }>;
const nope = (...args: Parameters<typeof no>) => no(...args) as No;

/** The binding's grant with `read` added and `ops_reads` granted, or the refusal saying why not. */
function grantWith(bound: Bound, read: Proposal['read']) {
  const held = bound.config[bound.block]?.grants ?? DEFAULT_GRANT;
  if (held.reads?.some((r) => r.name === read.name)) {
    return nope(
      'SUPPORT_READ_DECLARED',
      '/read/name',
      `binding ${bound.id} already declares a read ${read.name}`,
    );
  }
  const grants = supportGrantsSchema.safeParse({
    ...held,
    abilities: [...new Set([...held.abilities, 'ops_reads' as const])],
    reads: [...(held.reads ?? []), read],
  });
  if (!grants.success) {
    return nope(
      'SUPPORT_READ_PROPOSAL_BINDING',
      '/read',
      `binding ${bound.id} cannot take this read: ${grants.error.issues.map((i) => i.message).join('; ')}`,
    );
  }
  return { ok: true as const, value: grants.data };
}

async function boundOf(projectId: string, bindingId?: string): Promise<Outcome<Bound>> {
  const all = await readBindingsOf(projectId);
  const found = bindingId ? all.find((b) => b.id === bindingId) : all.length === 1 ? all[0] : null;
  if (found) return { ok: true, value: found };
  return nope(
    'SUPPORT_READ_PROPOSAL_BINDING',
    '/bindingId',
    `name the binding of this project that is to declare the read: it has ${all.map((b) => b.id).join(', ') || 'no chat binding that can'}. Nothing was proposed.`,
  );
}

async function propose(
  projectId: string,
  userId: string,
  req: SupportReadProposalRequest,
): Promise<Outcome<Proposal>> {
  const bound = await boundOf(projectId, req.bindingId);
  if (!bound.ok) return bound;
  const fits = grantWith(bound.value, req.read);
  if (!fits.ok) return fits;
  const [row] = await db
    .insert(supportReadProposals)
    .values({
      projectId,
      bindingId: bound.value.id,
      read: req.read,
      reason: req.reason,
      proposedBy: userId,
    })
    .returning();
  return { ok: true, value: row as Proposal };
}

async function decide(
  projectId: string,
  userId: string,
  id: string,
  req: SupportReadDecisionRequest,
): Promise<Outcome<Proposal>> {
  const mine = and(eq(supportReadProposals.id, id), eq(supportReadProposals.projectId, projectId));
  const [held] = await db.select().from(supportReadProposals).where(mine);
  if (!held) {
    return nope('SUPPORT_READ_PROPOSAL_NOT_FOUND', '/proposal', `this project holds no ${id}`);
  }
  const decided = () =>
    nope('SUPPORT_READ_PROPOSAL_DECIDED', '/proposal', `proposal ${id} was already decided`);
  if (held.status !== 'proposed') return decided();
  if (req.decision === 'approve') {
    const bound = await boundOf(projectId, held.bindingId);
    if (!bound.ok) return bound;
    const fits = grantWith(bound.value, held.read);
    if (!fits.ok) return fits;
    const block = bound.value.block;
    await amendBindingConfig(held.bindingId, (config) => {
      const now = grantWith({ ...bound.value, config }, held.read);
      return now.ok
        ? { ...config, [block]: { ...(config[block] as object), grants: now.value } }
        : null;
    });
  }
  const [row] = await db
    .update(supportReadProposals)
    .set({
      status: req.decision === 'approve' ? 'approved' : 'rejected',
      decidedBy: userId,
      decisionReason: req.reason,
      decidedAt: new Date(),
    })
    .where(and(mine, eq(supportReadProposals.status, 'proposed')))
    .returning();
  return row ? { ok: true, value: row } : decided();
}

const projectParam = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: a project uuid'),
);
const proposalParam = zValidator(
  'param',
  z.object({ id: z.uuid(), proposal: z.uuid() }),
  invalid('invalid path: a project uuid and a proposal uuid'),
);

export function mountReadProposalRoutes(routes: Hono<{ Variables: AuthVars }>): void {
  routes.get(
    '/:id/support/read-proposals',
    projectParam,
    requiresOnParam('project.write', 'id'),
    noQuery,
    async (c) => {
      const proposals = await db
        .select()
        .from(supportReadProposals)
        .where(eq(supportReadProposals.projectId, c.req.valid('param').id))
        .orderBy(desc(supportReadProposals.createdAt))
        .limit(100);
      return c.json({ proposals });
    },
  );
  routes.post(
    '/:id/support/read-proposals',
    projectParam,
    requiresOnParam('project.write', 'id'),
    noQuery,
    strictBody(
      supportReadProposalSchema,
      '{ bindingId?, read: { name, summary, argv, params?, timeoutMs?, secrets? }, reason }',
    ),
    async (c) => {
      const out = await propose(c.req.valid('param').id, c.get('userId'), c.req.valid('json'));
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json({ proposal: out.value }, 201);
    },
  );
  routes.post(
    '/:id/support/read-proposals/:proposal/decision',
    proposalParam,
    requiresOnParam('project.admin', 'id'),
    noQuery,
    strictBody(supportReadDecisionSchema, '{ decision: approve | reject, reason }'),
    async (c) => {
      const { id, proposal } = c.req.valid('param');
      const out = await decide(id, c.get('userId'), proposal, c.req.valid('json'));
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json({ proposal: out.value });
    },
  );
}
