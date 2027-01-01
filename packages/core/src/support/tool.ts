// forge_support: a support group's or an operations room's session acts through this tool (REQ-75).
// Each action calls what its REST twin under /api/projects/:id/support/session calls (`acts.ts`), and
// only the room's own session, under the token its current turn was handed, is admitted.

import { supportHoldsRequestSchema } from '@forge/contracts/capability-check';
import { supportTreeRequestSchema } from '@forge/contracts/conversation-tree';
import { ISSUE_STATUSES } from '@forge/contracts/issue-machine';
import { REFERENCE_KINDS } from '@forge/contracts/references';
import {
  SECRET_SLOT_KINDS,
  SUPPORT_ACTIONS,
  SUPPORT_RECORD_KINDS,
  SUPPORT_ROUTING_DECISIONS,
  supportAgreeRequestSchema,
  supportApproveRequestSchema,
  supportBuildRequestSchema,
  supportCommandRequestSchema,
  supportDecideRequestSchema,
  supportDeploymentRequestSchema,
  supportDeployRequestSchema,
  supportImageRequestSchema,
  supportLinkRequestSchema,
  supportMoveIssueRequestSchema,
  supportOwnerActRequestSchema,
  supportOwnerConsentRequestSchema,
  supportOwnerSignInRequestSchema,
  supportProjectRequestSchema,
  supportPromiseRequestSchema,
  supportProposeFixRequestSchema,
  supportReadRequestSchema,
  supportRecordRequestSchema,
  supportReplyRequestSchema,
  supportRunRequestSchema,
  supportSearchRequestSchema,
  supportSecretLinkRequestSchema,
  supportSilentRequestSchema,
  supportThreadRequestSchema,
} from '@forge/contracts/support';
import {
  supportCaseReadRequestSchema,
  supportCaseSayRequestSchema,
  supportCaseWaitRequestSchema,
} from '@forge/contracts/support-case';
import {
  CHANNEL_ROUTES,
  supportAnnounceRequestSchema,
  supportAnswerQuestionRequestSchema,
  supportAskerRequestSchema,
  supportAskOwnerRequestSchema,
  supportCheckResultRequestSchema,
  supportCommonIssueRequestSchema,
  supportForgeActRequestSchema,
  supportGuideRequestSchema,
  supportMemberRequestSchema,
  supportReleaseDecisionRequestSchema,
  supportRouteFieldsSchema,
  supportRouteRequestSchema,
  supportRuleFieldsSchema,
  supportRuleRequestSchema,
} from '@forge/contracts/support-channel';
import { supportDataReadRequestSchema } from '@forge/contracts/support-data-read';
import { supportEditRequestSchema } from '@forge/contracts/support-edit';
import {
  supportAttachFileRequestSchema,
  supportFileTextRequestSchema,
} from '@forge/contracts/support-file';
import { supportKeepRequestSchema } from '@forge/contracts/support-keep';
import { supportLookRequestSchema } from '@forge/contracts/support-look';
import {
  OPERATIONS_ACTIONS,
  operationsDraftFeedbackRequestSchema,
  operationsDraftRequirementRequestSchema,
  operationsFeedbackRequestSchema,
  operationsIssuesRequestSchema,
  operationsMoveRequestSchema,
  operationsProjectsRequestSchema,
  operationsReleasesRequestSchema,
  operationsRequirementsRequestSchema,
  operationsResearchRequestSchema,
} from '@forge/contracts/support-operations';
import { supportReactRequestSchema } from '@forge/contracts/support-react';
import {
  supportReferenceAddRequestSchema,
  supportReferenceCiteRequestSchema,
  supportReferenceProposeRequestSchema,
  supportReferencesRequestSchema,
} from '@forge/contracts/support-references';
import { supportRenderRequestSchema } from '@forge/contracts/support-render';
import {
  supportAuditRequestSchema,
  supportDraftCheckRequestSchema,
} from '@forge/contracts/support-reply-audit';
import { supportSheetRequestSchema } from '@forge/contracts/support-sheet';
import { supportStoreTrackRequestSchema } from '@forge/contracts/support-store-track';
import {
  supportKeepMovingRequestSchema,
  supportSystemRequestSchema,
} from '@forge/contracts/support-system';
import { supportTechnicalRequestSchema } from '@forge/contracts/support-technical';
import { supportTermRequestSchema } from '@forge/contracts/support-terms';
import * as workflowActs from '@forge/contracts/support-workflow';
import { z } from 'zod';

