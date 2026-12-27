// project_feedback: a BA's door onto a project's own feedback (FB-n) over /mcp (owner direction
// 2026-10-16: /mcp serves the product layer). Every action is a REST route's own service call —
// GET/POST /api/projects/:id/feedback, …/:fb, …/:fb/similar, …/:fb/clarification, …/:fb/attachments
// — and every read
// carries the progress block of the work the item was routed to (`product-progress.ts`).

import {
  createFeedbackRequestSchema,
  FEEDBACK_ATTACHMENT_SHAPE,
  FEEDBACK_KINDS,
  FEEDBACK_PHASES,
  FEEDBACK_SEVERITIES,
  type FeedbackSummary,
  feedbackAttachmentDeleteRequestSchema,
  feedbackAttachmentRequestSchema,
  feedbackClarificationRequestSchema,
} from '@forge/contracts/feedback';
import { z } from 'zod';
import {
  addAttachment,
  askClarification,
  createFeedback,
  deleteAttachment,
  detailAs,
  feedbackTargetSchema,
  listFeedbackAs,
  similarFeedbackAs,
  targetFieldsOf,
} from '../feedback/index.js';
import { forecastViewerOf, readFeedbackForecasts } from '../forecast/index.js';
import { principalAgency } from '../issues/index.js';
import { MCP_DOOR } from '../lib/data-egress.js';
import {
  type ContextScopedMcpToolFactory,
  type McpContext,
  refusedAnswer,
  sourceOf,
  zodToMcpSchema,
} from '../lib/tool.js';
import { ArgumentRefusal, keyArgument, need, zodArgumentRefusal } from '../lib/tool-args.js';
import { byRule, onResolved } from '../permissions/index.js';
import {
  type FeedbackReads,
  feedbackDetail,
  feedbackProgress,
  feedbackRow,
  issuesOfRequirements,
  liveRunsByIssue,
  requirementIdsOf,
  routedRequirements,
} from '../product-progress/index.js';
import { resolveEffectiveProjectId } from '../projects/index.js';
import { CARDS } from './feedback-tool.cards.js';

export const ACTIONS = [
  'list',
  'get',
  'progress',
  'similar',
  'submit',
  'clarify',
  'attach',
  'detach',
] as const;
const READS = ['list', 'get', 'progress', 'similar'] as const;
export const PROJECT_FEEDBACK_READ_ACTIONS: readonly string[] = READS;

const feedbackKey = z
  .string()
  .regex(/^FB-\d+$/, 'a feedback item is named by its key, FB-n')
  .describe('the feedback key, e.g. FB-12');

// submit names its one target in one field, as feedback.submit and the chat's door do: seven
// optional target fields read to a client as seven independent ones, so a call validated against the
// schema named none or two (FB-598)
const {
  requirement: _requirement,
  issue: _issue,
  release: _release,
  workflow: _workflow,
  endpoint: _endpoint,
  mockup: _mockup,
  screen: _screen,
  ...submitFields
} = createFeedbackRequestSchema.shape;

const SUBMIT_SHAPE = `{ kind: ${FEEDBACK_KINDS.join(' | ')}, title, target: { kind: requirement | issue | release | workflow | endpoint | mockup | screen, ref }, body?, severity?: ${FEEDBACK_SEVERITIES.join(' | ')}, whereSeen?, submitKey?, signalKey?, node?: { step } | { edge: { from, to, label? } } (with a workflow target only), writtenLang? }`;

