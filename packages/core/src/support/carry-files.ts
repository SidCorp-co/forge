// A master carries a member's message to the record it files from it (ISS-1885, REQ-128; roto's finding
// of 2026-12-18, SidCRM FB-62). tungdd posted mockups 37 and 35 and appendix 40 in a thread; the master
// read them once, said "you need not resend", and filed FB-62 with none of them: ISS-125's builder
// stopped at "mockup 37 not found". A file a member sends is the record's, not the master's session's.
// This door has core fetch every file and picture of that message with the room's bot credential, which
// the master never holds, and store them as the item's own attachments, and where the item is feedback
// routed to issues the same files go to each issue (`feedback/carry-files.ts`). The answer names each
// file's fate, so the master says "you need not resend" only of what the answer lists as carried.
// Core composes no words: it carries and reports.

import { FEEDBACK_LIMITS } from '@forge/contracts/feedback';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversationMessages } from '../db/schema-conversations.js';
import { feedbackAttachments, feedbackRouteIssues } from '../db/schema-feedback.js';
import { issueAttachments } from '../db/schema-issues.js';
import { supportActions } from '../db/schema-support.js';
import { attachToFiled, carryFeedbackFilesToIssues, rowIn } from '../feedback/index.js';
import { fetchAttachment } from '../integrations/rocketchat/index.js';
import { issueIdOfKey, persistIssueAttachment } from '../issues/index.js';
import { env } from '../lib/env.js';
import { isRefusal } from '../lib/refusal.js';
import { actorFor, projectResource, requireCan } from '../permissions/index.js';
import { filesOfInput } from './files.js';
import { fetchRecordedImage, imagesOfInput } from './images.js';
import { roomRefusal } from './master-post.js';
import { no, type Outcome } from './outcome.js';
import { masterReach } from './post-reach.js';
import type { RoomRow } from './store.js';
import { roomAuth } from './thread.js';

export interface CarryRequest {
  rid: string;
  message: string;
  /** The item the files go to: a feedback key (FB-12) or an issue key (ISS-12) of the master's own project. */
  attachTo: string;
}

export interface Carried {
  item: string;
  /** What now sits on the item, by name: carried now. */
  carried: string[];
  /** Already on the item (same name and size), so nothing was written. */
  already: string[];
  /** Each file that could not go, with the reason; the member is never told "you need not resend" of these. */
  notCarried: { name: string; code: string; why: string }[];
  /** Where the item is feedback routed to issues: what reached each (by key), so the builder reads them there. */
  issues?: { carried: number; already: number; notCarried: number };
  /** True only where every file of the message sits on the record. */
  complete: boolean;
}

type Held = { name: string; size: number };

