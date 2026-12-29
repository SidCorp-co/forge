// ISS-2356: a project admin redacts one stored act field, recorded with who, when and why.
import {
  BOX_ACT_REDACTED,
  type BoxActRecord,
  type BoxActRedaction,
  type BoxActRedactRequest,
} from '@forge/contracts/boxes';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { boxActs } from '../db/schema-boxes.js';
import { redactPushedFrames } from '../outbox/index.js';
import { maskHandedSecrets } from '../project-config/index.js';
import { accessFor, type BoxActor, refuse } from './access.js';
import { lockedRow } from './acts.js';
import { actRecord } from './read.js';
import { rowOf } from './service.js';

function blanked(
  field: BoxActRedactRequest['field'],
  command: string[],
): { command?: string[]; stdout?: string; stderr?: string } {
  if (field === 'stdout') return { stdout: BOX_ACT_REDACTED };
  if (field === 'stderr') return { stderr: BOX_ACT_REDACTED };
  const [verb] = command;
  return { command: verb && command.length > 1 ? [verb, BOX_ACT_REDACTED] : [BOX_ACT_REDACTED] };
}

export async function redactBoxAct(
  actor: BoxActor,
  boxId: string,
  actId: string,
  request: BoxActRedactRequest,
): Promise<BoxActRecord> {
  const box = await rowOf(boxId);
  if (box.projectId === null) throw refuse('BOX_NOT_FOUND', `no box ${boxId} is any project's`);
  const projectId = box.projectId;
  await accessFor(projectId, actor, 'project.admin', 'redact a field of a box act');
  const done = await db.transaction(async (tx) => {
    await lockedRow(tx, boxId);
    const [act] = await tx
      .select()
      .from(boxActs)
      .where(and(eq(boxActs.id, actId), eq(boxActs.boxId, boxId)))
      .for('update')
      .limit(1);
    if (!act) throw refuse('BOX_NOT_FOUND', `box ${boxId} holds no act ${actId}`);
    const redaction: BoxActRedaction = {
      field: request.field,
      by: actor.userId,
      at: new Date().toISOString(),
      why: request.why,
    };
    const blank = blanked(request.field, act.command);
    if (blank.command) {
      await redactPushedFrames(tx, {
        event: 'box.act',
        key: 'actId',
        id: act.id,
        field: 'command',
        value: blank.command,
      });
    }
    const [updated] = await tx
      .update(boxActs)
      .set({
        ...blank,
        redactions: [...(act.redactions ?? []), redaction],
      })
      .where(eq(boxActs.id, act.id))
      .returning();
    if (!updated) throw new Error('box_acts: redaction returned no row');
    return updated;
  });
  return maskHandedSecrets(projectId, actRecord(done));
}