const inputSchema = z.strictObject({
  action: z.enum(ACTIONS),
  projectId: z
    .uuid()
    .optional()
    .describe('the project; left out, the X-Forge-Project-Slug header or the token’s one project'),
  feedback: feedbackKey.optional(),
  phase: z.array(z.enum(FEEDBACK_PHASES)).min(1).optional().describe('list: keep these phases'),
  q: z.string().max(200).optional().describe('list: words the title holds'),
  ...submitFields,
  target: feedbackTargetSchema.optional(),
  requirement: keyArgument('REQ', 'a requirement').optional().describe('list: its feedback only'),
  kind: createFeedbackRequestSchema.shape.kind.optional(),
  title: createFeedbackRequestSchema.shape.title.optional(),
  ...feedbackClarificationRequestSchema.partial().shape,
  ...feedbackAttachmentRequestSchema.partial().shape,
  attachment: z.uuid().optional().describe('detach: the attachment’s id, as get lists it'),
  reason: feedbackAttachmentDeleteRequestSchema.shape.reason
    .optional()
    .describe('detach: why it is deleted'),
});

type Input = z.infer<typeof inputSchema>;

const DESCRIPTION = [
  "A project's own feedback (FB-n) — what people report or wish about that project's product — for a BA: read it, file it, ask its reporter, and tell them how the work it became is going. Feedback about Forge itself is the feedback door (feedback.submit).",
  'Every list row and get answer carries `progress` for the work the item was routed to (its issues, or the requirement it became; a duplicate reads its root’s): `running` (a run works on it right now), `runs` (unfinished runs: issue, state, step), `waitingOn` (who owes what: a triage, a release act, an answer), `work` (issues total, shipped, awaitingRelease, toDo) and `eta` — {estimate:true, likelyBy (p50), almostSurelyBy (p85), of: hands|landing, basis, confidence}, or {estimate:false, done, why} saying why no date can be given (not triaged yet, declined, answered, routed to a revision, no issue yet).',
  '`progress.says` is the block in one paragraph: tell it to the person, and never give a date the block does not hold.',
  'Actions.',
  'list {phase?: [new|triaged|planned|resolved|reopened|verified|declined], q?, requirement? (REQ-n)}: the items with phase, route, whom each waits on, and progress.',
  'get {feedback}: one in full — body, where seen, route and carriers, decisions, the open clarification and its answer, progress. NOT_FOUND when the project holds no such key.',
  'progress {feedback}: the progress block alone.',
  'similar {feedback}: the items nearest it, to spot a duplicate; not_embedded, provider_not_configured, failed or withheld_by_policy does not mean none is similar.',
  `submit ${SUBMIT_SHAPE}: file it as the person you speak for, at phase new. target is the one thing it is about: a requirement it touches is best (find it with requirements.similar; ref REQ-n), else an issue (ISS-n), a release (its version), a workflow (its flow slug), an endpoint (METHOD /path, a tool or a command the project serves), a mockup (MK-n) or a screen. A remark that fits none of them, about the product as a whole, names the screen it was met on in words ({ kind: screen, ref: "checkout page" }); a screen is where it was seen, so leave whereSeen out beside it. Send submitKey, a name of your own for this send: where the answer is lost (a timeout, a 500, 502 or 504), resend the same call and it answers the item already filed, repeat:true; the same key with other words is refused FEEDBACK_SUBMIT_KEY_REUSED.`,
  `attach {feedback, ${FEEDBACK_ATTACHMENT_SHAPE.slice(2, -2)}}: attach a file to an existing item, as anyone who may comment on it may; label approved_design marks a mockup a person approved. The bytes are base64; the type and size limits are an issue attachment's. Answers the new attachmentId; get lists every attachment, and uploads.fetch {data:{target:"feedback", attachmentId}} reads one.`,
  'detach {feedback, attachment, reason}: delete one attachment and its bytes, keeping the item’s other attachments and text; why is written on the item’s record. The item’s writer may, and anyone holding feedback.redact (project admin).',
  'clarify {feedback, prompt, needed, recommended}: ask the reporter one question; `needed` says what would settle it, `recommended` is the answer you recommend, which they send by one click. Ask every question you need; refused only when the item is past triage.',
  'Triage, decline, verify and retarget are not done here: triage is the project’s master’s, a person’s only on a strict project, on the Feedback page; this tool does none of them. Issues are never filed from here: triage routes an item to its work.',
  'A refusal answers { error: { code, message, refusals: [{ code, path, detail }] } } and writes nothing: tell the person the detail.',
].join(' ');

