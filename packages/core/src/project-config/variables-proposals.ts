// Changes agents propose to a project's environment variables (REQ-80 BC-6): held against the issue
// that needs them, the proposed value in the one store and shown only by fingerprint, taking effect
// only when a person holding env.manage approves, and judged again then as a direct write.

import { randomUUID } from 'node:crypto';
import type {
  DecideVariableProposalRequest,
  ProposeVariableRequest,
  VariableProposalDecisionView,
  VariableProposalView,
  VariableType,
} from '@forge/contracts/variables';
import { db, type Tx } from '../db/client.js';
import { encryptSecret, fingerprintSecret } from '../integrations/index.js';
import { requireDeclaredOn } from '../permissions/index.js';
import { anchorOf } from './variables-issue.js';
import { copyToPlace, handPlace, placeProjectOf, placeView, slugOf } from './variables-place.js';
import { revealVariable } from './variables-read.js';
import { type DeclaredEnvironment, proposedProtection, writeRefusals } from './variables-rules.js';
import {
  type Caller,
  callerOf,
  declaredEnvironments,
  decrypted,
  eventOf,
  refuse,
  requireVault,
  requireWriter,
  setIn,
  throwAll,
} from './variables-service.js';
import {
  closeProposal,
  deleteVariable,
  dropValue,
  insertEvents,
  insertProposal,
  listProposals,
  type ProposalRow,
  proposalById,
  putValue,
  valueNameOf,
  valuesOf,
  variableAt,
} from './variables-store.js';

function proposalView(p: ProposalRow, slug: string | null): VariableProposalView {
  return {
    id: p.id,
    issueId: p.issueId,
    asked: p.askedKind && p.askedRef ? { kind: p.askedKind, id: p.askedRef, by: p.askedBy } : null,
    act: p.act,
    key: p.key,
    environment: p.environment,
    type: p.type,
    protected: p.protected,
    fingerprint: p.fingerprint,
    status: p.status,
    reason: p.reason,
    proposedBy: p.proposedBy,
    decidedBy: p.decidedBy,
    decisionReason: p.decisionReason,
    createdAt: p.createdAt.toISOString(),
    decidedAt: p.decidedAt?.toISOString() ?? null,
    ...placeView(p, slug),
  };
}

/** `POST /api/projects/:id/variables/proposals`: a change an issue needs, held until decided (BC-6). */
export async function proposeVariable(
  projectId: string,
  userId: string,
  req: ProposeVariableRequest,
) {
  const caller = await callerOf(projectId, userId);
  await requireDeclaredOn(projectId, userId, 'project.write', 'proposing a variable change');
  if (req.act === 'set' && (req.value === undefined || req.type === undefined)) {
    throw refuse(
      'VARIABLE_PROPOSAL_SHAPE',
      'a proposal to set a variable carries its value and its type.',
      '/value',
    );
  }
  if (req.act === 'delete' && req.value !== undefined) {
    throw refuse(
      'VARIABLE_PROPOSAL_SHAPE',
      'a proposal to delete a variable carries no value.',
      '/value',
    );
  }
  if (req.act === 'request' && (req.value !== undefined || req.type !== undefined)) {
    throw refuse(
      'VARIABLE_PROPOSAL_SHAPE',
      'a request names a credential you need and holds no value for: it carries no value and no type, the person granting it gives both. To offer a value you hold, propose act `set`.',
      '/value',
    );
  }
  if (req.value !== undefined) requireVault();
  const { issueId, asked } = await anchorOf(projectId, req);
  const placeProjectId = req.place ? await placeProjectOf(projectId, req.place.project) : null;
  const environments = req.act !== 'delete' ? await declaredEnvironments(projectId) : [];
  const row = await db.transaction(async (tx) => {
    const held = await variableAt(tx, projectId, req.key, req.environment);
    if (req.act === 'delete' && !held) {
      throw refuse(
        'VARIABLE_NOT_FOUND',
        `this project holds no ${req.key} scoped to ${req.environment ?? 'every environment'}, so there is nothing to delete.`,
        '/key',
      );
    }
    if (req.act === 'request') {
      throwAll(
        writeRefusals(
          {
            key: req.key,
            environment: req.environment,
            type: 'plain',
            protected: false,
            value: undefined,
          },
          environments,
        ).filter((r) => r.path === '/environment'),
      );
    }
    if (req.act === 'request' && held) {
      throw refuse(
        'VARIABLE_EXISTS',
        `this project already holds ${req.key} scoped to ${req.environment ?? 'every environment'}; nothing to request. A run reads it from its variables door.`,
        '/key',
      );
    }
    // a set left without `protected` keeps the held variable's; asking it off is refused (BC-12)
    const protection = req.act === 'set' ? proposedProtection(req.protected, held) : null;
    if (protection) {
      throwAll([
        ...protection.refusals,
        ...writeRefusals(
          {
            key: req.key,
            environment: req.environment,
            type: req.type as VariableType,
            protected: protection.protected,
            value: req.value,
          },
          environments,
        ),
      ]);
    }
    const id = randomUUID();
    const secretName = req.value === undefined ? null : valueNameOf('p', id);
    if (secretName && req.value !== undefined) {
      await putValue(tx, projectId, secretName, encryptSecret(req.value));
    }
    const fingerprint = req.value === undefined ? null : fingerprintSecret(projectId, req.value);
    const proposal = await insertProposal(tx, {
      id,
      projectId,
      issueId,
      askedKind: asked?.kind ?? null,
      askedRef: asked?.id ?? null,
      askedBy: asked?.by ?? null,
      act: req.act,
      key: req.key,
      environment: req.environment,
      type: req.act === 'set' ? (req.type ?? null) : null,
      protected: protection?.protected ?? null,
      secretName,
      fingerprint,
      reason: req.reason,
      proposedBy: userId,
      placeProjectId,
      placeWhere: req.place?.where ?? null,
    });
    await insertEvents(tx, [
      eventOf(caller, proposal, 'proposed', {
        newFingerprint: fingerprint,
        detail: {
          proposal: id,
          issue: issueId,
          ...(asked ? { asked: { kind: asked.kind, id: asked.id } } : {}),
          proposedAct: req.act,
          ...(req.place ? { place: { project: placeProjectId, where: req.place.where } } : {}),
        },
      }),
    ]);
    return proposal;
  });
  return proposalView(row, await slugOf(projectId));
}

