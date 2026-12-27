// A declared act run from a room the project's master voices (ISS-2091): the existing propose and agree path,
// called with the declaring project's binding and credential, waiting on a confirmer.

import type { MasterVoiceConfig, SupportTool } from '@forge/contracts/support';
import type {
  SupportMasterFixAgreeRequest,
  SupportMasterFixRequest,
} from '@forge/contracts/support-channel';
import { supportApisOf } from '../integrations/support-api/index.js';
import { actorFor, projectResource, requireCan } from '../permissions/index.js';
import { listProjectHeads } from '../projects/index.js';
import { memberMessage } from './channel-store.js';
import { whoConfirms } from './confirm-role.js';
import { decidersOfAct } from './deciders.js';
import { type Agreed, agreeTo } from './fixes.js';
import { grantsOf, supportConfigOf } from './grants.js';
import { roomRefusal } from './master-post.js';
import { mastersOfVoicedRoom, masterVoiceOf } from './master-voice.js';
import { no, type Outcome } from './outcome.js';
import { masterReach } from './post-reach.js';
import { askerOf, type Proposed, proposeFix } from './propose.js';
import type { RoomRow } from './store.js';

type Actor = { userId: string; projectId: string };
type Candidate = { id: string; slug: string; home: boolean };

const NOTHING = 'Nothing was sent.';

async function voicedRoom(
  actor: Actor,
  rid: string,
): Promise<Outcome<{ room: RoomRow; terms: MasterVoiceConfig }>> {
  await requireCan(actorFor(actor.userId), 'project.write', projectResource(actor.projectId));
  const { rooms } = await masterReach(actor.projectId, rid);
  const at = rooms.find((r) => r.room.rid === rid);
  if (!at) return roomRefusal(actor.projectId, rid, rooms, NOTHING);
  const terms = await masterVoiceOf(at.room);
  if (!terms) {
    return no(
      'SUPPORT_FIX_ROOM_NOT_VOICED',
      '/rid',
      `${rid} is not a room this project's master voices (its binding carries no \`masterVoice\`), so no declared act runs from it. A room with its own session proposes with propose_fix; a master runs an act only in a room it voices. ${NOTHING}`,
    );
  }
  return { ok: true, value: { room: at.room, terms } };
}

async function candidatesOf(room: RoomRow, terms: MasterVoiceConfig): Promise<Candidate[]> {
  const ids = await mastersOfVoicedRoom(room, terms);
  const heads = await listProjectHeads(ids);
  return ids.flatMap((id) => {
    const head = heads.find((h) => h.id === id);
    return head ? [{ id, slug: head.slug, home: id === room.projectId }] : [];
  });
}

const fixesOf = (tools: readonly SupportTool[]) => tools.filter((t) => t.kind === 'fix');

async function declaringOf(
  room: RoomRow,
  terms: MasterVoiceConfig,
  input: Pick<SupportMasterFixRequest, 'tool' | 'project'>,
): Promise<Outcome<Candidate>> {
  const candidates = await candidatesOf(room, terms);
  const named = candidates.map((c) => c.slug).join(', ');
  if (input.project) {
    const hit = candidates.find((c) => c.slug === input.project);
    if (hit) return { ok: true, value: hit };
    return no(
      'SUPPORT_FIX_PROJECT_NOT_NAMED',
      '/project',
      `${input.project} is neither this room's home project nor a project its binding names in masterVoice.projects: an act of this room belongs to one of ${named}. ${NOTHING}`,
    );
  }
  const holders: Candidate[] = [];
  for (const c of candidates) {
    if ((await supportApisOf(c.id)).tools.some((t) => t.name === input.tool)) holders.push(c);
  }
  const [only, second] = holders;
  if (only && !second) return { ok: true, value: only };
  if (only) {
    return no(
      'SUPPORT_FIX_PROJECT_AMBIGUOUS',
      '/project',
      `${input.tool} is declared by ${holders.map((h) => h.slug).join(' and ')}: name the one whose act it is as \`project\` (one of ${holders.map((h) => `"${h.slug}"`).join(', ')}). ${NOTHING}`,
    );
  }
  const declared: string[] = [];
  for (const c of candidates) {
    const names = fixesOf((await supportApisOf(c.id)).tools).map((t) => t.name);
    declared.push(`${c.slug}: ${names.length ? names.join(', ') : 'none'}`);
  }
  return no(
    'SUPPORT_TOOL_UNDECLARED',
    '/tool',
    `no project of this room (${named}) declares a tool named "${input.tool}". Their fix acts are ${declared.join('; ')}; \`GET projects/<projectId>/support/master-fixes?rid=${room.rid}\` lists each act's arguments. ${NOTHING}`,
  );
}