/** What describe tells of submit beyond its guide (REQ-78 BC-3). */
const DESCRIBE = {
  submit: {
    fields: {
      kind: 'required: bug (something broken or wrong), change_request (different behaviour of something that exists), idea (something new) or question',
      title: 'required: the problem or the wish, in the reporter’s words',
      target:
        'required, exactly one: { kind, ref }, the one thing the item is about; a requirement (ref REQ-n) is best',
      body: 'optional: what happens, where, what was expected and what happened instead',
    },
    example: {
      projectId: '<project uuid>',
      kind: 'bug',
      title: 'Reorder leaves the cart empty',
      body: 'Tapping Reorder on a past order shows an empty cart.',
      target: { kind: 'screen', ref: 'order history page' },
    },
  },
} as const;

const GRANT = {
  byAction: {
    list: 'projects:read',
    get: 'projects:read',
    progress: 'projects:read',
    similar: 'projects:read',
    submit: 'projects:write',
    clarify: 'projects:write',
    attach: 'projects:write',
    detach: 'projects:write',
  },
} as const;

// What each action needs, as its REST twin declares it on :id (feedback/routes.ts); the project is
// the projectId argument, else the slug header or the token's one project, so the handler resolves
// it and each service checks with requireDeclaredOn. attach stays on the amnesty: addAttachment
// answers NOT_FOUND for the item, then FEEDBACK_REFUSED naming project.write, both before the
// write a declaration would check
const THE_PROJECT =
  "the projectId argument, else the X-Forge-Project-Slug header or the token's one project";
const PERMISSION = {
  byAction: {
    list: onResolved('project.read', THE_PROJECT),
    get: onResolved('project.read', THE_PROJECT),
    progress: onResolved('project.read', THE_PROJECT),
    similar: onResolved('project.read', THE_PROJECT),
    submit: onResolved('project.write', THE_PROJECT),
    clarify: onResolved('project.write', THE_PROJECT),
    attach: byRule(
      'feedback/attachments.ts:addAttachment',
      'the item is found (NOT_FOUND), then project.write refused by name (FEEDBACK_REFUSED)',
    ),
    detach: byRule(
      'feedback/attachment-delete.ts:deleteAttachment',
      "project.read declared, then the item's writer or feedback.redact, refused by name (FEEDBACK_REFUSED)",
    ),
  },
} as const;

const actorOf = (ctx: McpContext) => ({
  userId: ctx.principal.userId,
  agency: principalAgency(ctx.principal),
});

/** Every item of the project as the door may show it; a refusal leaves as one. */
async function itemsOf(
  ctx: McpContext,
  projectId: string,
  query: Parameters<typeof listFeedbackAs>[2],
) {
  const out = await listFeedbackAs(actorOf(ctx), projectId, query, MCP_DOOR);
  if (!out.ok) return { refused: refusedAnswer(out.refusals, 'FEEDBACK_REFUSED') } as const;
  return { list: out.list } as const;
}

async function readsOf(
  ctx: McpContext,
  projectId: string,
  all: readonly FeedbackSummary[],
): Promise<FeedbackReads> {
  const actor = actorOf(ctx);
  const viewer = await forecastViewerOf(projectId, actor.userId);
  const [forecasts, runs, reqIds] = await Promise.all([
    readFeedbackForecasts(actor, projectId, viewer),
    liveRunsByIssue(projectId, actor.userId),
    requirementIdsOf(projectId, routedRequirements(all)),
  ]);
  const issues = await issuesOfRequirements(projectId, [...reqIds.values()]);
  return {
    asOf: forecasts.asOf,
    forecasts: new Map(forecasts.items.map((f) => [f.key, f])),
    runs,
    requirementIssues: new Map([...reqIds].map(([key, id]) => [key, issues.get(id) ?? []])),
    items: new Map(all.map((s) => [s.key, s])),
  };
}

