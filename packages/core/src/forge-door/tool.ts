// forge_feedback: feedback about Forge itself (REQ-47), from any project, filed as the caller's own
// account into the project the instance names as Forge's home. A project's own feedback is
// project_feedback. Every action calls what its REST twin under /api/forge/feedback calls.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import {
  DOOR_REF_SHAPE,
  DOOR_REPORT_SHAPE,
  DOOR_REPORT_VERDICTS,
  doorReportRequestSchema,
} from '@forge/contracts/door-use';
import {
  type ForgeFeedbackRequest,
  forgeFeedbackRequestSchema,
  forgeFeedbackTargetSchema,
  whereSeenOf,
} from '@forge/contracts/forge-feedback';
import { z } from 'zod';
import { principalAgency } from '../issues/index.js';
import { MCP_DOOR } from '../lib/data-egress.js';
import type { Refusal } from '../lib/refusal.js';
import {
  type ContextScopedMcpToolFactory,
  type McpContext,
  refusedAnswer,
  sourceOf,
  zodToMcpSchema,
} from '../lib/tool.js';
import { need } from '../lib/tool-args.js';
import { byRule, permissionless } from '../permissions/index.js';
import { findProjectIdBySlug } from '../projects/index.js';
import { reportDoor } from './door-report.js';
import {
  type Answer,
  type ForgeDoorCaller,
  fencedProjectOfCredential,
  getForgeFeedback,
  listOwnForgeFeedback,
  replyForgeFeedback,
  settleForgeFeedback,
  submitForgeFeedback,
} from './service.js';
import { FEEDBACK_CARDS } from './tool.cards.js';

const ACTIONS = ['submit', 'list', 'get', 'progress', 'verify', 'reopen', 'reply', 'door'] as const;
export const FORGE_FEEDBACK_READ_ACTIONS: readonly string[] = ['list', 'get', 'progress'];

// where it was met is ONE field, `target`, never the REST body's `whereSeen` beside other optional
// ones: a model fills every optional property it is shown, so the input names as few as it can
const { whereSeen: _whereSeen, ...request } = forgeFeedbackRequestSchema.shape;

const inputSchema = z.strictObject({
  action: z.enum(ACTIONS),
  feedback: z
    .string()
    .regex(/^FB-\d{1,9}$/, 'a feedback item is named by its key, FB-n')
    .optional()
    .describe('get, progress, verify, reopen, reply: the item, FB-n'),
  evidence: z
    .string()
    .max(4_000)
    .optional()
    .describe(
      'verify, reopen: what you ran against the shipped build and what you saw; reply: what the answer leaves open, with what you ran and saw. An agent always sends it',
    ),
  ...request,
  kind: request.kind.optional(),
  title: request.title.optional(),
  target: forgeFeedbackTargetSchema
    .optional()
    .describe(
      'submit: the ONE place in Forge it was met — { kind: command, ref: "forge claim --next" }; kind is page (a web address), command, route (METHOD /path), tool (an MCP tool), guide, skill or other',
    ),
  verdict: z
    .enum(DOOR_REPORT_VERDICTS)
    .optional()
    .describe(
      'door: did_not_help (it did not do what you needed), unclear (its teaching did not say when or how), missing (no door does it)',
    ),
  door: doorReportRequestSchema.shape.door.describe(
    'door: the action, route or teaching it is about (`support.member`, `POST /api/projects/:id/feedback`, `guide:agent-setup`, `lesson:103`); for missing, the nearest door or none',
  ),
  what: doorReportRequestSchema.shape.what
    .optional()
    .describe('door: what you were doing, what you reached for, and what it did or lacked'),
});

type Input = z.infer<typeof inputSchema>;

const ITEM_ROW =
  "the item's row decides: its reporter, an agent reporter's master, or a member of Forge's home project; another answers not found";

