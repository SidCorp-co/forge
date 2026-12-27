import {
  CREATE_FEEDBACK_SHAPE,
  createFeedbackRequestSchema,
  FEEDBACK_ATTACHMENT_SHAPE,
  FEEDBACK_CLARIFICATION_SHAPE,
  FEEDBACK_CONFIRM_WAIT_SHAPE,
  FEEDBACK_EMPTY_SHAPE,
  FEEDBACK_MESSAGE_SHAPE,
  FEEDBACK_PHASES,
  FEEDBACK_REASON_SHAPE,
  FEEDBACK_REPORT_SHAPE,
  FEEDBACK_RETARGET_SHAPE,
  FEEDBACK_SNOOZE_SHAPE,
  FEEDBACK_TRIAGE_SHAPE,
  FEEDBACK_VERIFY_SHAPE,
  type FeedbackAttachResponse,
  type FeedbackEndpointsResponse,
  type FeedbackMessagePreviewResponse,
  type FeedbackReportResponse,
  type FeedbackResponse,
  feedbackAttachmentRequestSchema,
  feedbackClarificationRequestSchema,
  feedbackConfirmWaitRequestSchema,
  feedbackEmptyRequestSchema,
  feedbackMessageRequestSchema,
  feedbackReasonRequestSchema,
  feedbackReportRequestSchema,
  feedbackRetargetRequestSchema,
  feedbackSnoozeRequestSchema,
  feedbackTriageSchema,
  feedbackVerifyRequestSchema,
  listFeedbackQuerySchema,
  SIMILAR_FEEDBACK_DRAFT_SHAPE,
  similarFeedbackDraftSchema,
} from '@forge/contracts/feedback';
import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { sendBytes, setInertAttachmentHeaders } from '../lib/attachment-headers.js';
import { refused } from '../lib/refusal.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { holdChatWrite } from '../middleware/chat-write-hold.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { mountAttachmentDelete } from './attachment-delete-routes.js';
import { addAttachment, askClarification, attachmentBytes } from './attachments.js';
import { confirmWaitFeedback } from './confirm-wait.js';
import { similarFeedbackAs, similarToDraftAs } from './embeddings.js';
import { servedEndpointsAs } from './endpoints.js';
import { listFeedbackAs } from './list-page-read.js';
import { previewMessage, sendMessage } from './messages.js';
import { detailAs, type FeedbackActor } from './read.js';
import { redactReporterData } from './redact.js';
import { fileFeedbackReport } from './report.js';
import { retargetFeedback } from './retarget.js';
import {
  askReporterToVerify,
  createFeedback,
  type FeedbackOutcome,
  reopenFeedback,
  verifyFeedback,
} from './service.js';
import { tellShippedNow } from './tell-shipped.js';
import { triageFeedback } from './triage.js';
import { personIssueActsOf } from './triage-person-gate.js';
import { snoozeFeedback } from './verbs.js';

// each route's floor on the project :id names; a service keeps its act's decide rule
const READ = requiresOnParam('project.read', 'id');
const WRITE = requiresOnParam('project.write', 'id');

export const feedbackRoutes = new Hono<{ Variables: AuthVars }>();

for (const path of ['/:id/feedback', '/:id/feedback/*']) {
  feedbackRoutes.use(path, requireAuth(), assertEmailVerified());
}

const projectParam = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: the project id is a uuid'),
);

const itemParam = zValidator(
  'param',
  z.object({ id: z.uuid(), fb: z.string().trim().min(1).max(64) }),
  invalid('invalid path: a project uuid and a feedback uuid or key (FB-n)'),
);

const attachmentParam = zValidator(
  'param',
  z.object({ id: z.uuid(), fb: z.string().trim().min(1).max(64), aid: z.uuid() }),
  invalid('invalid path: a project uuid, a feedback key and an attachment uuid'),
);

function actorOf(c: Context<{ Variables: AuthVars }>): FeedbackActor {
  const agency = c.get('agency');
  if (!agency) throw new Error('feedback: a request reached its handler without an auth gate');
  return { userId: c.get('userId'), agency };
}

