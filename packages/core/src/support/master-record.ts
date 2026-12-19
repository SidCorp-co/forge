// A master writes what it learns of the people in its project's rooms (ISS-1885, REQ-128 BC-10): a member's
// role ("Thuan owns Customer Request") and a note, into the same channel record the context door reads back
// (`master-context.ts:recordOf`), so the next turn, in this room or another of the project, does not ask again.
// A voiced room has no room session, and `support.member` is a room session's act (`access.ts:sessionCaller`);
// these two writes are the master's own, on its own project's groups only, under its own grant, and each leaves
// its author on the row and one audit row on the group. Core composes no words and decides nothing about the role.

import { CHANNEL_ROLE_LABEL, type ChannelRole } from '@forge/contracts/support-channel';
import { actorFor, projectResource, requireCan } from '../permissions/index.js';
import { privateRefusal } from './channel.js';
import { addRule, entryByMark, markOf, removeRule } from './channel-notebook-store.js';
import { channelIsBound, ensureChannel, roomsOfChannel, writeMember } from './channel-store.js';
import { no, type Outcome } from './outcome.js';
import { insertAction } from './store.js';
import { TOP_LEVEL } from './thread.js';

type Actor = { userId: string; projectId: string };

/** The group must be one a binding of the master's own project attaches; the master's grant is checked first. */
async function channelOfMaster(actor: Actor, rid: string) {
  await requireCan(actorFor(actor.userId), 'project.write', projectResource(actor.projectId));
  if (!(await channelIsBound(actor.projectId, rid))) {
    return no<never>(
      'SUPPORT_CHANNEL_UNKNOWN',
      '/rid',
      `no binding of this project attaches the group ${rid}: a master records only in the groups of its own project; nothing was stored`,
    );
  }
  return { ok: true as const, value: await ensureChannel(actor.projectId, rid) };
}

/** One audit row on the group's record: who wrote what, as the master's account. */
async function audit(actor: Actor, rid: string, tool: string, input: unknown, output: unknown) {
  const [room] = await roomsOfChannel(actor.projectId, rid);
  if (!room) return;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread: TOP_LEVEL,
    kind: 'channel_written',
    actorKind: 'core',
    actorLabel: 'master',
    tool,
    input: { ...(input as object), by: actor.userId },
    output,
  });
}

export interface MasterMemberRequest {
  rid: string;
  member: string;
  roles: ChannelRole[];
  askFor?: string | null | undefined;
  address?: string | null | undefined;
}

/** A member's roles as the master records them: written confirmed by the master's account, whatever was inferred before. */
export async function recordMemberAsMaster(
  actor: Actor,
  input: MasterMemberRequest,
): Promise<Outcome<{ member: string; roles: ChannelRole[]; state: 'confirmed' }>> {
  const refusedPrivate = privateRefusal<never>('/askFor', input.askFor);
  if (refusedPrivate) return refusedPrivate;
  const channel = await channelOfMaster(actor, input.rid);
  if (!channel.ok) return channel;
  const row = await writeMember({
    channelId: channel.value.id,
    username: input.member,
    roles: input.roles,
    askFor: input.askFor,
    address: input.address,
    state: 'confirmed',
    confirmedBy: actor.userId,
    sourceMessage: null,
  });
  if (!row) throw new Error(`support: the master's member ${input.member} wrote no row`);
  await audit(
    actor,
    input.rid,
    'master_member',
    { member: input.member, roles: input.roles },
    {
      roles: row.roles.map((r) => CHANNEL_ROLE_LABEL[r as ChannelRole]),
    },
  );
  return {
    ok: true,
    value: { member: row.username, roles: row.roles as ChannelRole[], state: 'confirmed' },
  };
}

export interface MasterNoteRequest {
  rid: string;
  text: string;
  /** The 8-character mark of the entry this one corrects, which it retires. */
  replaces?: string | undefined;
}

/** A standing note the master keeps on a group's record, added by the master's account; one it corrects is retired by its mark. */
export async function noteAsMaster(
  actor: Actor,
  input: MasterNoteRequest,
): Promise<Outcome<{ note: string; mark: string; retired?: string }>> {
  const refusedPrivate = privateRefusal<never>('/text', input.text);
  if (refusedPrivate) return refusedPrivate;
  const channel = await channelOfMaster(actor, input.rid);
  if (!channel.ok) return channel;
  let retired = null;
  if (input.replaces) {
    retired = await entryByMark(channel.value.id, input.replaces);
    if (!retired) {
      return no(
        'SUPPORT_NOTE_UNKNOWN',
        '/replaces',
        `this group's record holds no live entry marked ${input.replaces}: read it with the context door and send the mark shown before the entry; nothing was stored`,
      );
    }
  }
  const rule = await addRule({
    channelId: channel.value.id,
    text: input.text,
    addedBy: actor.userId,
  });
  if (retired) await removeRule(channel.value.id, retired.id);
  await audit(
    actor,
    input.rid,
    'master_note',
    { replaces: input.replaces ?? null },
    { note: rule.id },
  );
  return {
    ok: true,
    value: {
      note: rule.id,
      mark: markOf(rule.id),
      ...(retired ? { retired: markOf(retired.id) } : {}),
    },
  };
}