/** A Rocket.Chat group id, as a channel agent's brief and each message it is handed name it. */
const channelRidSchema = z
  .string()
  .min(1)
  .max(200)
  .describe(
    'a channel agent only: the group (`channel` in what you were handed) an act naming no thread is for',
  );

import type { Refusal } from '../lib/refusal.js';
import {
  type ContextScopedMcpToolFactory,
  refusedAnswer,
  sourceOf,
  zodToMcpSchema,
} from '../lib/tool.js';
import { MASTER_DOORS } from './access.js';
import { SUPPORT_ACT_CARDS } from './act-cards.js';
import { type SupportActInput, supportAct } from './acts.js';
import type { ImageRead } from './images.js';
import { refusalOf } from './refusals.js';
import { REMOVED_ACT_REFUSALS } from './removed-doors.js';
import { SECRET_LINK_TOOL_FIELDS } from './secret-tool-fields.js';
import { imageAnswer, withoutAction } from './tool-answers.js';
import { supportActEntries, supportToolDescription } from './tool-description.js';
import { sessionPermission } from './tool-permission.js';
import { SIGNATURES } from './tool-signatures.js';

/** The actions that write nothing: the rest post in a thread, file an item, or act or record for a member. */
export const SUPPORT_TOOL_READS: readonly string[] = [
  'search',
  'thread',
  'tools',
  'projects',
  'issues',
  'releases',
  'requirements',
  'feedback',
  'channel',
  'deployment',
  'project',
  'image',
  'asker',
  'guide',
  'references',
  'secret_link',
  'case_read',
  'case_wait',
];

const ACTIONS = [...SUPPORT_ACTIONS, ...OPERATIONS_ACTIONS] as const;