function answer(c: Context, outcome: FeedbackOutcome) {
  if (!outcome.ok) return refused(c, outcome.refusals, 'FEEDBACK_REFUSED');
  const body: FeedbackResponse & { effect?: unknown } = {
    feedback: outcome.feedback,
    ...(outcome.repeat && { repeat: true }),
    ...(outcome.duplicateCheck ? { duplicateCheck: outcome.duplicateCheck } : {}),
    ...(outcome.effect ? { effect: outcome.effect } : {}),
  };
  return c.json(body, outcome.created ? 201 : 200);
}

feedbackRoutes.get(
  '/:id/feedback',
  projectParam,
  READ,
  zValidator(
    'query',
    listFeedbackQuerySchema,
    invalid(
      `invalid query: phase? (comma-separated: ${FEEDBACK_PHASES.join(', ')}), q?, requirement? (REQ-n)`,
    ),
  ),
  async (c) => {
    const q = c.req.valid('query');
    const out = await listFeedbackAs(actorOf(c), c.req.valid('param').id, {
      phases: q.phase,
      q: q.q,
      requirement: q.requirement,
    });
    return out.ok ? c.json(out.list) : refused(c, out.refusals, 'FEEDBACK_REFUSED');
  },
);

feedbackRoutes.post(
  '/:id/feedback',
  projectParam,
  WRITE,
  strictBody(createFeedbackRequestSchema, CREATE_FEEDBACK_SHAPE),
  holdChatWrite('feedback'),
  async (c) =>
    answer(
      c,
      await createFeedback({
        projectId: c.req.valid('param').id,
        actor: actorOf(c),
        request: c.req.valid('json'),
      }),
    ),
);

// one sentence and a screenshot from any page (REQ-66 BC-1), before `/:fb` reads `report` as a key
feedbackRoutes.post(
  '/:id/feedback/report',
  projectParam,
  READ,
  strictBody(feedbackReportRequestSchema, FEEDBACK_REPORT_SHAPE),
  holdChatWrite('feedback'),
  async (c) => {
    const out = await fileFeedbackReport({
      projectId: c.req.valid('param').id,
      actor: actorOf(c),
      request: c.req.valid('json'),
    });
    if (!out.ok) return refused(c, out.refusals, 'FEEDBACK_REFUSED');
    const { ok: _ok, ...body } = out;
    return c.json(body satisfies FeedbackReportResponse, out.created ? 201 : 200);
  },
);

// a draft not yet filed: before `/:fb`, which would read `similar` as an item key
feedbackRoutes.post(
  '/:id/feedback/similar',
  projectParam,
  READ,
  strictBody(similarFeedbackDraftSchema, SIMILAR_FEEDBACK_DRAFT_SHAPE),
  async (c) =>
    c.json(await similarToDraftAs(actorOf(c), c.req.valid('param').id, c.req.valid('json'))),
);

// before `/:fb`, which would read `endpoints` as an item key
feedbackRoutes.get('/:id/feedback/endpoints', projectParam, READ, noQuery, async (c) => {
  const body: FeedbackEndpointsResponse = {
    endpoints: await servedEndpointsAs(actorOf(c), c.req.valid('param').id),
  };
  return c.json(body);
});

feedbackRoutes.get('/:id/feedback/:fb', itemParam, READ, noQuery, async (c) => {
  const { id, fb } = c.req.valid('param');
  const body: FeedbackResponse = { feedback: await detailAs(actorOf(c), id, fb) };
  return c.json(body);
});

feedbackRoutes.get('/:id/feedback/:fb/similar', itemParam, READ, noQuery, async (c) => {
  const { id, fb } = c.req.valid('param');
  return c.json(await similarFeedbackAs(actorOf(c), id, fb));
});

feedbackRoutes.post(
  '/:id/feedback/:fb/triage',
  itemParam,
  READ,
  strictBody(feedbackTriageSchema, FEEDBACK_TRIAGE_SHAPE),
  async (c) => {
    const { id, fb } = c.req.valid('param');
    const named = c.get('sessionCookie') ? personIssueActsOf(c.req.valid('json')) : [];
    if (named.length > 0) return refused(c, named, 'FEEDBACK_ISSUE_ACT_FORBIDDEN');
    return answer(
      c,
      await triageFeedback({
        projectId: id,
        ref: fb,
        actor: actorOf(c),
        triage: c.req.valid('json'),
        channel: 'web',
      }),
    );
  },
);