async function list(ctx: McpContext, projectId: string, input: Input) {
  const filtered = input.phase !== undefined || input.q !== undefined || !!input.requirement;
  const shown = await itemsOf(ctx, projectId, {
    phases: input.phase,
    q: input.q,
    requirement: input.requirement,
  });
  if ('refused' in shown) return shown.refused;
  const all = filtered ? await itemsOf(ctx, projectId, {}) : shown;
  if ('refused' in all) return all.refused;
  const reads = await readsOf(ctx, projectId, all.list.feedback);
  const feedback = shown.list.feedback.map((s) => feedbackRow(s, feedbackProgress(s, reads)));
  return {
    feedback,
    returned: feedback.length,
    counts: shown.list.counts,
    sensitive: shown.list.sensitive,
    asOf: reads.asOf,
  };
}

async function readOne(ctx: McpContext, projectId: string, key: string) {
  const [view, all] = await Promise.all([
    detailAs(actorOf(ctx), projectId, key, MCP_DOOR),
    itemsOf(ctx, projectId, {}),
  ]);
  if ('refused' in all) return { refused: all.refused } as const;
  const reads = await readsOf(ctx, projectId, all.list.feedback);
  return { item: feedbackDetail(view, feedbackProgress(view, reads)) } as const;
}

async function get(ctx: McpContext, projectId: string, input: Input) {
  const one = await readOne(ctx, projectId, need(input, input.action, 'feedback').feedback);
  return 'refused' in one ? one.refused : { feedback: one.item };
}

async function progress(ctx: McpContext, projectId: string, input: Input) {
  const one = await readOne(ctx, projectId, need(input, input.action, 'feedback').feedback);
  if ('refused' in one) return one.refused;
  const { key, title, phase } = one.item;
  return { key, title, phase, progress: one.item.progress };
}

async function similar(ctx: McpContext, projectId: string, input: Input) {
  const key = need(input, input.action, 'feedback').feedback;
  return similarFeedbackAs(actorOf(ctx), projectId, key, MCP_DOOR);
}

/** The written item as get reads it, or the refusal that wrote nothing. */
async function written(
  ctx: McpContext,
  projectId: string,
  outcome: Awaited<ReturnType<typeof createFeedback>>,
) {
  if (!outcome.ok) return refusedAnswer(outcome.refusals, 'FEEDBACK_REFUSED');
  const one = await readOne(ctx, projectId, outcome.feedback.key);
  if ('refused' in one) return one.refused;
  return {
    ...(outcome.created ? { created: true } : {}),
    ...(outcome.repeat ? { repeat: true } : {}),
    ...(outcome.duplicateCheck ? { duplicateCheck: outcome.duplicateCheck } : {}),
    feedback: one.item,
  };
}

async function submit(ctx: McpContext, projectId: string, input: Input) {
  const {
    action: _a,
    projectId: _p,
    feedback: _f,
    phase: _ph,
    q: _q,
    prompt: _pr,
    needed: _n,
    name: _name,
    mime: _mime,
    contentBase64: _bytes,
    redacted: _red,
    label: _label,
    requirement: _requirement,
    target,
    ...rest
  } = input;
  const misplaced = (
    [
      ['prompt', 'clarify'],
      ['needed', 'clarify'],
      ['name', 'attach'],
      ['mime', 'attach'],
      ['contentBase64', 'attach'],
      ['redacted', 'attach'],
      ['label', 'attach'],
    ] as const
  ).filter(([k]) => input[k] !== undefined);
  if (misplaced.length > 0) {
    throw new ArgumentRefusal(
      misplaced.map(([k, owner]) => ({
        path: `/${k}`,
        fault: `${k} belongs to ${owner}, not submit`,
      })),
    );
  }
  if (input.requirement !== undefined) {
    throw new ArgumentRefusal([
      {
        path: '/requirement',
        fault:
          'requirement filters list; submit names a requirement as its target: { kind: requirement, ref: "REQ-n" }',
      },
    ]);
  }
  const { target: named } = need({ target }, 'submit', 'target');
  const request = createFeedbackRequestSchema.safeParse({ ...rest, ...targetFieldsOf(named) });
  if (!request.success) throw zodArgumentRefusal(request.error);
  return written(
    ctx,
    projectId,
    await createFeedback({ projectId, actor: actorOf(ctx), request: request.data }),
  );
}