/** Each action's own request, judged whole once the action is known. */
export const SUPPORT_ACT_REQUESTS = {
  search: supportSearchRequestSchema,
  thread: supportThreadRequestSchema,
  tools: z.strictObject({}),
  reply: supportReplyRequestSchema,
  silent: supportSilentRequestSchema,
  decide: supportDecideRequestSchema,
  approve: supportApproveRequestSchema,
  run: supportRunRequestSchema,
  propose_fix: supportProposeFixRequestSchema,
  record: supportRecordRequestSchema,
  move_issue: supportMoveIssueRequestSchema,
  build: supportBuildRequestSchema,
  deploy: supportDeployRequestSchema,
  deployment: supportDeploymentRequestSchema,
  project: supportProjectRequestSchema,
  command: supportCommandRequestSchema,
  projects: operationsProjectsRequestSchema,
  issues: operationsIssuesRequestSchema,
  releases: operationsReleasesRequestSchema,
  requirements: operationsRequirementsRequestSchema,
  feedback: operationsFeedbackRequestSchema,
  move: operationsMoveRequestSchema,
  draft_requirement: operationsDraftRequirementRequestSchema,
  draft_feedback: operationsDraftFeedbackRequestSchema,
  research: operationsResearchRequestSchema,
  channel: z.strictObject({}),
  member: supportMemberRequestSchema,
  rule: supportRuleRequestSchema,
  common_issue: supportCommonIssueRequestSchema,
  route: supportRouteRequestSchema,
  announce: supportAnnounceRequestSchema,
  ask_owner: supportAskOwnerRequestSchema,
  answer_question: supportAnswerQuestionRequestSchema,
  check_result: supportCheckResultRequestSchema,
  agree: supportAgreeRequestSchema,
  link: supportLinkRequestSchema,
  read: supportReadRequestSchema,
  image: supportImageRequestSchema,
  promise: supportPromiseRequestSchema,
  owner_consent: supportOwnerConsentRequestSchema,
  owner_act: supportOwnerActRequestSchema,
  owner_sign_in: supportOwnerSignInRequestSchema,
  release_decision: supportReleaseDecisionRequestSchema,
  technical: supportTechnicalRequestSchema,
  owner_forge_act: supportForgeActRequestSchema,
  asker: supportAskerRequestSchema,
  guide: supportGuideRequestSchema,
  audit: supportAuditRequestSchema,
  references: supportReferencesRequestSchema,
  reference_add: supportReferenceAddRequestSchema,
  reference_cite: supportReferenceCiteRequestSchema,
  reference_propose: supportReferenceProposeRequestSchema,
  term: supportTermRequestSchema,
  keep: supportKeepRequestSchema,
  edit: supportEditRequestSchema,
  secret_link: supportSecretLinkRequestSchema,
  look: supportLookRequestSchema,
  react: supportReactRequestSchema,
  render: supportRenderRequestSchema,
  attach_file: supportAttachFileRequestSchema,
  file_text: supportFileTextRequestSchema,
  sheet: supportSheetRequestSchema,
  data_read: supportDataReadRequestSchema,
  holds: supportHoldsRequestSchema,
  tree: supportTreeRequestSchema,
  draft_check: supportDraftCheckRequestSchema,
  system: supportSystemRequestSchema,
  keep_moving: supportKeepMovingRequestSchema,
  workflow: workflowActs.supportWorkflowSchema,
  workflow_edit: workflowActs.supportWorkflowEditSchema,
  case_say: supportCaseSayRequestSchema,
  case_read: supportCaseReadRequestSchema,
  case_wait: supportCaseWaitRequestSchema,
  store_track: supportStoreTrackRequestSchema,
} as const satisfies Record<(typeof ACTIONS)[number], z.ZodType>;

