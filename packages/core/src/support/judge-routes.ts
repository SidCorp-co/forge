// The owner's doors over the semantic judge of a room's replies (ISS-1534, ISS-1540; REQ-117): label a
// reply per test, run a calibration, accept it, and read the agreement. Labelling and accepting are the
// owner's own act, made on a person's credential: an agent's is refused by name, so the judge cannot
// calibrate itself into reopening issues. A run reads each labelled reply the judge has not read through
// the deployment's model (`semantic-judge.ts`); nothing here reads a room.

import {
  supportJudgeAcceptRequestSchema,
  supportJudgeLabelRequestSchema,
} from '@forge/contracts/support-judge';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import { type AuthVars, restActor } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { refusalOf } from './refusals.js';
import {
  acceptCalibration,
  calibrate,
  labelReply,
  type Refusal,
  readJudgeState,
} from './semantic-judge-store.js';

const projectParam = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: the project id is a uuid'),
);
const calibrationParam = zValidator(
  'param',
  z.object({ id: z.uuid(), calibrationId: z.uuid() }),
  invalid('invalid path: a project uuid and a calibration uuid'),
);

const ADMIN = requiresOnParam('project.admin', 'id');
const READ = requiresOnParam('project.read', 'id');

const no = (c: Context, r: Refusal) =>
  refused(c, [refusalOf(r.code, '', r.message)], 'SUPPORT_REFUSED');

/** The owner's own act: a person's credential, never an agent's. */
function personOnly(c: Context<{ Variables: AuthVars }>) {
  const actor = restActor(c);
  if (actor.agency === 'agent') {
    return {
      refusal: no(c, {
        code: 'SUPPORT_JUDGE_PERSON_ONLY',
        message:
          'a label and an acceptance are the owner’s own act on the semantic read: an agent does not calibrate the read it is measured by. Nothing was written.',
      }),
    };
  }
  return { by: actor.id };
}

export function mountJudgeRoutes(app: Hono<{ Variables: AuthVars }>): void {
  app.get('/:id/support/judge', projectParam, READ, noQuery, async (c) =>
    c.json(await readJudgeState(c.req.valid('param').id)),
  );

  app.post(
    '/:id/support/judge/labels',
    projectParam,
    ADMIN,
    strictBody(supportJudgeLabelRequestSchema, '{ reply, test, verdict: pass | fail }'),
    async (c) => {
      const who = personOnly(c);
      if (!who.by) return who.refusal;
      const body = c.req.valid('json');
      const out = await labelReply({
        projectId: c.req.valid('param').id,
        replyId: body.reply,
        test: body.test,
        verdict: body.verdict,
        by: who.by,
      });
      return out.ok ? c.json({ labelled: true }, 201) : no(c, out.refusal);
    },
  );

  app.post('/:id/support/judge/calibrations', projectParam, ADMIN, noQuery, async (c) => {
    const out = await calibrate(c.req.valid('param').id);
    return out.ok
      ? c.json({ calibration: out.calibration, unjudged: out.unjudged }, 201)
      : no(c, out.refusal);
  });

  app.post(
    '/:id/support/judge/calibrations/:calibrationId/accept',
    calibrationParam,
    ADMIN,
    strictBody(supportJudgeAcceptRequestSchema, '{ note? }'),
    async (c) => {
      const who = personOnly(c);
      if (!who.by) return who.refusal;
      const { id, calibrationId } = c.req.valid('param');
      const out = await acceptCalibration({ projectId: id, calibrationId, by: who.by });
      return out.ok ? c.json({ calibration: out.calibration }) : no(c, out.refusal);
    },
  );
}