// read off the schemas the input takes, so the description never names a value the input refuses
// or leaves out one it takes
const oneOf = (values: readonly string[]) => values.join(' | ');
const SUBMIT_SHAPE = `{ kind: ${oneOf(request.kind.options)}, title, target: { kind: ${oneOf(forgeFeedbackTargetSchema.shape.kind.options)}, ref }, body?, severity?: ${oneOf(request.severity.unwrap().options)}, signalKey?, clientVersion?, from?: { project?, issue?, run? } (uuids), writtenLang?: ${oneOf(request.writtenLang.unwrap().options)} }`;

/**
 * A submit call as the REST body it stands for, or the refusal naming each field that cannot stand:
 * judged whole before anything is read or written, so a call is corrected rather than half-filed.
 */
export function forgeSubmitRequestOf(
  input: Omit<Input, 'action'>,
): { ok: true; request: ForgeFeedbackRequest } | { ok: false; refusals: Refusal[] } {
  const { feedback, target, evidence, ...rest } = input;
  const refusals: Refusal[] = [];
  if (evidence !== undefined) {
    refusals.push({
      code: 'BAD_REQUEST',
      path: '/evidence',
      detail:
        'evidence confirms, reopens or replies to an item; submit files a new report, so leave it out',
    });
  }
  if (feedback !== undefined) {
    refusals.push({
      code: 'BAD_REQUEST',
      path: '/feedback',
      detail:
        'feedback names an item to get or progress; submit files a new report, so leave it out',
    });
  }
  if (!target) {
    refusals.push({
      code: 'BAD_REQUEST',
      path: '/target',
      detail: `submit names where in Forge it was met: ${SUBMIT_SHAPE}`,
    });
  }
  const parsed = forgeFeedbackRequestSchema.safeParse({
    ...rest,
    ...(target ? { whereSeen: whereSeenOf(target) } : { whereSeen: '-' }),
  });
  if (!parsed.success) {
    for (const i of parsed.error.issues) {
      const path = i.path[0] === 'whereSeen' ? '/target/ref' : `/${i.path.join('/')}`;
      refusals.push({ code: 'BAD_REQUEST', path, detail: i.message });
    }
  }
  if (refusals.length > 0 || !parsed.success) return { ok: false, refusals };
  return { ok: true, request: parsed.data };
}

const DESCRIPTION = [
  'Feedback about Forge itself — its CLI, routes, MCP tools, guides, web app or pipeline — from any project you work in.',
  'It is filed into Forge’s own home project as you (your own account, person or agent), whether or not you are a member there; it never writes into the project you work in. A project’s own feedback is project_feedback.',
  `submit ${SUBMIT_SHAPE}: file it. A box credential’s live session names the project, issue and run it came from (its job’s, or its declared run’s); from names them otherwise. A report whose signalKey (absent: its kind and title) an open item already holds is added to that item as an occurrence, never filed twice — the answer says created:false.`,
  'list: the items you reported, each with phase, origin and `progress` (whether work runs, who it waits on, and the forecast or why there is none; repeat `progress.says`, never a date it does not hold).',
  'get {feedback}: one item you reported (a member of the home project reads any, and an agent reporter’s master reads its items), with `told` — what its triage told you: the answer, the decline note, the clarification asked and the release its fix shipped in, each null until told — and `shipEvidence` once its work shipped: the violated criterion’s verdict on the running build and its clip. progress {feedback}: its progress block alone.',
  'verify {feedback, evidence} and reopen {feedback, evidence}: once its work shipped (phase resolved) and its progress waits on you, confirm the fix or reopen the item, as its reporter or, for an agent reporter, as the master of the project it reported from. evidence is what you ran against the shipped build and what you saw; an agent is refused FEEDBACK_EVIDENCE_REQUIRED without it, and FORGE_FEEDBACK_NOT_YOURS on an item another account filed.',
  'reply {feedback, evidence}: once the item stands on an answer, reply to it once, with what it leaves open; the item goes back to triage as a reopen does, and the next answer names your reply. A second reply to one answer is FEEDBACK_REPLY_SPENT, an item with no answer standing FEEDBACK_REPLY_NO_ANSWER.',
  `door { verdict, door?, what, from? }: when a door or a piece of teaching failed you, say so here, at the moment it happens. verdict is ${DOOR_REPORT_VERDICTS.join(' | ')}; door names ${DOOR_REF_SHAPE} (for missing, the nearest door, or leave it out); what is what you were doing and what it did or lacked. It is filed as feedback about Forge on the feature that owns that door, and a second agent meeting the same gap adds to the one item. Unknown doors are refused DOOR_REPORT_UNKNOWN_DOOR with the actions that door serves.`,
  'FORGE_HOME_NOT_SET: this instance names no home project, and nothing was written. A refusal answers { error: { code, message, refusals: [{ code, path, detail }] } } and writes nothing.',
].join(' ');

