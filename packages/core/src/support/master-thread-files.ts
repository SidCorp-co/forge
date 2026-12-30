// A picture (ISS-2081) or any other file (ISS-2288 c123) a member posted in a thread, read by the master under the room's caps.

import type { Hono } from 'hono';
import { z } from 'zod';
import { sendBytes, setInertAttachmentHeaders } from '../lib/attachment-headers.js';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, zValidator } from '../middleware/zod-validator.js';
import { actorFor, projectResource, requireCan, requiresOnParam } from '../permissions/index.js';
import { checkNoticeRead } from './check-notice-read.js';
import { readPostedFile } from './file-read.js';
import { type ImageRead, readImage } from './images.js';
import { roomOfThread, roomRecording, roomRefusal } from './master-post.js';
import { CHAT_ID, threadParam } from './master-thread-read.js';
import type { Outcome } from './outcome.js';
import { isShared, masterReach } from './post-reach.js';
import { isCheckThread } from './rules.js';
import { sharedReach } from './shared-thread.js';
import type { RoomRow } from './store.js';

async function threadRoomAsMaster(
  actor: { userId: string; projectId: string },
  input: { thread: string; rid?: string | undefined },
): Promise<Outcome<RoomRow>> {
  await requireCan(actorFor(actor.userId), 'project.write', projectResource(actor.projectId));
  const { rooms, followed } = await masterReach(actor.projectId, input.rid);
  const nothing = 'Nothing was read.';
  if (input.rid && !rooms.some((r) => r.room.rid === input.rid)) {
    return roomRefusal(actor.projectId, input.rid, rooms, nothing);
  }
  if (isCheckThread(input.thread)) {
    const notice = await checkNoticeRead(actor.projectId, rooms, input.rid, input.thread);
    if (notice && !notice.ok) return notice;
    if (notice) return { ok: true, value: notice.value.at.room };
  }
  let at = await roomRecording(actor.projectId, rooms, input.rid, input.thread);
  if (!at) {
    const reach = await sharedReach(actor.projectId, followed, input.rid, input.thread, nothing, true);
    if (reach && !reach.ok) return reach;
    const open = rooms.filter((r) => !(followed.includes(r) && isShared(r.room)));
    if (reach?.ok) at = reach.value;
    else {
      const found = await roomOfThread(open, input.rid, input.thread, nothing);
      if (!found.ok) return found;
      at = found.value.at;
    }
  }
  return { ok: true, value: at.room };
}

export async function readThreadImageAsMaster(
  actor: { userId: string; projectId: string },
  input: { thread: string; message: string; n?: number | undefined; rid?: string | undefined },
): Promise<Outcome<ImageRead>> {
  const room = await threadRoomAsMaster(actor, input);
  if (!room.ok) return room;
  return readImage(room.value, { message: input.message, n: input.n, thread: input.thread });
}

export async function readThreadFileAsMaster(
  actor: { userId: string; projectId: string },
  input: { thread: string; message: string; n?: number | undefined; rid?: string | undefined },
) {
  const room = await threadRoomAsMaster(actor, input);
  if (!room.ok) return room;
  return readPostedFile(room.value, { message: input.message, n: input.n, thread: input.thread });
}

const attachmentQuery = (what: string) =>
  zValidator(
    'query',
    z.strictObject({
      rid: CHAT_ID.optional(),
      message: CHAT_ID,
      n: z.coerce.number().int().min(1).max(20).optional(),
    }),
    invalid(
      `invalid query: { message: the chat message id that carries the ${what}, n?: which of its ${what}s (1..), rid?: the room the thread is in }`,
    ),
  );

export function mountMasterThreadImageRoute(routes: Hono<{ Variables: AuthVars }>): void {
  routes.get(
    '/:id/support/master-posts/threads/:thread/images',
    threadParam,
    requiresOnParam('project.write', 'id'),
    attachmentQuery('picture'),
    async (c) => {
      const { id, thread } = c.req.valid('param');
      const q = c.req.valid('query');
      const out = await readThreadImageAsMaster(
        { userId: c.get('userId'), projectId: id },
        { thread, message: q.message, n: q.n, rid: q.rid },
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );
}

export function mountMasterThreadFileRoute(routes: Hono<{ Variables: AuthVars }>): void {
  routes.get(
    '/:id/support/master-posts/threads/:thread/files',
    threadParam,
    requiresOnParam('project.write', 'id'),
    attachmentQuery('file'),
    async (c) => {
      const { id, thread } = c.req.valid('param');
      const q = c.req.valid('query');
      const out = await readThreadFileAsMaster(
        { userId: c.get('userId'), projectId: id },
        { thread, message: q.message, n: q.n, rid: q.rid },
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      const mime = /^[\w.+-]+\/[\w.+-]+$/.test(out.value.mime)
        ? out.value.mime
        : 'application/octet-stream';
      setInertAttachmentHeaders(c, mime, out.value.name, true);
      c.header('Cache-Control', 'private, no-store');
      c.header('X-Forge-File-Size', String(out.value.size));
      return sendBytes(c, out.value.bytes);
    },
  );
}