feedbackRoutes.post(
  '/:id/feedback/:fb/snooze',
  itemParam,
  READ,
  strictBody(feedbackSnoozeRequestSchema, FEEDBACK_SNOOZE_SHAPE),
  async (c) => {
    const { id, fb } = c.req.valid('param');
    const body = c.req.valid('json');
    return answer(
      c,
      await snoozeFeedback({
        projectId: id,
        ref: fb,
        actor: actorOf(c),
        until: new Date(body.until),
        reason: body.reason,
      }),
    );
  },
);

feedbackRoutes.post(
  '/:id/feedback/:fb/messages/preview',
  itemParam,
  READ,
  strictBody(feedbackMessageRequestSchema, FEEDBACK_MESSAGE_SHAPE),
  async (c) => {
    const { id, fb } = c.req.valid('param');
    const body = c.req.valid('json');
    if (body.relayed) {
      return refused(
        c,
        [
          {
            code: 'FEEDBACK_REFUSED',
            path: '/relayed',
            detail:
              'a relay records what you already told reporters outside Forge and sends no notice, so it has no preview; send it as it is.',
          },
        ],
        'FEEDBACK_REFUSED',
      );
    }
    if (body.audience === 'internal') {
      return refused(
        c,
        [
          {
            code: 'FEEDBACK_REFUSED',
            path: '/audience',
            detail:
              'an internal note is shown to project members only and is never a notice, so it has no preview; send it as it is, or pick reporter or all_reporters.',
          },
        ],
        'FEEDBACK_REFUSED',
      );
    }
    const out = await previewMessage({
      projectId: id,
      ref: fb,
      actor: actorOf(c),
      audience: body.audience,
      text: body.text,
    });
    if (!out.ok) return refused(c, out.refusals, 'FEEDBACK_REFUSED');
    const reply: FeedbackMessagePreviewResponse = { preview: out.preview };
    return c.json(reply);
  },
);

feedbackRoutes.post(
  '/:id/feedback/:fb/messages',
  itemParam,
  READ,
  strictBody(feedbackMessageRequestSchema, FEEDBACK_MESSAGE_SHAPE),
  async (c) => {
    const { id, fb } = c.req.valid('param');
    const body = c.req.valid('json');
    const out = await sendMessage({
      projectId: id,
      ref: fb,
      actor: actorOf(c),
      audience: body.audience,
      text: body.text,
      writtenLang: body.writtenLang,
      relayed: body.relayed ?? false,
    });
    if (!out.ok) return refused(c, out.refusals, 'FEEDBACK_REFUSED');
    const reply: FeedbackResponse = { feedback: out.feedback };
    return c.json(reply, 201);
  },
);

feedbackRoutes.post(
  '/:id/feedback/:fb/retarget',
  itemParam,
  READ,
  strictBody(feedbackRetargetRequestSchema, FEEDBACK_RETARGET_SHAPE),
  async (c) => {
    const { id, fb } = c.req.valid('param');
    return answer(
      c,
      await retargetFeedback({
        projectId: id,
        ref: fb,
        actor: actorOf(c),
        request: c.req.valid('json'),
      }),
    );
  },
);

feedbackRoutes.post(
  '/:id/feedback/:fb/verify',
  itemParam,
  READ,
  strictBody(feedbackVerifyRequestSchema, FEEDBACK_VERIFY_SHAPE),
  async (c) => {
    const { id, fb } = c.req.valid('param');
    return answer(
      c,
      await verifyFeedback({
        projectId: id,
        ref: fb,
        actor: actorOf(c),
        note: c.req.valid('json').note,
      }),
    );
  },
);

feedbackRoutes.post(
  '/:id/feedback/:fb/verify-ask',
  itemParam,
  READ,
  strictBody(feedbackEmptyRequestSchema, FEEDBACK_EMPTY_SHAPE),
  async (c) => {
    const { id, fb } = c.req.valid('param');
    return answer(c, await askReporterToVerify({ projectId: id, ref: fb, actor: actorOf(c) }));
  },
);

feedbackRoutes.post(
  '/:id/feedback/:fb/tell-shipped',
  itemParam,
  READ,
  strictBody(feedbackEmptyRequestSchema, FEEDBACK_EMPTY_SHAPE),
  async (c) => {
    const { id, fb } = c.req.valid('param');
    return answer(c, await tellShippedNow({ projectId: id, ref: fb, actor: actorOf(c) }));
  },
);

