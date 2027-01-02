// A box's screenshot act, sent by its device and attached to the box's issue (ISS-2378, ISS-2426).

import type { BoxActShot } from '@forge/contracts/boxes';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { boxActs } from '../db/schema-boxes.js';
import { persistIssueAttachment } from '../issues/index.js';
import { refuse } from './access.js';
import { actById, shotName } from './read.js';
import { shotAct } from './rules.js';
import { rowOf } from './service.js';
import { shotMime } from './shot.js';

export async function attachActShot(
  deviceId: string,
  boxId: string,
  actId: string,
  bytes: Buffer,
): Promise<BoxActShot> {
  const row = await rowOf(boxId);
  if (row.deviceId !== deviceId) {
    throw refuse('BOX_NOT_FOUND', `no box ${boxId} is held by this device`);
  }
  const act = await actById(actId);
  if (!act || act.boxId !== row.id) {
    throw refuse('BOX_SHOT_INVALID', `box ${boxId} has no act ${actId}`, '/actId');
  }
  const name = shotName(row.id, act.seq);
  if (act.shotAttachmentId) return { attachmentId: act.shotAttachmentId, name };
  if (!shotAct(row.mode, act.command) || act.state !== 'pending') {
    throw refuse(
      'BOX_SHOT_INVALID',
      `act ${act.seq} is ${act.state} \`${act.command.join(' ')}\`: a shot is sent only for a screenshot or an android \`phone shot\` act still pending`,
      '/actId',
    );
  }
  if (shotMime(bytes) !== 'image/png') {
    throw refuse('BOX_SHOT_INVALID', 'the shot is no PNG', '/shot');
  }
  if (!row.issueId) {
    throw refuse(
      'BOX_SHOT_INVALID',
      'the box was opened for no issue, so its screenshot has nowhere to be attached: open it with issueId',
    );
  }
  const file = await persistIssueAttachment({
    issueId: row.issueId,
    uploaderId: row.createdBy,
    uploaderAgency: 'agent',
    name,
    mime: 'image/png',
    bytes,
  });
  await db
    .update(boxActs)
    .set({ shotAttachmentId: file.id })
    .where(and(eq(boxActs.id, act.id), eq(boxActs.state, 'pending')));
  return { attachmentId: file.id, name };
}