export async function readVariableProposals(projectId: string, userId: string) {
  await requireDeclaredOn(projectId, userId, 'project.read', 'reading variable proposals');
  const slug = await slugOf(projectId);
  return { proposals: (await listProposals(projectId)).map((p) => proposalView(p, slug)) };
}

/** `POST /api/projects/:id/variables/proposals/:proposal/decision` (BC-6); the asker approving reads the value back through the reveal door. */
export async function decideVariableProposal(
  projectId: string,
  userId: string,
  id: string,
  req: DecideVariableProposalRequest,
  from: string,
): Promise<VariableProposalDecisionView> {
  const caller = await callerOf(projectId, userId);
  await requireWriter(caller, 'deciding a variable proposal');
  const reason = req.reason ? req.reason : null;
  const environments = await declaredEnvironments(projectId);
  const { row, placed } = await db.transaction(async (tx) => {
    const proposal = await proposalById(tx, projectId, id);
    if (!proposal)
      throw refuse('VARIABLE_PROPOSAL_NOT_FOUND', `this project holds no variable proposal ${id}.`);
    if (proposal.status !== 'proposed') {
      throw refuse(
        'VARIABLE_PROPOSAL_DECIDED',
        `proposal ${id} was already ${proposal.status}${proposal.decisionReason ? `: ${proposal.decisionReason}` : ''}.`,
      );
    }
    const detail = {
      proposal: id,
      issue: proposal.issueId,
      proposedBy: proposal.proposedBy,
      reason,
    };
    let placed: string | null = null;
    if (proposal.act === 'request' && req.decision === 'approve') {
      placed = await grantIn(tx, projectId, caller, proposal, environments, detail, req);
      if (req.value !== undefined) await copyToPlace(tx, proposal, userId, req.value);
    } else if (req.decision === 'approve') {
      if (req.value !== undefined || req.type !== undefined) {
        throw refuse(
          'VARIABLE_PROPOSAL_SHAPE',
          `proposal ${id} is a ${proposal.act}, whose value was proposed with it: only approving a request carries a value.`,
          '/value',
        );
      }
      placed = await approveIn(tx, projectId, caller, proposal, environments, detail, userId);
    }
    if (req.decision === 'reject') {
      await insertEvents(tx, [
        eventOf(caller, proposal, 'rejected', { newFingerprint: proposal.fingerprint, detail }),
      ]);
    }
    if (proposal.secretName) await dropValue(tx, projectId, proposal.secretName);
    const row = await closeProposal(tx, id, {
      status: req.decision === 'approve' ? 'approved' : 'rejected',
      decidedBy: userId,
      reason,
    });
    return { row, placed };
  });
  const slug = await slugOf(projectId);
  if (placed && row.placeProjectId) {
    const handed = await handPlace(row, { userId, agency: caller.agency });
    return {
      ...proposalView(handed.row, slug),
      ...(handed.refused ? { placeRefused: handed.refused } : {}),
    };
  }
  const view = proposalView(row, slug);
  if (!placed || row.askedBy !== userId || caller.agency !== 'human') return view;
  const {
    id: variableId,
    key,
    environment,
    value,
  } = await revealVariable(projectId, userId, placed, from);
  return { ...view, revealed: { id: variableId, key, environment, value } };
}