/** When an agent reaches for this door's two filings (ISS-1251): a defect it met, or a door that failed it. */
const CARDS = {
  submit: {
    purpose:
      'Reports to Forge itself, as your own account: a complaint about your work, a gap you met, an improvement or a lesson worth keeping.',
    situations: [
      {
        when: 'the owner or a person in the room complains about your work or corrects it: wrong, slow, unclear, not done',
        do: 'file it at once as kind bug with target { kind: other, ref: the matter }, citing the message by who wrote it and when, what they expected and what happened',
        watch:
          'a complaint answered in the room and filed nowhere is a lesson lost: the answer and the filing are both yours',
      },
      {
        when: 'your own case shows a Forge gap: a tool that is missing, a refusal with no way on, a command, route, guide or rule that did less than it should or misled you',
        do: 'file it with the one place you met it as target (over REST, whereSeen), before you work around it',
      },
      {
        when: 'you see, while working, something worth fixing, improving or keeping for every project',
        do: 'file it as kind idea or change_request with the same fields, naming the lesson and where it applies',
      },
      {
        when: 'you submit, and its answer may be lost: a timeout, a 500, 502 or 504',
        do: 'send a signalKey, and resend the same call with it: it lands on the item already filed, never a second one',
      },
    ],
    practice: [
      'One matter, one signalKey, worded the same each time (`room:<what went wrong>`): a repeat on an open item adds an occurrence, so a second complaint on it is never a new item.',
      'Body: the message by who wrote it and when, what was expected, what happened; never a quote of a person’s private words, and no secret.',
      'Filing is yours alone: never tell the room you filed it and never ask a person to file; they hear your answer to their need.',
    ],
    example: {
      kind: 'bug',
      title: 'A room reply did not send the file the owner asked for',
      target: { kind: 'other', ref: 'room reply: file asked for was not sent' },
      signalKey: 'room:file-asked-not-sent',
      body: 'The owner, 2026-12-04 09:10, asked for the file in the thread; expected the file posted, the reply gave a path.',
    },
    restExample: {
      kind: 'bug',
      title: 'A room reply did not send the file the owner asked for',
      whereSeen: 'other room reply: file asked for was not sent',
      signalKey: 'room:file-asked-not-sent',
      body: 'The owner, 2026-12-04 09:10, asked for the file in the thread; expected the file posted, the reply gave a path.',
    },
    redFlag:
      'A complaint, a refusal or a lesson answered or worked around in silence, so the next agent meets it again and nobody hears.',
    family: 'forge-feedback',
    audience: ['master', 'run', 'person'],
    scenarios: [
      'a Forge defect worked around in silence',
      'an owner complaint answered in the room and filed nowhere',
    ],
  },
  door: {
    purpose: 'Tells the feature that owns a door or a piece of teaching that it failed you.',
    situations: [
      {
        when: 'you reached for a door and it did not do what you needed',
        do: 'report it did_not_help, naming the door and what you were doing',
      },
      {
        when: 'a guide, lesson or brief line left you guessing when or how to use something',
        do: 'report it unclear, naming that teaching',
      },
      {
        when: 'you looked for a door that does what you need and found none',
        do: 'report it missing, naming the nearest door if there is one',
      },
    ],
    practice: [
      'Report at the moment it happens, in one call; the same door and verdict from another agent adds to the one item.',
    ],
    example: {
      verdict: 'unclear',
      door: 'guide:agent-setup',
      what: 'It names the routes but not when to recall memory before a design.',
    },
    redFlag:
      'Giving up on a door, or guessing around it, without saying so: the feature never learns it failed.',
    family: 'forge-feedback',
    audience: ['master', 'run'],
    scenarios: ['a door report naming no door the catalog serves: DOOR_REPORT_UNKNOWN_DOOR'],
  },
  ...FEEDBACK_CARDS,
} satisfies Record<string, CapabilityCardBody>;

