// ISS-2374: what the list's caller may write, as `variables-service.ts:requireWriter` decides it.

import { parseSecretRef } from '@forge/contracts/project-config';
import { ENV_MANAGE } from '@forge/contracts/variables';
import { RefusalError } from '../lib/refusal.js';
import {
  actsAsMaster,
  holderNames,
  holds,
  masterActRefusal,
  permissionRefusal,
} from '../permissions/index.js';
import { readGateProfile } from './gates.js';
import { recordAgentAct, tierDecisionOf } from './tiers.js';
import type { Caller, WriteTarget } from './variables-service.js';

type Reach = 'write' | 'propose' | 'none';

export interface CallerWrites {
  as: 'env.manage' | 'master' | null;
  door: string;
  environments: { environment: string | null; secret: Reach; plain: Reach }[];
  lacks: { permission: typeof ENV_MANAGE; detail: string } | null;
}

const listed = (names: readonly (string | null)[]) =>
  names.map((n) => (n === null ? 'every environment' : `\`${n}\``)).join(', ');

export async function callerWrites(
  caller: Caller,
  declared: readonly string[],
): Promise<{ writes: CallerWrites; says: string }> {
  const projectId = caller.access.projectId;
  const door = `POST /api/projects/${projectId}/variables`;
  const proposals = `POST /api/projects/${projectId}/variables/proposals`;
  const scopes = [...declared, null];
  if (holds(caller.access, ENV_MANAGE)) {
    const environments = scopes.map((environment) => ({
      environment,
      secret: 'write' as const,
      plain: 'write' as const,
    }));
    return {
      writes: { as: 'env.manage', door, environments, lacks: null },
      says: `You hold ${ENV_MANAGE}: you write any value, secret, file or plain, on ${listed(scopes)} at ${door}.`,
    };
  }
  const profile = await readGateProfile(projectId);
  const ask = { agency: caller.agency, profile } as const;
  if (caller.agency === 'agent' && actsAsMaster(caller.access, ask)) {
    const environments = await Promise.all(
      scopes.map(async (environment) => {
        const { reach } = await tierDecisionOf(
          projectId,
          { kind: 'environment', name: environment },
          'configure',
        );
        const plain: Reach =
          reach === 'allow' ? 'write' : reach === 'approval' ? 'propose' : 'none';
        return { environment, secret: 'write' as const, plain };
      }),
    );
    const byPlain = (r: Reach) =>
      environments.filter((e) => e.plain === r).map((e) => e.environment);
    const plainSaid = [
      byPlain('write').length > 0 ? `write on ${listed(byPlain('write'))}` : '',
      byPlain('propose').length > 0
        ? `propose at ${proposals} on ${listed(byPlain('propose'))}`
        : '',
      byPlain('none').length > 0 ? `may not change on ${listed(byPlain('none'))}` : '',
    ].filter(Boolean);
    return {
      writes: { as: 'master', door, environments, lacks: null },
      says: `You are this project's master outside strict: you write a secret or file value on ${listed(scopes)} at ${door}, naming the issue that needs it, with no grant to ask for; a plain value you ${plainSaid.join('; ')}.`,
    };
  }
  const plain: Reach = holds(caller.access, 'project.write') ? 'propose' : 'none';
  const refusal = masterActRefusal(
    caller.access,
    ENV_MANAGE,
    ask,
    'writing a secret or file value',
  );
  const detail = `${refusal?.detail ?? `writing a secret or file value needs ${ENV_MANAGE}.`} A project admin grants it on your membership.`;
  return {
    writes: {
      as: null,
      door,
      environments: scopes.map((environment) => ({ environment, secret: 'none', plain })),
      lacks: { permission: ENV_MANAGE, detail },
    },
    says: `You cannot write a secret or file value here: ${detail}${plain === 'propose' ? ` A plain change you propose at ${proposals}.` : ''}`,
  };
}

/** A sensitive write without the right: who holds it, and the call they make (REQ-146 BC-2). */
export async function refuseSensitiveWriter(caller: Caller, act: string): Promise<void> {
  const denied = permissionRefusal(caller.access, ENV_MANAGE, act);
  if (!denied) return;
  const projectId = caller.access.projectId;
  const names = await holderNames(ENV_MANAGE, projectId);
  const who =
    names.length > 0
      ? `${ENV_MANAGE} is held here by ${names.join(', ')}`
      : `nobody on this project holds ${ENV_MANAGE} yet; an org owner or admin grants it`;
  const detail = `${denied.detail} ${who}. A holder, person or agent, makes this same write directly, with no approval: POST /api/projects/${projectId}/variables { key, value, environment, secret: true, protected } adds it, PUT or DELETE /api/projects/${projectId}/variables/<variable> changes it. Nothing was written.`;
  throw new RefusalError([{ ...denied, detail }], denied.code);
}

export async function recordWriter(caller: Caller, act: string, target?: WriteTarget) {
  if (!target || 'absent' in target) return;
  const named = target.key !== undefined && parseSecretRef(target.key) !== null;
  await recordAgentAct({
    projectId: caller.access.projectId,
    agency: caller.agency,
    userId: caller.userId,
    resource: { kind: 'environment', name: target.environment },
    act: 'configure',
    door: `variables: ${act}`,
    detail: {
      ...(target.key !== undefined ? { [named ? 'ref' : 'key']: target.key } : {}),
      sensitive: target.sensitive,
    },
  });
}
