// `forge_cases`: the case conversation record's door for a master, the owner, the orchestrator and an
// MCP client (ISS-1536 phase 2, REQ-110). Each action calls what its REST route calls
// (`cases/routes.ts`), so a case the room agent opened and said in through `support.case_say` is the
// one read, said in and given a seat here, and the same refusals answer by name. A case is internal:
// nothing here, and nothing behind it, mirrors it into an outside chat.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import {
  CASE_REFUSAL_CODES,
  CASE_ROLES,
  CASE_SEAT_PROJECT_READ,
  CASE_STATES,
  CASES_TOOL_ACTIONS,
  JOIN_CASE_SHAPE,
  joinCaseRequestSchema,
  OPEN_CASE_SHAPE,
  openCaseRequestSchema,
  SAY_CASE_SHAPE,
  sayCaseRequestSchema,
} from '@forge/contracts/cases';
import { z } from 'zod';
import {
  type CaseActor,
  joinCase,
  listCases,
  openCase,
  readCase,
  sayInCase,
} from '../cases/index.js';
import { principalAgency } from '../issues/index.js';
import { type ContextScopedMcpToolFactory, sourceOf, zodToMcpSchema } from '../lib/tool.js';
import { need } from '../lib/tool-args.js';
import { byRule, onArg } from '../permissions/index.js';
import { parseArgs, settled } from './args.js';

const FALLBACK = CASE_REFUSAL_CODES[0];

const input = z.strictObject({
  action: z.enum(CASES_TOOL_ACTIONS),
  projectId: z.uuid().optional().describe('list, open: the project the case belongs to'),
  caseId: z.uuid().optional().describe('read, say, join: the case'),
  state: z.enum(CASE_STATES).optional().describe('list: only cases in this state'),
  waitingOn: z.enum(CASE_ROLES).optional().describe('list: only cases waiting on this seat'),
  after: z.number().int().min(0).optional().describe('read: only the messages past this number'),
  as: z.enum(CASE_ROLES).optional().describe('open, say, join: the seat you speak as'),
  asProjectId: z.uuid().optional().describe('say, join: the project a peer_master acts for'),
  title: z.string().optional().describe('open: the need in a line'),
  message: z.string().optional().describe('open: the first message'),
  body: z.string().optional().describe('say: your message'),
  seats: openCaseRequestSchema.shape.seats.describe('open: other seats, each { role, projectId? }'),
  order: openCaseRequestSchema.shape.order.describe(
    'open: a server order waiting for approval; seats its approver, and the case ends with its decision',
  ),
  seat: joinCaseRequestSchema.shape.seat
    .optional()
    .describe('join: the seat to add, { role, projectId? }'),
  waitOn: sayCaseRequestSchema.shape.waitOn.describe(
    'open, say: hand the case to a seat { role, projectId? }',
  ),
  options: sayCaseRequestSchema.shape.options.describe(
    'with waitOn the owner: each { label, detail? }',
  ),
  recommendation: z.string().optional().describe('with waitOn the owner: the one you recommend'),
  followUpAt: z
    .string()
    .optional()
    .describe('open, say: when whoever holds the case looks again (ISO time)'),
  resolve: sayCaseRequestSchema.shape.resolve.describe('say: { outcome } ends the case'),
  answeredIn: sayCaseRequestSchema.shape.answeredIn,
  overtaken: sayCaseRequestSchema.shape.overtaken,
  takeUp: sayCaseRequestSchema.shape.takeUp,
  withdraw: sayCaseRequestSchema.shape.withdraw,
});
type Input = z.infer<typeof input>;

const SHAPE =
  '{ action, projectId?, caseId?, state?, waitingOn?, after?, as?, asProjectId?, title?, message?, body?, seats?, order?, seat?, waitOn?, options?, recommendation?, followUpAt?, resolve?, answeredIn?, overtaken?, takeUp?, withdraw? }';

