// An approved value goes where it is used through Forge (ISS-2321 c17): another project's copy under the
// approver's own grant there, and the place act handed to that project's master, never the value.

import { SELF_JOB } from '@forge/contracts/project-config';
import type { VariableProposalView } from '@forge/contracts/variables';
import { and, eq, or } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { projects } from '../db/schema.js';
import { projectVariableProposals } from '../db/schema-project-variables.js';
import { webBaseUrl } from '../lib/web-base-url.js';
import { projectConfigPorts } from './ports.js';
import { writeRefusals } from './variables-rules.js';
import {
  callerOf,
  declaredEnvironments,
  refuse,
  requireWriter,
  setIn,
  throwAll,
} from './variables-service.js';
import type { ProposalRow } from './variables-store.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function placeProjectOf(projectId: string, ref: string | undefined): Promise<string> {
  if (ref === undefined) return projectId;
  const [own] = await db
    .select({ orgId: projects.orgId })
    .from(projects)
    .where(eq(projects.id, projectId));
  const [found] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        UUID.test(ref) ? or(eq(projects.id, ref), eq(projects.slug, ref)) : eq(projects.slug, ref),
        own?.orgId ? eq(projects.orgId, own.orgId) : undefined,
      ),
    );
  if (!found) {
    throw refuse(
      'VARIABLE_PLACE_PROJECT_UNKNOWN',
      `place.project names \`${ref}\`, which is no project of this organization; name the project that uses the value by its slug, or leave it out for this one. Nothing was proposed.`,
      '/place/project',
    );
  }
  return found.id;
}

export async function copyToPlace(
  tx: Tx,
  proposal: ProposalRow,
  userId: string,
  value: string,
): Promise<void> {
  const target = proposal.placeProjectId;
  if (!target || target === proposal.projectId) return;
  const caller = await callerOf(target, userId);
  await requireWriter(caller, `placing ${proposal.key} on the project that uses it`);
  const input = {
    key: proposal.key,
    environment: null,
    type: 'secret' as const,
    protected: false,
    value,
  };
  throwAll(writeRefusals(input, await declaredEnvironments(target)));
  await setIn(tx, target, caller, input, {
    create: 'approved',
    update: 'approved',
    detail: { proposal: proposal.id, placedFrom: proposal.projectId, where: proposal.placeWhere },
  });
}

export async function handPlace(
  proposal: ProposalRow,
  actor: { userId: string; agency: 'human' | 'agent' },
): Promise<{ row: ProposalRow; refused?: string }> {
  if (!proposal.placeProjectId || !proposal.placeWhere) return { row: proposal };
  const target = proposal.placeProjectId;
  const handed = await projectConfigPorts().handPlaceAct({
    projectId: target,
    actor,
    title: `Place ${proposal.key} into ${proposal.placeWhere}`,
    where: proposal.placeWhere,
    body: [
      `A person approved ${proposal.key}; place it into ${proposal.placeWhere}.`,
      `Read it as this project's master from GET /api/jobs/${SELF_JOB}/variables/<environment>?key=${proposal.key}, and set it there through the app's own door. No person copies it, and it is never written in chat.`,
      'Where the app has no door to set it, say which capability is missing on this item.',
    ].join('\n'),
    signalKey: `variable-place:${proposal.id}`,
  });
  if (!handed.ok) {
    return {
      row: proposal,
      refused: `${proposal.key} is approved, and handing its placing to the project that uses it was refused: ${handed.detail}`,
    };
  }
  const [row] = await db
    .update(projectVariableProposals)
    .set({ placeHandedAs: handed.key })
    .where(eq(projectVariableProposals.id, proposal.id))
    .returning();
  return { row: row ?? proposal };
}

export async function slugOf(projectId: string): Promise<string | null> {
  const [row] = await db
    .select({ slug: projects.slug })
    .from(projects)
    .where(eq(projects.id, projectId));
  return row?.slug ?? null;
}

export function placeView(
  p: ProposalRow,
  slug: string | null,
): Pick<VariableProposalView, 'place' | 'approveUrl'> {
  const base = webBaseUrl();
  return {
    place:
      p.placeProjectId && p.placeWhere
        ? { projectId: p.placeProjectId, where: p.placeWhere, handedAs: p.placeHandedAs }
        : null,
    approveUrl:
      base && slug ? `${base}/projects/${slug}/settings?tab=variables#proposal-${p.id}` : null,
  };
}