/** Each action's request as `forge_describe` answers it, its entry below naming exactly these (ISS-1033). */
const ACTION_REQUESTS: Readonly<Record<string, Record<string, unknown>>> = Object.fromEntries(
  Object.entries(SUPPORT_ACT_REQUESTS).map(([action, request]) => [
    action,
    z.toJSONSchema(request, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>,
  ]),
);

// one flat strict input, every field but `action` optional, as the model is shown it: the action's
// own request then refuses a field it does not take, by name
const inputSchema = z.strictObject({
  action: z.enum(ACTIONS),
  // an agreement's `message` comes first, so the channel acts' description of it is the one shown
  ...supportAgreeRequestSchema.partial().shape,
  ...supportLinkRequestSchema.partial().shape,
  // the channel acts' narrower `text` comes first, so the reply's wider one is the one shown
  ...supportMemberRequestSchema.partial().shape,
  ...supportRuleFieldsSchema.partial().shape,
  ...supportCommonIssueRequestSchema.partial().shape,
  ...supportRouteFieldsSchema.partial().shape,
  ...supportAskOwnerRequestSchema.partial().shape,
  ...supportAnswerQuestionRequestSchema.partial().shape,
  // a read's `check` and `args` come first, so the check result's and a fix's are the ones shown
  ...supportReadRequestSchema.partial().shape,
  ...supportCheckResultRequestSchema.partial().shape,
  // the build's narrower title comes first, so the wider one a record takes is the one shown
  ...supportBuildRequestSchema.partial().shape,
  ...supportSearchRequestSchema.partial().shape,
  // a read of another bound group of the project's (ISS-1607): the fields the thread act takes beside its thread
  ...supportThreadRequestSchema.pick({ room: true, lines: true }).shape,
  ...supportReplyRequestSchema.partial().shape,
  ...supportSilentRequestSchema.partial().shape,
  failed: supportAuditRequestSchema.shape.failed.optional(),
  missed: supportAuditRequestSchema.shape.missed,
  signals: supportDecideRequestSchema.shape.signals.optional(),
  confidence: supportDecideRequestSchema.shape.confidence.optional(),
  ...supportProposeFixRequestSchema.partial().shape,
  ...supportRecordRequestSchema.partial().shape,
  ...operationsIssuesRequestSchema.partial().shape,
  ...operationsMoveRequestSchema.partial().shape,
  ...operationsDraftFeedbackRequestSchema.partial().shape,
  ...operationsResearchRequestSchema.partial().shape,
  ...supportDeployRequestSchema.partial().shape,
  ...supportCommandRequestSchema.partial().shape,
  // the owner's consent (ISS-1013), a release decision (ISS-1206) and a routing decision (ISS-1243)
  decision: z
    .enum([
      'agree',
      'decline',
      'give',
      'withdraw',
      'approve',
      'return',
      ...SUPPORT_ROUTING_DECISIONS,
    ])
    .optional(),
  version: supportReleaseDecisionRequestSchema.shape.version.optional(),
  product: supportOwnerConsentRequestSchema.shape.product,
  // the owner's cited agreement to an act its product gates on approval (ISS-1014)
  agreement: supportOwnerActRequestSchema.shape.agreement,
  // the owner's Forge act and the item it is made on (ISS-1243)
  act: supportForgeActRequestSchema.shape.act.optional(),
  item: supportForgeActRequestSchema.shape.item.optional(),
  carry: supportForgeActRequestSchema.shape.carry,
  commit: supportForgeActRequestSchema.shape.commit,
  baseRevision: supportForgeActRequestSchema.shape.baseRevision,
  document: supportForgeActRequestSchema.shape.document,
  set: supportForgeActRequestSchema.shape.set,
  rule: supportForgeActRequestSchema.shape.rule,
  ruling: supportForgeActRequestSchema.shape.ruling,
  testing: supportForgeActRequestSchema.shape.testing,
  schedule: supportForgeActRequestSchema.shape.schedule,
  connection: supportForgeActRequestSchema.shape.connection,
  // a picture's place in its message; the message is the agreement's own field (ISS-1010)
  n: supportImageRequestSchema.shape.n,
  // an issue move's status, or a route's destination: each action's own request judges which
  // one enum, so the published tool gains values rather than changing shape
  to: z.enum([...ISSUE_STATUSES, ...CHANNEL_ROUTES]).optional(),
  // what a need raised in the technical channel is (ISS-1243)
  need: supportTechnicalRequestSchema.shape.need.optional(),
  answers: supportTechnicalRequestSchema.shape.answers,
  // a project's reference sources (ISS-1252): the fields their acts take beside the ones above
  ...supportReferencesRequestSchema.partial().shape,
  ...supportReferenceCiteRequestSchema.omit({ why: true, project: true }).partial().shape,
  areas: supportReferenceAddRequestSchema.shape.areas.optional(),
  priority: supportReferenceAddRequestSchema.shape.priority,
  followReleases: supportReferenceAddRequestSchema.shape.followReleases,
  shared: supportReferenceAddRequestSchema.shape.shared,
  evidence: supportReferenceProposeRequestSchema.shape.evidence.optional(),
  // a term a person names (ISS-1256): the fields its act takes beside the ones above
  ...supportTermRequestSchema.pick({ slug: true, means: true, module: true, quote: true }).partial()
    .shape,
  aliases: supportTermRequestSchema.shape.aliases,
  anchor: supportTermRequestSchema.shape.anchor,
  // what the agent keeps of a case (ISS-1485): the fields its act takes beside the ones above
  topic: supportKeepRequestSchema.shape.topic.optional(),
  concerns: supportKeepRequestSchema.shape.concerns.optional(),
  learned: supportKeepRequestSchema.shape.learned.optional(),
  scope: supportKeepRequestSchema.shape.scope.optional(),
  recheckWhen: supportKeepRequestSchema.shape.recheckWhen.optional(),
  flow: workflowActs.supportWorkflowSchema.shape.flow,
  // a case (ISS-1536): the fields its three acts take beside the ones above
  ...supportCaseSayRequestSchema.omit({ project: true, title: true, body: true }).partial().shape,
  after: supportCaseWaitRequestSchema.shape.after.optional(),
  body: supportCaseSayRequestSchema.shape.body.optional(),
  confirmedBy: supportKeepRequestSchema.shape.confirmedBy,
  confirmation: supportKeepRequestSchema.shape.confirmation,
  // the one secret door's slot, its environment and key widened to what other acts take too
  ...SECRET_LINK_TOOL_FIELDS,
  emoji: supportReactRequestSchema.shape.emoji.optional(),
  attachTo: supportAttachFileRequestSchema.shape.attachTo.optional(),
  file: supportAttachFileRequestSchema.shape.file,
  picture: supportAttachFileRequestSchema.shape.picture,
  // what keeps a project's work moving (ISS-1516): the act it makes and the held job it puts back
  do: supportKeepMovingRequestSchema.shape.do.optional(),
  job: supportKeepMovingRequestSchema.shape.job,
  // a look at a screen (ISS-1356): the fields its act takes beside the ones above
  ...supportLookRequestSchema
    .pick({ path: true, viewport: true, as: true, box: true, step: true, close: true, mark: true })
    .partial().shape,
  // a Google Sheet a person linked, read (ISS-1575): the fields its act takes beside the ones above
  ...supportSheetRequestSchema
    .pick({ link: true, spreadsheetId: true, tab: true, range: true, rows: true })
    .partial().shape,
  service: z
    .string()
    .optional()
    .describe(
      'secret_link: the service whose credential the slot holds; data_read: which of the project’s services to read, needed when it has several (a refusal lists them)',
    ),
  ...supportDataReadRequestSchema
    .pick({ read: true, site: true, state: true, limit: true })
    .partial().shape,
  // what Forge holds, asked before a resource is said missing (ISS-1693): the words of the lack
  want: supportHoldsRequestSchema.shape.want.optional(),
  ...supportStoreTrackRequestSchema.omit({ thread: true, version: true }).shape,
  door: supportTreeRequestSchema.shape.door.optional(),
  askId: supportTreeRequestSchema.shape.askId,
  payload: supportTreeRequestSchema.shape.payload.optional(),
  // the reply checked before it posts (ISS-1732)
  draft: supportDraftCheckRequestSchema.shape.draft.optional(),
  attached: supportDraftCheckRequestSchema.shape.attached,
  // a diagram, chart or drawing rendered to a picture (ISS-1526): the fields its act takes beside the ones above
  form: supportRenderRequestSchema.shape.form.optional(),
  spec: supportRenderRequestSchema.shape.spec.optional(),
  shots: supportReplyRequestSchema.shape.shots, // a look's or a render's pictures, posted after a reply's text (ISS-1386)
  noPersonData: supportReplyRequestSchema.shape.noPersonData,
  tookAsk: supportReplyRequestSchema.shape.tookAsk, // a reply that takes an owner's ask, recorded beside it (REQ-130 BC-4)
  // a field two acts' requests both take, each judged by its own act's request: a record's or a
  // draft's kind, or a reference source's; a page's or a source's address; a one-line why, or what a
  // source teaches
  kind: z
    .enum([...SUPPORT_RECORD_KINDS, ...REFERENCE_KINDS, ...SECRET_SLOT_KINDS])
    .optional()
    .describe(
      `record, draft_feedback: ${SUPPORT_RECORD_KINDS.join(' | ')}; reference_add, reference_propose: ${REFERENCE_KINDS.join(' | ')}; secret_link: ${SECRET_SLOT_KINDS.join(' | ')}`,
    ),
  url: z
    .string()
    .max(2000)
    .optional()
    .describe("research: an https page; reference_add, reference_propose: the source's address"),
  why: z
    .string()
    .max(600)
    .optional()
    .describe(
      'reply, decide: one line, why; reference_add, reference_propose: what the project learns from the source; reference_cite: why you took or rejected it; secret_link: what the value is for, in plain words a person reads above the field',
    ),
  // a channel agent answers several groups: an act naming no thread or message of one names it here
  rid: channelRidSchema.optional(),
});

/** What every act shares, said once in the description and in a refusal. */
const NOTES = [
  'any action may add rid: the group, where you answer several and the act names no thread',
  'a channel agent following several projects names one as project on search, project, record, issues, releases and requirements, and on promise where the key alone does not say; its home when omitted',
];

const SHAPE = [...SIGNATURES, ...NOTES].join('; ');

// each act's entry is its card's (ISS-1251): forge_describe answers the card beside it
const ENTRIES = supportActEntries(ACTIONS, SIGNATURES);
const DESCRIPTION = supportToolDescription(ENTRIES, NOTES);

const PERMISSION = sessionPermission(ACTIONS);

/** The one project a support session's token is fenced to. */
function projectOf(principal: {
  projectIds: readonly string[] | null;
  boundProjectId: string | null;
}): string | null {
  if (principal.projectIds?.length === 1) return principal.projectIds[0] ?? null;
  return principal.boundProjectId;
}

export const forgeSupportTool: ContextScopedMcpToolFactory = (ctx) => ({
  name: 'forge_support',
  reach: 'project',
  route: '/api/projects',
  grant: 'projects:write',
  description: DESCRIPTION,
  actionEntries: ENTRIES,
  inputSchema: zodToMcpSchema(inputSchema),
  actionRequests: ACTION_REQUESTS,
  // an act the case door replaced is refused by name, saying where it went (ISS-1536 phase 5)
  retiredActions: REMOVED_ACT_REFUSALS,
  // when a room agent reaches for each act (ISS-1251): the room brief's map renders from the same cards
  cards: SUPPORT_ACT_CARDS,
  source: sourceOf(import.meta.url),
  permission: PERMISSION,
  handler: async (args) => {
    const parsed = inputSchema.safeParse(args);
    const action = parsed.success ? parsed.data.action : null;
    const rid = parsed.success ? parsed.data.rid : undefined;
    const judged =
      parsed.success && action
        ? SUPPORT_ACT_REQUESTS[action].safeParse(withoutAction(parsed.data))
        : parsed;
    if (!judged.success || !action) {
      const refusals: Refusal[] = (judged.success ? [] : judged.error.issues).map((i) => ({
        code: 'BAD_REQUEST',
        path: `/${i.path.join('/')}`,
        detail: `${i.message}; forge_support takes { action: ${ACTIONS.join(' | ')} } with ${SHAPE}`,
      }));
      return refusedAnswer(refusals, 'SUPPORT_REFUSED');
    }
    const projectId = projectOf(ctx.principal);
    if (!projectId) {
      return refusedAnswer(
        [
          refusalOf(
            'SUPPORT_NOT_THE_ROOM_SESSION',
            '',
            `only a support group's own session acts here, and this credential is fenced to no single project. ${MASTER_DOORS}`,
          ),
        ],
        'SUPPORT_REFUSED',
      );
    }
    const out = await supportAct(
      { userId: ctx.principal.userId, tokenId: ctx.principal.tokenId, projectId },
      { action, ...(judged.data as object) } as SupportActInput,
      { rid },
    );
    if (!out.ok) return refusedAnswer(out.refusals, 'SUPPORT_REFUSED');
    return action === 'image' && 'dataBase64' in (out.value as object)
      ? imageAnswer(out.value as ImageRead)
      : out.value;
  },
});