const DESCRIPTION = `A case: one need talked through inside Forge by its seats (asker, room agent, master, owner, another project's master, the approver of a waiting server order), with an ordered log, a state and a follow-up time. The room agent works the same case with support.case_say, case_read and case_wait.
- action=list { projectId, state?: ${CASE_STATES.join(' | ')}, waitingOn?: a seat }: the project's cases, latest moved first.
- action=read { caseId, after? }: one case with its seats and log, only the messages past \`after\`.
- action=open { projectId, title, as, message, seats?, order?, waitOn?, options?, recommendation?, followUpAt? }: a new case, you speaking as a seat you hold, ${OPEN_CASE_SHAPE}.
- action=say { caseId, as, asProjectId?, body, waitOn?, options?, recommendation?, followUpAt?, resolve?, answeredIn?, overtaken?, takeUp?, withdraw? }: ${SAY_CASE_SHAPE}. A case waiting on a seat is moved only by that seat, save that the seat that raised the wait takes it back with withdraw; waiting on the owner carries options and a recommendation.
- action=join { caseId, as, asProjectId?, seat }: ${JOIN_CASE_SHAPE}.
Refusals name the rule: ${CASE_REFUSAL_CODES.join(', ')}.`;

const CARDS = {
  list: {
    purpose: 'Lists a project’s cases, latest moved first, by state or by the seat they wait on.',
    situations: [
      {
        when: 'you are a master or the owner and want to know which needs are open, or what waits on you',
        do: 'list with waitingOn set to your seat (master, owner); a resolved case carries its outcome',
      },
    ],
    practice: ['Read a case before you say in it: the log is the whole of the need.'],
    example: { projectId: '<project uuid>', waitingOn: 'master' },
    redFlag:
      'Attaching to a master’s pane, or asking the room agent, for what a case already holds.',
    family: 'product.ask',
    audience: ['master', 'person'],
    scenarios: ['an owner attached to a master pane to answer a case (list)'],
  },
  read: {
    purpose: 'Reads one case with its seats and ordered log.',
    situations: [
      {
        when: 'a case waits on you, or you come back to one',
        do: 'read it; after keeps only the messages past the number you last saw',
      },
    ],
    practice: ['The log carries options and a recommendation where the case waits on the owner.'],
    example: { caseId: '<case uuid>', after: 2 },
    redFlag: 'Answering a case from the room’s thread, without reading its log.',
    family: 'product.ask',
    audience: ['master', 'person'],
    scenarios: ['an owner attached to a master pane to answer a case (read)'],
  },
  open: {
    purpose: 'Opens a case for one need and says its first message, as a seat you hold.',
    situations: [
      {
        when: 'a need takes rounds with another seat: a clarification, a decision, a follow-up',
        do: 'open it as master or owner with the first message; seats adds the others, waitOn hands it on at once',
      },
      {
        when: 'a server order you placed waits for approval and its approvers have not acted',
        do: 'open it as master with order (the command id) and waitOn { role: approver }: the people who may approve it are told, and the case ends once the order is approved, refused or withdrawn',
      },
      {
        when: 'the need is another project’s too, and you seat its master',
        do: `seat it as { role: peer_master, projectId }: ${CASE_SEAT_PROJECT_READ}`,
      },
    ],
    practice: [
      'One case is one need; open a new one for a new need.',
      'Saying as a seat needs the grant that seat carries on its project: project.write, project.admin for the owner, and servers.approve plus a place in the machine’s approver set for the approver.',
      'Core already tells an order’s approvers once at once and once at 30 minutes: open the approver case for what that notice cannot carry, not to repeat it.',
    ],
    example: {
      projectId: '<project uuid>',
      title: 'Which export the size fix covers',
      as: 'master',
      message: 'The size fix covers new exports only. Do old files need a re-export?',
      seats: [{ role: 'room_agent' }],
      waitOn: { role: 'room_agent' },
    },
    restExample: {
      title: 'Which export the size fix covers',
      as: 'master',
      message: 'The size fix covers new exports only. Do old files need a re-export?',
      seats: [{ role: 'room_agent' }],
      waitOn: { role: 'room_agent' },
    },
    redFlag: 'A second case for the need an open one already holds.',
    family: 'product.ask',
    audience: ['master', 'person'],
    scenarios: ['an owner attached to a master pane to answer a case (open)'],
  },
  say: {
    purpose: 'Says one message in a case as a seat, and may wait on another seat or resolve it.',
    situations: [
      {
        when: 'a case waits on you, or you have the next round, a decision to ask the owner, or its outcome',
        do: 'say as your seat; waitOn hands the case on, resolve { outcome } ends it with what the room agent tells the person',
        watch:
          'waiting on the owner carries at least two options and your recommendation, so he decides from them',
      },
      {
        when: 'a wait you raised no longer holds, as when its premise proved false',
        do: 'say as the seat that raised it with withdraw { reason, evidence }: the wait and its follow-up end, the case stays open on you, and nobody is nagged for it',
        watch:
          'only the seat that raised the current wait withdraws it, and it is not the owner’s answer; say the next move (waitOn or resolve) in a later message',
      },
      {
        when: 'the record shows a wait on another seat overtaken (its issues closed, a key rotated, the question answered elsewhere), the asker or the room agent included',
        do: 'say as master with overtaken { evidence } naming those records: the wait ends, its follow-up clears and it leaves your pass brief; resolve the case in a later message once its need is settled',
        watch: 'only the case’s own master records it, and only on a case that waits on a seat',
      },
      {
        when: 'later events overtook a wait of yours on the owner',
        do: 'say as master with overtaken { evidence }: it stops his reminders and takes the wait off his Needs you, listed there as overtaken for him to take up',
        watch:
          'overtaken { evidence } closes nothing: the case stays open and waiting on him until resolve with answeredIn closes it',
      },
    ],
    practice: [
      'Only the seat the case waits on moves it; any other say is added to the log.',
      'Only resolve with answeredIn (the log entry holding his answer) closes a wait on the owner, and with it the case.',
      'The room hears the outcome from its agent, in its own words: write it as a sentence the agent can give.',
    ],
    example: {
      caseId: '<case uuid>',
      as: 'master',
      body: 'I asked you to choose a re-export, but the export never dropped the column.',
      withdraw: { reason: 'The premise was false.', evidence: 'ISS-41' },
    },
    redFlag:
      'Resolving a case with no outcome, or leaving a wait you raised on a false premise to nag its seat.',
    family: 'product.ask',
    audience: ['master', 'person'],
    scenarios: [
      'an owner attached to a master pane to answer a case (say)',
      'a master took a wait on the owner recorded overtaken for a closed case (say)',
      'a master closed an asker wait the record overtook (say)',
    ],
  },
  join: {
    purpose: 'Seats another participant on a case, such as another project’s master.',
    situations: [
      {
        when: 'the work crosses into another project, or the owner has to answer',
        do: 'join the seat as a seat already on the case; a peer_master names its own project',
      },
    ],
    practice: ['A seat is added once: CASE_SEAT_TAKEN names a repeat.'],
    example: {
      caseId: '<case uuid>',
      as: 'master',
      seat: { role: 'peer_master', projectId: '<project uuid>' },
    },
    redFlag:
      'Telling another project’s master in a message that does not seat it: it reads nothing it holds no seat on.',
    family: 'product.ask',
    audience: ['master', 'person'],
    scenarios: ['an owner attached to a master pane to answer a case (join)'],
  },
} satisfies Record<(typeof CASES_TOOL_ACTIONS)[number], CapabilityCardBody>;