/** The member message as the room recorded it, in the room of the master's reach that holds it. */
async function recordedMessage(
  rooms: readonly RoomRow[],
  message: string,
): Promise<{ room: RoomRow; input: unknown } | null> {
  if (rooms.length === 0) return null;
  const [row] = await db
    .select({ roomId: supportActions.roomId, input: supportActions.input })
    .from(supportActions)
    .where(
      and(
        inArray(
          supportActions.roomId,
          rooms.map((r) => r.id),
        ),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        eq(supportActions.externalId, message),
      ),
    )
    .limit(1);
  const room = rooms.find((r) => r.id === row?.roomId);
  return row && room ? { room, input: row.input } : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function messageByChatOrTreeId(
  rooms: readonly RoomRow[],
  message: string,
): Promise<{ room: RoomRow; input: unknown } | null> {
  const found = await recordedMessage(rooms, message);
  if (found || !UUID.test(message)) return found;
  const [tree] = await db
    .select({ chat: conversationMessages.externalId })
    .from(conversationMessages)
    .where(and(eq(conversationMessages.id, message), eq(conversationMessages.role, 'user')))
    .limit(1);
  return tree?.chat ? recordedMessage(rooms, tree.chat) : null;
}

export type Target =
  | { kind: 'feedback'; id: string; key: string }
  | { kind: 'issue'; id: string; key: string };

export async function targetOf(projectId: string, attachTo: string): Promise<Outcome<Target>> {
  const key = attachTo.trim();
  const unknown = (why: string) => no<never>('SUPPORT_FILE_TARGET_UNKNOWN', '/attachTo', why);
  if (/^FB-\d+$/i.test(key)) {
    const row = await rowIn(db, projectId, key).catch(() => null);
    return row
      ? { ok: true, value: { kind: 'feedback', id: row.id, key: key.toUpperCase() } }
      : unknown(
          `this project holds no feedback ${key}; name a feedback (FB-n) or an issue (ISS-n) of this project`,
        );
  }
  const id = await issueIdOfKey(key, projectId);
  return id
    ? { ok: true, value: { kind: 'issue', id, key } }
    : unknown(
        `this project holds no issue ${key}; name a feedback (FB-n) or an issue (ISS-n) of this project`,
      );
}

async function heldOn(target: Target): Promise<Held[]> {
  return target.kind === 'feedback'
    ? db
        .select({ name: feedbackAttachments.name, size: feedbackAttachments.size })
        .from(feedbackAttachments)
        .where(eq(feedbackAttachments.feedbackId, target.id))
    : db
        .select({ name: issueAttachments.name, size: issueAttachments.size })
        .from(issueAttachments)
        .where(eq(issueAttachments.issueId, target.id));
}

/**
 * Carry every file and picture of a member's message onto an item of the master's project. Refused by
 * name where the room is not the master's, the message is unknown, it carries nothing,
 * or the item is not this project's; a file that cannot be fetched or kept is listed in the answer, with
 * the rest still carried.
 */
export async function carryMessageFiles(
  actor: { userId: string; projectId: string },
  input: CarryRequest,
): Promise<Outcome<Carried>> {
  await requireCan(actorFor(actor.userId), 'project.write', projectResource(actor.projectId));
  const nothing = 'Nothing was carried.';
  const { rooms } = await masterReach(actor.projectId, input.rid);
  if (!rooms.some((r) => r.room.rid === input.rid)) {
    return roomRefusal(actor.projectId, input.rid, rooms, nothing);
  }
  const heldRooms = rooms.filter((r) => r.room.rid === input.rid).map((r) => r.room);
  const found = await messageByChatOrTreeId(heldRooms, input.message);
  if (!found) {
    return no(
      'SUPPORT_MESSAGE_UNKNOWN',
      '/message',
      `no member message ${input.message} is recorded in room ${input.rid}; name the chat message id of the member's post: GET /api/projects/:id/support/master-posts/threads/<thread>?rid=${input.rid} lists each member post with it as \`message\`, a post carrying only a file included. ${nothing}`,
    );
  }
  const files = filesOfInput(found.input);
  const pictures = imagesOfInput(found.input);
  if (files.length + pictures.length === 0) {
    return no(
      'SUPPORT_FILE_UNKNOWN',
      '/message',
      `message ${input.message} carries no file and no picture, so there is nothing to carry. ${nothing}`,
    );
  }
  const target = await targetOf(actor.projectId, input.attachTo);
  if (!target.ok) return { ok: false, refusals: target.refusals };
  const item = target.value;
  const held = await heldOn(item);
  const { auth } = await roomAuth(found.room);
  const cap = item.kind === 'issue' ? env.UPLOADS_MAX_BYTES : FEEDBACK_LIMITS.attachmentBytes;
  const out: Carried = {
    item: item.key,
    carried: [],
    already: [],
    notCarried: [],
    complete: false,
  };
  const fail = (name: string, code: string, why: string) =>
    out.notCarried.push({ name, code, why });
  const ready: { name: string; mime: string; bytes: Buffer }[] = [];
  for (const f of files) {
    const got = await fetchAttachment(auth, f.ref, cap);
    if (!got.ok) {
      fail(
        f.name,
        `SUPPORT_FILE_${got.why.toUpperCase()}`,
        `the chat server did not hand it over (${got.why})`,
      );
      continue;
    }
    ready.push({ name: f.name, mime: f.mime, bytes: got.bytes });
  }
  for (const p of pictures) {
    const got = await fetchRecordedImage(found.room, p);
    if (!got.ok) {
      fail(p.name, got.code, got.why);
      continue;
    }
    ready.push({ name: p.name, mime: p.mime, bytes: got.bytes });
  }
  const taken = new Set(held.map((h) => h.name));
  for (const [n, r] of ready.entries()) {
    if (held.some((h) => h.name === r.name && h.size === r.bytes.byteLength)) {
      out.already.push(r.name);
      continue;
    }
    // a second, different file under a name the item holds keeps both: the message id and place tell them apart
    const name = taken.has(r.name) ? `${input.message}-${n + 1}-${r.name}` : r.name;
    taken.add(name);
    try {
      if (item.kind === 'issue') {
        await persistIssueAttachment({
          issueId: item.id,
          name,
          mime: r.mime,
          bytes: r.bytes,
          uploaderId: actor.userId,
          uploaderAgency: 'agent',
        });
      } else {
        const put = await attachToFiled({
          projectId: actor.projectId,
          itemId: item.id,
          uploadedBy: actor.userId,
          files: [{ name, mime: r.mime, contentBase64: r.bytes.toString('base64') }],
        });
        const refusal = put.refused[0]?.refusal;
        if (refusal) {
          fail(r.name, refusal.code, refusal.detail);
          continue;
        }
      }
      out.carried.push(name);
    } catch (err) {
      if (!isRefusal(err)) throw err;
      fail(r.name, err.refusals[0]?.code ?? 'REFUSED', err.message);
    }
  }
  if (item.kind === 'feedback') {
    const routed = await db
      .select({ id: feedbackRouteIssues.issueId })
      .from(feedbackRouteIssues)
      .where(eq(feedbackRouteIssues.feedbackId, item.id));
    if (routed.length > 0) {
      const onward = await carryFeedbackFilesToIssues({
        projectId: actor.projectId,
        feedbackId: item.id,
        uploadedBy: actor.userId,
      });
      out.issues = {
        carried: onward.copied.length,
        already: onward.already,
        notCarried: onward.notCarried.length,
      };
    }
  }
  out.complete = out.notCarried.length === 0 && (out.issues?.notCarried ?? 0) === 0;
  return { ok: true, value: out };
}
