// The acts a room's standing delegation opens (ISS-1784, REQ-128 BC-1): admit an issue to the
// backlog (`dispatch`), mark its work merged (`land`), cut a release (`release_cut`) and deploy a
// non-production binding (`deploy`). Each is `keep_moving`'s, each runs ONE existing door's own
// service (the issue move's kernel guards, the merge mark, the release cut, the Coolify dispatch),
// never a write path of its own, and each is checked in this order, refusing by name at the first miss:
//   1. the room's binding carries a delegation naming the act, unexpired, the room team-only
//      (`room-delegation.ts:delegationHeld`, read from the binding at THIS act, so a revoked binding
//      or a room that gained outsiders refuses the next one);
//   2. the project is the room's own (a delegation is a grant on the binding's project);
//   3. the member message that asked was handed to this turn;
//   4. the act does not reach production, directly or through a release's deploy: production keeps
//      its release decider's go and a project admin's confirm, which no delegation lends;
//   5. the door's own checks, passed on by their own names.
// Each made act is written on its issue beside the delegation's note and the member's message.

import type { RoomDelegationAct } from '@forge/contracts/support';
import { currentPatScope } from '../credentials/pat-scope.js';
import { listActiveDeployBindingsForProvider } from '../integrations/index.js';
import {
  applyMergeMarker,
  listIssues,
  settleReleaseOnMark,
  transitionIssueStatus,
} from '../issues/index.js';
import { isRefusal } from '../lib/refusal.js';
import { productionSitesOf, readProjectDocument } from '../project-config/index.js';
import {
  bindingReachesProduction,
  createReleaseBatch,
  dispatchCoolifyDeployDirect,
} from '../release-batch/index.js';
import { memberMessage } from './channel-store.js';
import { writerOfHandedMessage } from './delivery.js';
import type { OpsOutcome } from './ops-types.js';
import { no } from './outcome.js';
import { delegationHeld, recordUnderDelegation } from './room-delegation.js';
import type { RoomRow } from './store.js';

/** The delegation act each `keep_moving` `do` is made under. */
export const DELEGATED_ACT_OF = {
  dispatch: 'dispatch',
  land: 'land',
  release_cut: 'release_cut',
  deploy: 'deploy',
} as const satisfies Record<string, RoomDelegationAct>;
export type DelegatedDo = keyof typeof DELEGATED_ACT_OF;

export interface DelegatedInput {
  do: DelegatedDo;
  thread: string;
  message?: string | undefined;
  issue?: string | undefined;
  issues?: string[] | undefined;
  target?: string | undefined;
  commit?: string | undefined;
}

/** What the agent is told once the act was made, so the room hears the state and not the hand. */
const MADE = 'Say what was done and where it stands, once, in your own words.';

const refused = (detail: string, code: 'SUPPORT_DELEGATION_PRODUCTION' | 'OPS_ISSUE_UNKNOWN') =>
  no<never>(code, code === 'OPS_ISSUE_UNKNOWN' ? '/issue' : '/act', detail);

/**
 * Why a release cut by delegation could reach production with no person's confirm, or null where it
 * cannot: every production site of the project's document must deploy `on-request` through a binding,
 * which parks the release's production deploy on a project admin's confirm. A site that deploys on
 * land, by its provider, or outside Forge has no such gate, so a cut would be a production deploy.
 * A document that cannot be read is read as reaching production.
 */
export async function releaseReachesProductionReason(projectId: string): Promise<string | null> {
  let sites: ReturnType<typeof productionSitesOf>;
  try {
    const held = await readProjectDocument(projectId);
    sites = held ? productionSitesOf(held.document) : [];
  } catch {
    return "the project document could not be read, so whether the release's deploy reaches production is unknown";
  }
  const open = sites.filter((s) => s.binding === null || s.trigger !== 'on-request');
  if (open.length === 0) return null;
  return `production site ${open.map((s) => s.name).join(', ')} deploys ${
    open.some((s) => s.binding === null) ? 'outside Forge' : 'without a person confirming it'
  } (a trigger other than on-request), so a release of it would reach production under no confirm`;
}

export async function issueOf(projectId: string, key: string) {
  const listed = await listIssues(
    projectId,
    { key },
    { sort: 'updatedAt:desc', limit: 1, offset: 0 },
  );
  if (!listed.ok) {
    return refused(`${listed.message.replace(/\.?$/, '.')} Nothing was done`, 'OPS_ISSUE_UNKNOWN');
  }
  const row = listed.rows[0];
  if (!row)
    return refused(`this project holds no issue ${key}. Nothing was done`, 'OPS_ISSUE_UNKNOWN');
  return { ok: true as const, value: row };
}

/** A door's thrown refusal, passed on whole under its own code. */
async function doorsAnswer<T>(fn: () => Promise<OpsOutcome<T>>): Promise<OpsOutcome<T>> {
  try {
    return await fn();
  } catch (err) {
    if (isRefusal(err)) return { ok: false, refusals: [...err.refusals] };
    throw err;
  }
}