const actorOf = (ctx: Parameters<ContextScopedMcpToolFactory>[0]): CaseActor => ({
  userId: ctx.principal.userId,
  agency: principalAgency(ctx.principal),
});

/** The fields an action names, dropped where absent: the request schemas are strict. */
const present = (fields: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));

export const forgeCasesTool: ContextScopedMcpToolFactory = (ctx) => ({
  name: 'forge_cases',
  description: DESCRIPTION,
  inputSchema: zodToMcpSchema(input),
  cards: CARDS,
  source: sourceOf(import.meta.url),
  reach: 'project',
  route: '/api/cases',
  grant: {
    byAction: {
      list: 'projects:read',
      read: 'projects:read',
      open: 'projects:write',
      say: 'projects:write',
      join: 'projects:write',
    },
  },
  // the REST twins declare the same: GET and POST /api/projects/:id/cases project.read and
  // project.write on the project; GET /api/cases/:caseId and its two writes decide by the case's own
  // seats (`cases/access.ts:caseReader`, the seat a say is made as), so another's case reads as absent
  permission: {
    byAction: {
      list: onArg('project.read'),
      open: onArg('project.write'),
      read: byRule(
        'cases/access.ts:caseReader',
        'project.read on the case’s project or on a project one of its seats acts for; another case reads as not found',
      ),
      say: byRule(
        'cases/access.ts:holdsSeat',
        'the permission the seat said as carries (CASE_ROLE_PERMISSION) on the project that seat acts for',
      ),
      join: byRule(
        'cases/access.ts:holdsSeat',
        'the permission the seat said as carries (CASE_ROLE_PERMISSION) on the project that seat acts for',
      ),
    },
  },
  handler: async (args) => {
    const i = parseArgs(input, args, SHAPE);
    const actor = actorOf(ctx);
    return run(actor, i);
  },
});