/** Approving a request is the grant: the approver gives the value, recorded as an approval of the request (ISS-1635). */
async function grantIn(
  tx: Tx,
  projectId: string,
  caller: Caller,
  proposal: ProposalRow,
  environments: readonly DeclaredEnvironment[],
  detail: Record<string, unknown>,
  req: DecideVariableProposalRequest,
): Promise<string> {
  if (req.value === undefined || req.type === undefined) {
    throw refuse(
      'VARIABLE_PROPOSAL_SHAPE',
      `proposal ${proposal.id} requests ${proposal.key}: granting it carries the value and its type; to refuse it, reject.`,
      '/value',
    );
  }
  requireVault();
  const held = await variableAt(tx, projectId, proposal.key, proposal.environment);
  if (held) {
    throw refuse(
      'VARIABLE_EXISTS',
      `${proposal.key} is held now at that scope; reject the request, a run reads it.`,
      '/decision',
    );
  }
  const tier = environments.find((e) => e.name === proposal.environment)?.tier;
  const input = {
    key: proposal.key,
    environment: proposal.environment,
    type: req.type,
    protected: tier === 'production',
    value: req.value,
  };
  throwAll(writeRefusals(input, environments));
  const placed = await setIn(tx, projectId, caller, input, {
    create: 'approved',
    update: 'approved',
    detail: { ...detail, proposedAct: 'request' },
  });
  return placed.id;
}

async function approveIn(
  tx: Tx,
  projectId: string,
  caller: Caller,
  proposal: ProposalRow,
  environments: readonly DeclaredEnvironment[],
  detail: Record<string, unknown>,
  userId: string,
): Promise<string | null> {
  if (proposal.act === 'delete') {
    const held = await variableAt(tx, projectId, proposal.key, proposal.environment);
    if (!held) {
      throw refuse(
        'VARIABLE_NOT_FOUND',
        `${proposal.key} is no longer held at that scope; reject the proposal.`,
      );
    }
    await deleteVariable(tx, held);
    await insertEvents(tx, [
      eventOf(caller, held, 'approved', {
        variableId: held.id,
        oldFingerprint: held.fingerprint,
        detail: { ...detail, proposedAct: 'delete' },
      }),
    ]);
    return null;
  }
  requireVault();
  const enc = proposal.secretName
    ? (await valuesOf(projectId, [proposal.secretName], tx)).get(proposal.secretName)
    : undefined;
  const value = decrypted(proposal, enc);
  // protected since it was proposed, it stays so: no proposal turns protection off (BC-12)
  const held = await variableAt(tx, projectId, proposal.key, proposal.environment);
  if (held?.protected && proposal.protected === false) {
    throw refuse(
      'VARIABLE_PROPOSAL_UNPROTECTS',
      `${proposal.key} is protected now, and approving this proposal would turn its protection off, which no proposal does; reject it.`,
      '/decision',
    );
  }
  const input = {
    key: proposal.key,
    environment: proposal.environment,
    type: proposal.type ?? 'plain',
    protected: proposal.protected ?? false,
    value,
  };
  // the project document may have changed since the proposal: it is judged again as a direct write
  throwAll(writeRefusals(input, environments));
  const placed = await setIn(tx, projectId, caller, input, {
    create: 'approved',
    update: 'approved',
    detail: { ...detail, proposedAct: 'set' },
  });
  await copyToPlace(tx, proposal, userId, value);
  return placed.id;
}