/** Make one delegated act, or refuse it by name. */
export async function delegatedAct(
  room: RoomRow,
  input: DelegatedInput,
  project: { id: string; slug: string },
): Promise<OpsOutcome<unknown>> {
  const act = DELEGATED_ACT_OF[input.do];
  const held = await delegationHeld(room, act);
  if (!held.ok) return held.refusal;
  if (project.id !== room.projectId) {
    return no(
      'SUPPORT_DELEGATION_NOT_GRANTED',
      '/project',
      `This room's delegation is on its own project's binding, so it covers no act on ${project.slug}. Nothing was done`,
    );
  }
  const turn = currentPatScope();
  if (!turn?.userId) throw new Error('support: a delegated act ran with no session to make it');
  const thread = input.thread;
  const messageId = input.message as string;
  const writer = await writerOfHandedMessage(room.id, thread, messageId);
  const said = writer ? await memberMessage(room.id, messageId) : null;
  if (!writer || !said) {
    return no(
      'OPS_ASKER_MESSAGE_UNKNOWN',
      '/message',
      `message ${messageId} is no member's message in thread ${thread} that this turn was handed; a delegated act cites the member's message that asked for it, as it carries \`message\` in what you were handed. Nothing was done`,
    );
  }
  const cite = { id: messageId, text: said.text ?? '' };
  const who = writer.label ? `@${writer.label}` : `account ${writer.key}`;
  const why = `at ${who}'s word (message ${messageId} in thread ${thread}), under this room's standing delegation: ${held.delegation.note}`;
  const record = (issueId: string) =>
    recordUnderDelegation({
      issueId,
      room,
      act,
      actorId: turn.userId as string,
      message: cite,
      note: held.delegation.note,
    });
  const actor = { type: 'user' as const, id: turn.userId, agency: 'agent' as const };

  if (input.do === 'release_cut') {
    const reason = await releaseReachesProductionReason(project.id);
    if (reason) {
      return refused(
        `a release cut under a delegation never reaches production, and ${reason}. Nothing was cut; a project admin cuts it, or the release decider's go carries it`,
        'SUPPORT_DELEGATION_PRODUCTION',
      );
    }
    const ids: string[] = [];
    for (const key of input.issues ?? []) {
      const found = await issueOf(project.id, key);
      if (!found.ok) return found;
      ids.push(found.value.id);
    }
    return doorsAnswer(async () => {
      const cut = await createReleaseBatch({
        projectId: project.id,
        issueIds: ids,
        userId: turn.userId as string,
      });
      for (const id of ids) await record(id);
      return {
        ok: true as const,
        value: {
          done: 'release_cut',
          project: project.slug,
          version: cut.version,
          run: cut.runId,
          issues: input.issues,
          next: `The release is cut and carries on by itself; its production deploy, if any, still waits for a project admin. ${MADE}`,
        },
      };
    });
  }

  const key = input.issue as string;
  const found = await issueOf(project.id, key);
  if (!found.ok) return found;
  const issue = found.value;

  if (input.do === 'dispatch') {
    return doorsAnswer(async () => {
      const moved = await transitionIssueStatus(
        {
          id: issue.id,
          projectId: project.id,
          status: issue.status,
          reopenCount: issue.reopenCount,
        },
        'open',
        actor,
        { reason: why, transitionReason: why },
      );
      await record(issue.id);
      return {
        ok: true as const,
        value: {
          done: 'dispatch',
          issue: key,
          from: issue.status,
          to: moved.status,
          next: `${key} is admitted and waits for the project's driver to take it. ${MADE}`,
        },
      };
    });
  }

  if (input.do === 'land') {
    return doorsAnswer(async () => {
      const hookActor = {
        type: 'user' as const,
        id: turn.userId as string,
        agency: 'agent' as const,
      };
      const marked = await applyMergeMarker({
        issue: { id: issue.id, projectId: project.id, mergedAt: issue.mergedAt ?? null },
        op: 'mark',
        note: why,
        ...(input.commit ? { commit: input.commit } : {}),
        actor: { agency: 'agent', commentAuthorId: turn.userId as string, hookActor, box: null },
      });
      await settleReleaseOnMark(issue.id, hookActor);
      await record(issue.id);
      return {
        ok: true as const,
        value: {
          done: 'land',
          issue: key,
          recorded: `${marked.mark}: ${marked.markDetail}`,
          next: `The merge is marked on ${key}; it moves to awaiting_release by its own run. ${MADE}`,
        },
      };
    });
  }

  // deploy: a bound non-production target, for the issue it is written on
  const target = input.target as string;
  const bound = (await listActiveDeployBindingsForProvider(project.id, 'coolify')).find(
    (p) => p.binding.id === target,
  );
  if (!bound) {
    return no(
      'SUPPORT_ABILITY_NOT_GRANTED',
      '/target',
      `${target} is no active deploy binding of this project, so nothing was deployed. Nothing was done`,
    );
  }
  let production: boolean;
  try {
    production = await bindingReachesProduction(project.id, bound.binding);
  } catch {
    production = true;
  }
  if (production) {
    return refused(
      `${target} reaches this project's production environment (or whether it does could not be read), and a delegation never deploys production: that stays with the release decider's go and a project admin's confirm. Nothing was deployed`,
      'SUPPORT_DELEGATION_PRODUCTION',
    );
  }
  return doorsAnswer(async () => {
    const out = await dispatchCoolifyDeployDirect({ projectId: project.id, integrationId: target });
    if (!out.dispatched) {
      return no(
        'SUPPORT_COMMAND_FAILED',
        '/target',
        `the deploy of ${target} was not dispatched (${out.reason ?? 'no reason given'}). Nothing was deployed`,
      );
    }
    await record(issue.id);
    return {
      ok: true as const,
      value: {
        done: 'deploy',
        issue: key,
        target,
        next: `The deploy of ${target} is sent. Read its deployment before you say it is live. ${MADE}`,
      },
    };
  });
}
