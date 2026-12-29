// A room decision read by its message writer, as question-task.ts:citedByWhoOwes reads one (ISS-2375).

import { eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { supportRooms } from '../db/schema-support.js';
import { holderNames } from '../permissions/index.js';
import { memberMessage } from './channel-store.js';
import { isDeclaredDecider } from './deciders.js';
import { citedByWhoOwes } from './question-task.js';
import { namingStep } from './setup-step.js';
import type { RoomRow } from './store.js';

interface Writer {
  room: RoomRow;
  message: string;
  key: string;
  label: string | null;
}

async function writerOf(projectId: string, ref: string): Promise<Writer | null> {
  const slash = ref.indexOf('/');
  if (slash <= 0 || slash === ref.length - 1) return null;
  const rid = ref.slice(0, slash);
  const message = ref.slice(slash + 1);
  const rooms = await db
    .select()
    .from(supportRooms)
    .where(eq(supportRooms.rid, rid))
    .orderBy(sql`${supportRooms.projectId} = ${projectId} DESC`);
  for (const room of rooms) {
    const said = await memberMessage(room.id, message);
    if (said) return { room, message, key: said.authorKey, label: said.author };
  }
  return null;
}

export async function writerRefusal(
  projectId: string,
  decision: { by: string; message: string | null },
  askedOf: string | null,
): Promise<string | null> {
  const writer = decision.message ? await writerOf(projectId, decision.message) : null;
  if (writer) {
    if (await isDeclaredDecider(projectId, writer)) return null;
    if (askedOf) {
      const said = await citedByWhoOwes(writer.room, askedOf, projectId, writer.message);
      if (said.ok && !said.value.byWait) return null;
    }
  }
  return unrecognised(projectId, decision, writer, askedOf);
}

async function unrecognised(
  projectId: string,
  decision: { by: string; message: string | null },
  writer: Writer | null,
  askedOf: string | null,
): Promise<string> {
  const [asked] = askedOf
    ? await db
        .select({ name: users.displayName, email: users.email })
        .from(users)
        .where(eq(users.id, askedOf))
        .limit(1)
    : [];
  const owner = asked ? (asked.name ?? asked.email) : null;
  const may = owner
    ? `this question is put to ${owner}, who answers it from a chat account linked to that Forge account, as a decider the project's rulings declare may`
    : "a human member of the project or its organisation answers it, by name or from a chat account linked to their Forge account, as a decider the project's rulings declare may";
  const admins = await holderNames('project.admin', projectId);
  const admin = admins.length > 0 ? `a project admin (${admins.join(', ')})` : 'a project admin';
  const rule = `on a rule knowledge entry (PUT /api/projects/${projectId}/knowledge/<slug>)`;
  if (!writer) {
    const unread = decision.message
      ? `its message ${decision.message} is no member's message in a room Forge holds`
      : 'it names no room message';
    return `${may}. "${decision.by}" is none of them, and ${unread}, so only \`by\` was read. Either step settles it, then cite the decision again: record the person's answer with \`message\` as the rid/messageId of their own message, so its writer is read; or ${admin} declares "${decision.by}" a decider, \`metadata.deciders: [{ member: "${decision.by}", acts: [<what they decide>] }]\` ${rule}`;
  }
  const who = `@${writer.label ?? writer.key}`;
  return `${may}. Its message ${decision.message} was written by ${who} (chat account ${writer.key}), whom Forge knows as neither. Either step settles it, then cite the decision again: link that chat account to ${owner ? `${owner}'s` : 'their'} Forge account: ${await namingStep(projectId, `${who}'s`)}; or ${admin} declares ${who} a decider by chat identity (metadata.deciders[].speaker), \`metadata.deciders: [{ member: "${writer.label ?? writer.key}", speaker: { source: "rocketchat", externalId: "${writer.key}" }, acts: [<what they decide>] }]\` ${rule}`;
}