const GRANT = {
  byAction: {
    submit: 'forge-feedback:write',
    list: 'forge-feedback:read',
    get: 'forge-feedback:read',
    progress: 'forge-feedback:read',
    verify: 'forge-feedback:write',
    reopen: 'forge-feedback:write',
    reply: 'forge-feedback:write',
    door: 'forge-feedback:write',
  },
} as const;

/**
 * The caller as the Forge door reads them, as REST reads them (`routes.ts:callerOf`): their account,
 * their box and the one project their credential is fenced to; and, on MCP, the project the
 * connection names, which every other tool resolves its project from.
 */
async function callerOf(ctx: McpContext): Promise<ForgeDoorCaller> {
  const slug = ctx.projectSlug;
  return {
    userId: ctx.principal.userId,
    agency: principalAgency(ctx.principal),
    deviceId: ctx.principal.deviceId,
    boundProjectId: fencedProjectOfCredential() ?? ctx.boundProjectId ?? null,
    named: slug ? { slug, id: await findProjectIdBySlug(slug) } : null,
  };
}

const PROJECT_DOOR: Refusal = {
  code: 'FORGE_FEEDBACK_PROJECT_DOOR',
  path: '/projectId',
  detail:
    "forge_feedback files feedback about Forge itself into Forge's own home project, never into a project you name, so it takes no projectId; a project's own feedback is filed with project_feedback. To say which project this report came from, send from.project.",
};

/** The call's input, or each argument that cannot stand refused by name with the valid shape. */
function inputOf(
  args: Record<string, unknown>,
): { ok: true; input: Input } | { ok: false; refusals: Refusal[] } {
  const { projectId, ...rest } = args;
  const refusals: Refusal[] = projectId === undefined ? [] : [PROJECT_DOOR];
  const parsed = inputSchema.safeParse(rest);
  if (!parsed.success) {
    for (const i of parsed.error.issues) {
      refusals.push({
        code: 'BAD_REQUEST',
        path: `/${i.path.join('/')}`,
        detail: `${i.message}; forge_feedback takes { action: ${ACTIONS.join(' | ')}, feedback? } and, to submit, ${SUBMIT_SHAPE}`,
      });
    }
  }
  if (refusals.length > 0 || !parsed.success) return { ok: false, refusals };
  return { ok: true, input: parsed.data };
}

const out = <T>(answer: Answer<T>) =>
  answer.ok ? answer.value : refusedAnswer(answer.refusals, 'FORGE_FEEDBACK_REFUSED');

async function submit(ctx: McpContext, input: Input) {
  const { action: _a, ...rest } = input;
  const judged = forgeSubmitRequestOf(rest);
  if (!judged.ok) return refusedAnswer(judged.refusals, 'FORGE_FEEDBACK_REFUSED');
  return out(await submitForgeFeedback(await callerOf(ctx), judged.request, MCP_DOOR));
}

async function progress(ctx: McpContext, input: Input) {
  const one = await getForgeFeedback(
    await callerOf(ctx),
    need(input, input.action, 'feedback').feedback,
    MCP_DOOR,
  );
  if (!one.ok) return out(one);
  const { key, title, phase } = one.value;
  return { key, title, phase, progress: one.value.progress };
}