async function clarify(ctx: McpContext, projectId: string, input: Input) {
  const ref = need(input, input.action, 'feedback').feedback;
  const body = feedbackClarificationRequestSchema.safeParse({
    prompt: input.prompt,
    needed: input.needed,
    recommended: input.recommended,
  });
  if (!body.success) throw zodArgumentRefusal(body.error);
  return written(
    ctx,
    projectId,
    await askClarification({ projectId, ref, actor: actorOf(ctx), ...body.data }),
  );
}

/** A file onto an existing item (ISS-879): its id, and the attachment as get lists it. */
async function attach(ctx: McpContext, projectId: string, input: Input) {
  const ref = need(input, input.action, 'feedback').feedback;
  const body = feedbackAttachmentRequestSchema.safeParse({
    name: input.name,
    mime: input.mime,
    contentBase64: input.contentBase64,
    redacted: input.redacted,
    label: input.label,
  });
  if (!body.success) throw zodArgumentRefusal(body.error);
  const out = await addAttachment({ projectId, ref, actor: actorOf(ctx), ...body.data });
  if (!out.ok) return refusedAnswer(out.refusals, 'FEEDBACK_REFUSED');
  const one = await readOne(ctx, projectId, out.feedback.key);
  if ('refused' in one) return one.refused;
  return {
    attachmentId: out.attachmentId,
    attachment: one.item.attachments.find((a) => a.id === out.attachmentId) ?? null,
    feedback: one.item,
  };
}

/** One attachment deleted by its id, with why on the item's record (ISS-1327); the item as it stands. */
async function detach(ctx: McpContext, projectId: string, input: Input) {
  const ref = need(input, input.action, 'feedback').feedback;
  const attachmentId = need(input, input.action, 'attachment').attachment;
  const reason = need(input, input.action, 'reason').reason;
  return written(
    ctx,
    projectId,
    await deleteAttachment({ projectId, ref, attachmentId, reason, actor: actorOf(ctx) }),
  );
}

const LOOSE_TARGETS = ['issue', 'release', 'workflow', 'endpoint', 'mockup', 'screen'] as const;

/** A submit naming its target the REST body's way, refused by name with the one field it takes. */
function looseTargetRefusal(args: Record<string, unknown>) {
  if (args.action !== 'submit') return;
  const named = LOOSE_TARGETS.filter((k) => args[k] !== undefined);
  if (named.length === 0) return;
  throw new ArgumentRefusal(
    named.map((k) => ({
      path: `/${k}`,
      fault: `${k} is a target, and submit takes its one target as target: { kind: ${k}, ref }`,
    })),
  );
}

const HANDLERS = { list, get, progress, similar, submit, clarify, attach, detach } as const;

export const projectFeedbackMcpTool: ContextScopedMcpToolFactory = (ctx) => ({
  name: 'project_feedback',
  reach: 'project',
  route: '/api/projects',
  grant: GRANT,
  permission: PERMISSION,
  description: DESCRIPTION,
  inputSchema: zodToMcpSchema(inputSchema),
  actionDescribe: DESCRIBE,
  cards: CARDS,
  source: sourceOf(import.meta.url),
  handler: async (args) => {
    looseTargetRefusal(args);
    const input = inputSchema.parse(args);
    const projectId = await resolveEffectiveProjectId(ctx, input.projectId);
    return HANDLERS[input.action](ctx, projectId, input);
  },
});