async function whoMayAgree(room: RoomRow, declaringId: string): Promise<string> {
  const grants = grantsOf(await supportConfigOf(room));
  return `${whoConfirms(room, grants)} (the room's grant), or ${await decidersOfAct({ projectId: declaringId }, 'fix')}; a member's own request is no agreement unless they are one of these`;
}

export async function proposeAsMaster(
  actor: Actor,
  input: SupportMasterFixRequest,
): Promise<Outcome<Proposed>> {
  const found = await voicedRoom(actor, input.rid);
  if (!found.ok) return found;
  const { room, terms } = found.value;
  const declaring = await declaringOf(room, terms, input);
  if (!declaring.ok) return declaring;
  const tool = (await supportApisOf(declaring.value.id)).tools.find((t) => t.name === input.tool);
  if (tool && tool.kind !== 'fix') {
    return no(
      'SUPPORT_TOOL_KIND',
      '/tool',
      `${tool.name} of ${declaring.value.slug} is a ${tool.kind} tool, and only a declared fix act is run through this door. ${NOTHING}`,
    );
  }
  const asked = await askerOf(room, input.thread, input.asker);
  if (!asked.ok) return asked;
  const said = await memberMessage(room.id, input.message);
  if (!said || said.thread !== input.thread || said.authorKey !== asked.asker.key) {
    return no(
      'SUPPORT_FIX_ASK_MESSAGE',
      '/message',
      `${input.message} is not a message of ${asked.asker.label ?? asked.asker.key} in thread ${input.thread} of ${room.rid}: name the message in which they asked for this act. ${NOTHING}`,
    );
  }
  const out = await proposeFix({
    room,
    thread: input.thread,
    tool: input.tool,
    args: input.args ?? {},
    asker: input.asker,
    master: {
      declaredBy: declaring.value.id,
      askMessage: input.message,
      waitsOn: await whoMayAgree(room, declaring.value.id),
    },
  });
  return out;
}

export async function agreeAsMaster(
  actor: Actor,
  input: SupportMasterFixAgreeRequest,
): Promise<Outcome<Agreed>> {
  const found = await voicedRoom(actor, input.rid);
  if (!found.ok) return found;
  return agreeTo(found.value.room, {
    thread: input.thread,
    proposal: input.proposal,
    message: input.message,
    decision: input.decision,
  });
}

type ToolParam = NonNullable<SupportTool['params']>[string];

const paramsOf = (tool: SupportTool): Record<string, ToolParam & { required: boolean }> =>
  Object.fromEntries(
    Object.entries(tool.params ?? {}).map(([name, p]) => [
      name,
      { ...p, required: Boolean(p.required) || p.in === 'path' },
    ]),
  );

export async function declaredFixesOf(actor: Actor, rid: string) {
  const found = await voicedRoom(actor, rid);
  if (!found.ok) return found;
  const { room, terms } = found.value;
  const projects = [];
  for (const c of await candidatesOf(room, terms)) {
    const fixes = fixesOf((await supportApisOf(c.id)).tools).map((t) => ({
      name: t.name,
      summary: t.summary,
      params: paramsOf(t),
    }));
    projects.push({ project: c.slug, home: c.home, fixes });
  }
  return { ok: true as const, value: { rid, projects } };
}