async function run(actor: CaseActor, i: Input): Promise<unknown> {
  switch (i.action) {
    case 'list': {
      const { projectId } = need(i, 'list', 'projectId');
      const states = i.state ? [i.state] : undefined;
      return {
        states: CASE_STATES,
        cases: await listCases(projectId, {
          seated: true,
          ...(states ? { states } : {}),
          ...(i.waitingOn ? { waitingOn: i.waitingOn } : {}),
        }),
      };
    }
    case 'read': {
      const { caseId } = need(i, 'read', 'caseId');
      return settled(await readCase(actor, caseId, i.after ?? 0), FALLBACK).value;
    }
    case 'open': {
      const { projectId } = need(i, 'open', 'projectId');
      need(i, 'open', 'title', 'as', 'message');
      const body = parseArgs(
        openCaseRequestSchema,
        present({
          title: i.title,
          as: i.as,
          message: i.message,
          seats: i.seats,
          order: i.order,
          waitOn: i.waitOn,
          options: i.options,
          recommendation: i.recommendation,
          followUpAt: i.followUpAt,
        }),
        OPEN_CASE_SHAPE,
      );
      return settled(await openCase(actor, projectId, body), FALLBACK).value;
    }
    case 'say': {
      const { caseId } = need(i, 'say', 'caseId');
      need(i, 'say', 'as', 'body');
      const body = parseArgs(
        sayCaseRequestSchema,
        present({
          as: i.as,
          projectId: i.asProjectId,
          body: i.body,
          waitOn: i.waitOn,
          options: i.options,
          recommendation: i.recommendation,
          followUpAt: i.followUpAt,
          resolve: i.resolve,
          answeredIn: i.answeredIn,
          overtaken: i.overtaken,
          takeUp: i.takeUp,
          withdraw: i.withdraw,
        }),
        SAY_CASE_SHAPE,
      );
      return settled(await sayInCase(actor, caseId, body), FALLBACK).value;
    }
    case 'join': {
      const { caseId } = need(i, 'join', 'caseId');
      need(i, 'join', 'as', 'seat');
      const body = parseArgs(
        joinCaseRequestSchema,
        present({ as: i.as, projectId: i.asProjectId, seat: i.seat }),
        JOIN_CASE_SHAPE,
      );
      return settled(await joinCase(actor, caseId, body), FALLBACK).value;
    }
  }
}