/** A door report, judged by its own request: the flat input's other fields are not its. */
async function door(ctx: McpContext, input: Input) {
  const { verdict, door: ref, what, from } = input;
  const parsed = doorReportRequestSchema.safeParse({ verdict, door: ref, what, from });
  if (!parsed.success) {
    return refusedAnswer(
      parsed.error.issues.map((i) => ({
        code: 'BAD_REQUEST',
        path: `/${i.path.join('/')}`,
        detail: `${i.message}; door takes ${DOOR_REPORT_SHAPE}`,
      })),
      'FORGE_FEEDBACK_REFUSED',
    );
  }
  return out(await reportDoor(await callerOf(ctx), parsed.data, MCP_DOOR));
}

const HANDLERS = {
  submit,
  door,
  list: async (ctx: McpContext) => out(await listOwnForgeFeedback(await callerOf(ctx), MCP_DOOR)),
  get: async (ctx: McpContext, input: Input) =>
    out(
      await getForgeFeedback(
        await callerOf(ctx),
        need(input, input.action, 'feedback').feedback,
        MCP_DOOR,
      ),
    ),
  progress,
  verify: async (ctx: McpContext, input: Input) =>
    out(
      await settleForgeFeedback(
        await callerOf(ctx),
        need(input, input.action, 'feedback').feedback,
        'verified',
        input.evidence,
        MCP_DOOR,
      ),
    ),
  reopen: async (ctx: McpContext, input: Input) =>
    out(
      await settleForgeFeedback(
        await callerOf(ctx),
        need(input, input.action, 'feedback').feedback,
        'reopened',
        input.evidence,
        MCP_DOOR,
      ),
    ),
  reply: async (ctx: McpContext, input: Input) =>
    out(
      await replyForgeFeedback(
        await callerOf(ctx),
        need(input, input.action, 'feedback').feedback,
        input.evidence,
        MCP_DOOR,
      ),
    ),
} as const;

export const forgeFeedbackTool: ContextScopedMcpToolFactory = (ctx) => ({
  name: 'forge_feedback',
  reach: 'project',
  route: '/api/forge/feedback',
  grant: GRANT,
  description: DESCRIPTION,
  inputSchema: zodToMcpSchema(inputSchema),
  cards: CARDS,
  source: sourceOf(import.meta.url),
  actionDescribe: {
    submit: {
      example: {
        kind: 'bug',
        title: 'The design door’s describe names no document schema',
        target: { kind: 'tool', ref: 'forge_describe' },
      },
    },
  },
  // the REST twins declare the same (forge-door/routes.ts). get, progress, verify, reopen and reply
  // are declared by the rule that decides them: who may read or settle an item depends on the row
  // (its reporter, an agent reporter's master, or a member of the home project)
  permission: {
    byAction: {
      submit: permissionless(
        'self',
        "an item about Forge, filed as the caller's own into Forge's home project, which takes no permission there",
      ),
      list: permissionless('self', 'the items the caller reported'),
      door: permissionless(
        'self',
        "a report that a door failed the caller, filed as the caller's own into Forge's home project",
      ),
      get: byRule('forge-door/service.ts:getForgeFeedback', ITEM_ROW),
      progress: byRule('forge-door/service.ts:getForgeFeedback', ITEM_ROW),
      verify: byRule('forge-door/service.ts:settleForgeFeedback', ITEM_ROW),
      reopen: byRule('forge-door/service.ts:settleForgeFeedback', ITEM_ROW),
      reply: byRule('forge-door/service.ts:replyForgeFeedback', ITEM_ROW),
    },
  },
  handler: async (args) => {
    const read = inputOf(args);
    if (!read.ok) return refusedAnswer(read.refusals, 'FORGE_FEEDBACK_REFUSED');
    return HANDLERS[read.input.action](ctx, read.input);
  },
});