// the agent reporter, or the master acting for it, records why its confirm waits and until when (ISS-902)
feedbackRoutes.post(
  '/:id/feedback/:fb/confirm-wait',
  itemParam,
  READ,
  strictBody(feedbackConfirmWaitRequestSchema, FEEDBACK_CONFIRM_WAIT_SHAPE),
  async (c) => {
    const { id, fb } = c.req.valid('param');
    const body = c.req.valid('json');
    return answer(
      c,
      await confirmWaitFeedback({
        projectId: id,
        ref: fb,
        actor: actorOf(c),
        wait: { ...body, until: new Date(body.until) },
      }),
    );
  },
);

feedbackRoutes.post(
  '/:id/feedback/:fb/reopen',
  itemParam,
  READ,
  strictBody(feedbackReasonRequestSchema, FEEDBACK_REASON_SHAPE),
  async (c) => {
    const { id, fb } = c.req.valid('param');
    return answer(
      c,
      await reopenFeedback({
        projectId: id,
        ref: fb,
        actor: actorOf(c),
        reason: c.req.valid('json').reason,
      }),
    );
  },
);

feedbackRoutes.post(
  '/:id/feedback/:fb/clarification',
  itemParam,
  WRITE,
  strictBody(feedbackClarificationRequestSchema, FEEDBACK_CLARIFICATION_SHAPE),
  async (c) => {
    const { id, fb } = c.req.valid('param');
    const body = c.req.valid('json');
    return answer(
      c,
      await askClarification({
        projectId: id,
        ref: fb,
        actor: actorOf(c),
        prompt: body.prompt,
        needed: body.needed,
        recommended: body.recommended,
      }),
    );
  },
);

// a file onto an existing item (ISS-879): whoever may comment may attach; the answer names its id
feedbackRoutes.post(
  '/:id/feedback/:fb/attachments',
  itemParam,
  WRITE,
  strictBody(feedbackAttachmentRequestSchema, FEEDBACK_ATTACHMENT_SHAPE),
  holdChatWrite('attachment'),
  async (c) => {
    const { id, fb } = c.req.valid('param');
    const out = await addAttachment({
      projectId: id,
      ref: fb,
      actor: actorOf(c),
      ...c.req.valid('json'),
    });
    if (!out.ok) return refused(c, out.refusals, 'FEEDBACK_REFUSED');
    const body: FeedbackAttachResponse = {
      feedback: out.feedback,
      attachmentId: out.attachmentId,
    };
    return c.json(body, 201);
  },
);

feedbackRoutes.get(
  '/:id/feedback/:fb/attachments/:aid',
  attachmentParam,
  READ,
  noQuery,
  async (c) => {
    const { id, fb, aid } = c.req.valid('param');
    const actor = actorOf(c);
    const file = await attachmentBytes({
      projectId: id,
      ref: fb,
      attachmentId: aid,
      userId: actor.userId,
      agency: actor.agency,
    });
    if (!file) {
      throw new HTTPException(404, {
        message: `feedback ${fb} holds no attachment ${aid}`,
        cause: { code: 'NOT_FOUND' },
      });
    }
    if (!file.ok) return refused(c, [file.refusal], 'FEEDBACK_REFUSED');
    setInertAttachmentHeaders(c, file.mime, file.name);
    c.header('Cache-Control', 'private, no-store');
    return sendBytes(c, file.bytes);
  },
);

// one attachment deleted, the rest of the item kept (ISS-1327)
mountAttachmentDelete(feedbackRoutes);

feedbackRoutes.delete('/:id/feedback/:fb/reporter-data', itemParam, READ, async (c) => {
  const { id, fb } = c.req.valid('param');
  return answer(c, await redactReporterData({ projectId: id, ref: fb, actor: actorOf(c) }));
});

// the triage checklist door (REQ-34 BC-3) is served through this face like every other feedback route
export { feedbackChecklistRoutes } from './checklist-routes.js';
export { feedbackServerKeyDoor } from './server-key-door.js';
export { feedbackServerKeyRoutes } from './server-key-routes.js';
