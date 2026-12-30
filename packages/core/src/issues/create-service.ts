import type { SensitiveDataLevel } from '@forge/contracts/data-policy';
import { ISSUE_INITIAL_STATUSES } from '@forge/contracts/issue-machine';
import type { IssueCreateRefusalCode } from '@forge/contracts/issues';
import {
  effectiveApprovals,
  personGateAct,
  personGatePermission,
} from '@forge/contracts/person-gates';
import type { WrittenLang } from '@forge/contracts/written-lang';
import { eq } from 'drizzle-orm';
import type { BodyFormat } from '../body/formats.js';
import { prepareBody } from '../body/prepare.js';
import { currentPatScope } from '../credentials/pat-scope.js';
import { db, type Tx } from '../db/client.js';
import { type IssueStatus, issueLabels, issues } from '../db/schema.js';
import { dataPolicyOf } from '../lib/data-egress.js';
import { saidByGate } from '../lib/gated.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { RefusalError, refuser } from '../lib/refusal.js';
import { writtenLangFor } from '../lib/written-lang.js';
import { emitEvent } from '../outbox/index.js';
import { actorFor, permissionRefusalFor, projectResource } from '../permissions/index.js';
import type { Actor } from './activity.js';
import { type Admission, admitBorn } from './admission.js';
import {
  type AttachmentErrorEntry,
  type Base64AttachmentInput,
  type DecodedAttachment,
  decodeAndValidateAttachments,
  type PersistedIssueAttachment,
  persistDecodedIssueAttachments,
} from './attachment-service.js';
import { refuseHeldTake } from './blocked-by.js';
import { callerBoxOf } from './caller-box.js';
import { unrecordedCriteriaWarning } from './criteria/description-criteria.js';
import { liveRows, syncCriteriaFromText } from './criteria/store.js';
import { claimDetectorKey, isValidDetectorKey } from './detector-key.js';
import { issueGateOf } from './gates.js';
import { activeIssuePrefix } from './issue-prefix-read.js';
import {
  type LabelAttachInput,
  type ResolvedLabelAttach,
  resolveLabelIdsForWrite,
} from './label-service.js';
import { scrubIssueText } from './patch-fields.js';
import { chatDoorOfToken, readProjectDocument } from './ports.js';
import {
  type AppliedIssueRelation,
  type IssueRelationInput,
  type PendingIssueRelation,
  writeIssueRelations,
} from './relations-service.js';
import { refuseBadReleaseNote, releaseNoteWarnings } from './release-note-door.js';
import { linkIssueToRequirement, requirementToLink } from './requirement-link.js';
import { linkIssueToFeedback, routedRequirementOf } from './round-feedback-link.js';
import { leaseWriteTakes } from './session-claim.js';
import { splitSessionContext, writeSplitSessionContext } from './work-state.js';

const refuse = refuser<IssueCreateRefusalCode>('ISSUE_CREATE_REFUSED');

/**
 * The only statuses an issue may be born at (`ISSUE_MACHINE.initial`). A birth asking `open` is
 * written at `draft` and admitted by the kernel's draft → open move (`admission.ts`), so the
 * issue-ready checklist judges it as it judges any draft. Every other status change goes through the
 * transition surface so the state machine and activity log run.
 */
const CREATE_ENTRY_STATUSES = ISSUE_INITIAL_STATUSES;

type CreateEntryStatus = (typeof CREATE_ENTRY_STATUSES)[number];

export type CreateIssueInput = {
  projectId: string;
  title: string;
  description?: string | null | undefined;
  descriptionFormat?: BodyFormat | null | undefined;
  priority?: string | undefined;
  category?: string | null | undefined;
  complexity?: string | null | undefined;
  reportedBy?: string | null | undefined;
  assigneeId?: string | null | undefined;
  status?: string | undefined;
  labels?: readonly LabelAttachInput[] | undefined;
  attachments?: readonly Base64AttachmentInput[] | undefined;
  detectorKey?: string | null | undefined;
  relations?: readonly IssueRelationInput[] | undefined;
  /** The Feedback (`FB-n`) the issue serves; an agent's `feature` issue names it or a requirement (REQ-133 BC-8). */
  feedback?: string | undefined;
  /** The agreed requirement (`REQ-n`) the issue delivers, linked in the birth's own transaction (ISS-2289). */
  requirement?: string | undefined;
  plan?: string | null | undefined;
  acceptanceCriteria?: string | null | undefined;
  sessionContext?: unknown;
  releaseNotes?: unknown;
  /** The language the title and body are written in, as the writer declared it; absent, the writer's own (`writtenLangFor`). */
  writtenLang?: WrittenLang | null | undefined;
};

/**
 * Who is creating. `createdVia` is the channel the origin classifier reads
 * (`creator.ts`), so it must name the real transport, never a default.
 */
type IssueCreateWriter = {
  createdById: string;
  /** The paired box whose credential files it, or null for an account's own write. */
  createdByDeviceId: string | null;
  createdVia: IssueCreatedVia;
  actor: Actor;
  /** The schedule fire whose session or inline run files it; absent for any other create. */
  scheduleRunId?: string | null;
};

type IssueCreateRow = typeof issues.$inferSelect;

/** The channel column's own union — a create must name a real transport. */
type IssueCreatedVia = NonNullable<IssueCreateRow['createdVia']>;

type CreateIssueResult =
  | {
      deduped: true;
      detectorKey: string;
      existingIssueId: string;
      existingIssueDisplayId: string | null;
      existingIssueStatus: string | null;
    }
  | {
      deduped: false;
      issue: IssueCreateRow;
      labelIds: ResolvedLabelAttach[];
      relations: AppliedIssueRelation[];
      attachments: PersistedIssueAttachment[];
      attachmentErrors: AttachmentErrorEntry[];
      /** What the body sanitizer removed from the description on the way in. */
      bodyWarnings: string[];
      /** A criteria list its description holds while it has none on the record (ISS-1080), or null. */
      criteriaWarning: string | null;
      /** What the note filed with it answers, as the PATCH that writes one answers it (ISS-1099). */
      noteWarnings: string[];
      /** A birth that asked `open`: opened, or held at draft naming each gap; null for one filed at draft. */
      admission: Admission | null;
    };

/**
 * The one insert into `issues`, inside the caller's transaction, with its `issue.created` outbox
 * event in that same transaction: a write that files issues as the effect of another act (a
 * feedback route, an accepted breakdown) commits the issue and its event together.
 */
export async function insertIssueRow(
  tx: Tx,
  values: typeof issues.$inferInsert,
  by: { actor: Actor; labelIds?: readonly string[] },
): Promise<IssueCreateRow> {
  await refuseChatDoorFiling(values.projectId);
  // the language its title and body were written in: the caller's where it copies them from a row
  // that holds one, else the writer's (`writtenLangFor`)
  const writtenLang =
    values.writtenLang !== undefined
      ? values.writtenLang
      : await writtenLangFor(
          { userId: by.actor.type === 'user' ? by.actor.id : null, agency: by.actor.agency },
          values.projectId,
          null,
          tx,
          [values.title, values.description].join('\n'),
        );
  const [inserted] = await tx
    .insert(issues)
    .values({ ...values, writtenLang })
    .returning();
  if (!inserted) throw new Error('issues: insert returned no row');
  await emitEvent(tx, 'issue.created', {
    issueId: inserted.id,
    projectId: inserted.projectId,
    actor: by.actor,
    status: inserted.status as IssueStatus,
    snapshot: {
      title: inserted.title,
      description: inserted.description,
      descriptionFormat: inserted.descriptionFormat,
      priority: inserted.priority,
      category: inserted.category,
      reportedBy: inserted.reportedBy,
      assigneeId: inserted.assigneeId,
      labels: [...(by.labelIds ?? [])],
    },
  });
  return inserted;
}

const CHAT_DOOR_SAYS = {
  'assistant-turn': 'the assistant answering in a conversation',
  'box-session':
    'a chat session on a paired box (Agent mode, the Agents screen or a room escalation)',
  agreement: 'the write of one record a person agreed to in a chat',
} as const;

/**
 * No chat door files an issue (owner ruling 2026-10-08): a person's report or wish enters as
 * Feedback or a Requirement, and issues are produced from those by triage or breakdown. Read from
 * the credential this request arrived on, so the assistant's `forge` CLI, its in-process tools and
 * an Agent-mode shell's `forge-runner api` all meet it, whatever route reaches the insert. It is the
 * gate `chat_files_issue`: a profile that turns it off (yolo, REQ-76 BC-9) lets a chat file the
 * issue itself, and the issue then meets the same ready check as any other.
 */
async function refuseChatDoorFiling(projectId: string): Promise<void> {
  const scope = currentPatScope();
  if (!scope) return;
  const chat = await chatDoorOfToken(scope.tokenId);
  if (!chat) return;
  const gate = await issueGateOf(projectId, 'chat_files_issue');
  if (gate.mode !== 'enforce') return;
  throw saidByGate(
    gate,
    refuse(
      'CHAT_FILES_FEEDBACK_NOT_ISSUES',
      `this credential belongs to ${CHAT_DOOR_SAYS[chat.door]}, and a chat files no issue: issues come from requirement breakdown or feedback triage. Record a problem or a wish as Feedback (\`POST /api/projects/:id/feedback\`, kind bug | change_request | idea | question, linked to the requirement it touches) or draft a Requirement (\`POST /api/projects/:id/requirements\`) or a revision of one (\`POST /api/projects/:id/requirements/REQ-n/revisions\`), after the person confirms.`,
    ),
  );
}

/**
 * Whether the birth asks to be admitted: `open` needs what the project's `approvals.admit` asks
 * (`issues.admit` where it is on, `project.write` where it is off). Named, it is refused without it;
 * unnamed, the issue is born at `draft` and waits on a holder.
 */
async function asksAdmission(
  projectId: string,
  userId: string,
  named: CreateEntryStatus | undefined,
): Promise<boolean> {
  if (named === 'draft') return false;
  const document = (await readProjectDocument(projectId))?.document;
  const gate = {
    permission: personGatePermission(effectiveApprovals(document), 'admit'),
    act: personGateAct(document, 'admit'),
  };
  const denied = await permissionRefusalFor(
    actorFor(userId),
    gate.permission,
    projectResource(projectId),
    gate.act,
  );
  if (!denied) return true;
  if (named === undefined) return false;
  throw new RefusalError(
    [
      {
        ...denied,
        detail: `${denied.detail} File it at \`draft\` instead; a holder of ${gate.permission} admits it.`,
      },
    ],
    denied.code,
  );
}

type Deduped = Extract<CreateIssueResult, { deduped: true }>;

function refuseBirthStatus(status: string | undefined): void {
  if (status === undefined || (CREATE_ENTRY_STATUSES as readonly string[]).includes(status)) return;
  throw refuse(
    'INVALID_STATUS',
    `an issue is born at ${CREATE_ENTRY_STATUSES.map((st) => `\`${st}\``).join(' or ')}, not \`${status}\`; every other status is reached by a transition`,
    '/status',
  );
}

/** A detector key already claimed answers the issue holding it instead of filing a second. */
async function dedupeByDetectorKey(
  projectId: string,
  detectorKey: string,
): Promise<Deduped | null> {
  if (!isValidDetectorKey(detectorKey)) {
    throw refuse(
      'INVALID_DETECTOR_KEY',
      `detectorKey \`${detectorKey}\` is not a detector key: lowercase slash-separated slugs, at most 120 characters (e.g. \`doc-drift/architecture\`)`,
      '/detectorKey',
    );
  }
  const { existingIssueId } = await claimDetectorKey(projectId, detectorKey);
  if (!existingIssueId) return null;
  const [live] = await db
    .select({ issSeq: issues.issSeq, status: issues.status })
    .from(issues)
    .where(eq(issues.id, existingIssueId))
    .limit(1);
  return {
    deduped: true,
    detectorKey,
    existingIssueId,
    existingIssueDisplayId: live
      ? formatIssueRef(await activeIssuePrefix(projectId), live.issSeq)
      : null,
    existingIssueStatus: live?.status ?? null,
  };
}

type Birth = {
  input: CreateIssueInput;
  writer: IssueCreateWriter;
  status: CreateEntryStatus;
  labelIds: ResolvedLabelAttach[];
  prepared: ReturnType<typeof prepareBody> | null;
  detectorKey: string | null;
  level: SensitiveDataLevel;
};

/** The row, its criteria, work state, labels and relations, in one transaction. */
async function writeBirth(tx: Tx, birth: Birth) {
  const { input, writer, labelIds, prepared } = birth;
  const split =
    input.sessionContext === undefined ? null : splitSessionContext(input.sessionContext);
  // read and locked before the row, so a requirement the link door refuses leaves no issue
  const requirementId = input.requirement ? await namedRequirementId(tx, input, writer) : null;
  const inserted = await insertIssueRow(
    tx,
    {
      projectId: input.projectId,
      ...scrubIssueText(birth.level, {
        title: input.title,
        description: prepared ? prepared.body : (input.description ?? null),
      }),
      descriptionFormat: prepared?.format ?? 'markdown',
      status: birth.status as IssueStatus,
      priority: (input.priority ?? 'medium') as IssueCreateRow['priority'],
      category: input.category ?? null,
      complexity: (input.complexity ?? null) as IssueCreateRow['complexity'],
      reportedBy: input.reportedBy ?? null,
      assigneeId: input.assigneeId ?? null,
      createdById: writer.createdById,
      createdByDeviceId: writer.createdByDeviceId,
      createdVia: writer.createdVia,
      scheduleRunId: writer.scheduleRunId ?? null,
      detectorKey: birth.detectorKey,
      plan: input.plan ?? null,
      acceptanceCriteria: input.acceptanceCriteria ?? null,
      sessionContext: (split?.rest ?? null) as IssueCreateRow['sessionContext'],
      releaseNotes: (input.releaseNotes ?? null) as IssueCreateRow['releaseNotes'],
      ...(input.writtenLang ? { writtenLang: input.writtenLang } : {}),
    },
    { actor: writer.actor, labelIds: labelIds.map((l) => l.labelId) },
  );
  // linked before its criteria are read, so a `(REQ-n BC-m)` trace to that requirement resolves
  if (requirementId) {
    await linkIssueToRequirement(tx, inserted.id, requirementId, { plannedRevision: null });
  }
  if (inserted.acceptanceCriteria) {
    await syncCriteriaFromText(tx, inserted.id, inserted.acceptanceCriteria);
  }
  const criteriaWarning = unrecordedCriteriaWarning({
    id: inserted.id,
    description: inserted.description,
    liveCriteria: (await liveRows(tx, inserted.id)).length,
  });
  // ISS-54 — the lease, branch and head a `sessionContext` names belong to the work state
  // (`work-state.ts:splitSessionContext`), until forge-plugin moves to the 10-status model.
  if (split && (split.lease.present || split.branch !== null || split.headSha !== null)) {
    // the box a lease write comes from is stored beside the lease it takes (`run-holder.ts`)
    const origin = split.lease.present
      ? await callerBoxOf(writer.createdById, writer.createdByDeviceId)
      : null;
    await writeSplitSessionContext(tx, inserted.id, split, origin);
  }
  if (labelIds.length > 0) {
    await tx
      .insert(issueLabels)
      .values(
        labelIds.map((l) => ({ issueId: inserted.id, labelId: l.labelId, isPrimary: l.isPrimary })),
      );
  }
  const pendingRelations = await writeIssueRelations(
    { actor: writer.actor, createdById: writer.createdById },
    input.projectId,
    inserted.id,
    input.relations,
    tx,
  );
  await linkNamedFeedback(tx, input, inserted.id);
  // a round filed from a spec joins its request inside writeIssueRelations (ISS-1818)
  // An issue filed with a live lease is claimed at birth, so the edges filed with it are read
  // before the claim stands (issues/blocked-by.ts:refuseHeldTake).
  if (split?.lease.present && leaseWriteTakes(null, split.lease.value, new Date())) {
    await refuseHeldTake(tx, inserted.id, 'filing it with a live lease');
  }
  return { created: inserted, pendingRelations, criteriaWarning };
}

const FEATURE_PATH =
  'file an agreed requirement\'s issue by this create with `requirement: "REQ-n"`, or by its breakdown suggestion (`POST /api/projects/:id/suggestions` kind breakdown, then accept it). A person\'s ask starts as Feedback (`POST /api/projects/:id/feedback`, kind idea or change_request), triaged to an issue: name it as `feedback: "FB-n"`, or let the triage file it. `POST /api/projects/:id/requirements/REQ-n/issues` only links an issue that already exists. A defect or technical item is category `bug` or `chore`, and a change the lead or a reviewer confirmed not user-visible (`PUT /api/issues/:id/user-visible`) goes straight to an issue with no requirement (REQ-137 BC-1).';

/** Whether this create is an agent's `feature` issue, which must name the Feedback it serves (REQ-133 BC-8). */
function isAgentFeature(input: CreateIssueInput, writer: IssueCreateWriter): boolean {
  return writer.actor.agency === 'agent' && input.category?.trim().toLowerCase() === 'feature';
}

/**
 * REQ-133 BC-8: an agent's `feature` issue with neither a requirement nor a Feedback behind it is
 * refused by name. A person's own filing, an issue born of a feedback triage or a requirement
 * breakdown (they write through `insertIssueRow`), an agent's feature naming the requirement it
 * delivers, and one naming a live Feedback item routed to issues stay allowed.
 */
function refuseAgentFeatureWithoutSource(input: CreateIssueInput, writer: IssueCreateWriter) {
  if (!isAgentFeature(input, writer) || input.feedback || input.requirement) return;
  throw refuse(
    'FEATURE_ISSUE_NEEDS_REQUIREMENT',
    `an agent files no \`feature\` issue with no requirement and no Feedback behind it: ${FEATURE_PATH}`,
    '/requirement',
  );
}

/**
 * The named requirement's id. A person's create naming one, one the project does not hold, and one
 * the link door refuses each refuse the birth: an agent keeps a requirement's issues (REQ-68 BC-6).
 */
async function namedRequirementId(
  tx: Tx,
  input: CreateIssueInput,
  writer: IssueCreateWriter,
): Promise<string> {
  const ref = input.requirement ?? '';
  if (writer.actor.agency !== 'agent') {
    const forbidden = {
      code: 'REQUIREMENT_ISSUE_ACT_FORBIDDEN',
      path: '/requirement',
      detail: `a person links no issue to a requirement: the project's agents keep a requirement's issues, so file it without \`requirement\` and the master links it to ${ref}`,
    };
    throw new RefusalError([forbidden], forbidden.code);
  }
  const found = await requirementToLink(tx, input.projectId, ref);
  if (found === 'unknown') {
    throw refuse(
      'ISSUE_REQUIREMENT_UNKNOWN',
      `this project holds no requirement ${ref}, so no issue is filed for it: name a requirement of this project by its key (GET /api/projects/:id/requirements lists them); one of another project is delivered by an issue filed there`,
      '/requirement',
    );
  }
  if (Array.isArray(found)) throw new RefusalError(found, found[0]?.code ?? 'ISSUE_CREATE_REFUSED');
  return found.id;
}

/**
 * The named Feedback is linked in the birth's transaction; one that is not live and routed to issues
 * refuses the birth, and one routed to a requirement names that requirement and the call that files
 * the issue against it.
 */
async function linkNamedFeedback(tx: Tx, input: CreateIssueInput, issueId: string) {
  if (!input.feedback) return;
  const seq = Number(input.feedback.slice(3));
  if (await linkIssueToFeedback(tx, input.projectId, issueId, seq)) return;
  const routed = await routedRequirementOf(tx, input.projectId, seq);
  if (routed) {
    throw refuse(
      'FEATURE_ISSUE_NEEDS_REQUIREMENT',
      `${input.feedback} was routed to ${routed}, so its issue is filed against that requirement: send this same create with \`requirement: "${routed}"\` in place of \`feedback\`.`,
      '/feedback',
    );
  }
  throw refuse(
    'FEATURE_ISSUE_NEEDS_REQUIREMENT',
    `${input.feedback} is not a Feedback item of this project that was triaged to issues, so the issue is not linked to it: ${FEATURE_PATH}`,
    '/feedback',
  );
}

export async function createIssue(
  input: CreateIssueInput,
  writer: IssueCreateWriter,
): Promise<CreateIssueResult> {
  await refuseChatDoorFiling(input.projectId);
  refuseAgentFeatureWithoutSource(input, writer);
  refuseBirthStatus(input.status);
  refuseBadReleaseNote(input.releaseNotes);
  const admit = await asksAdmission(
    input.projectId,
    writer.createdById,
    input.status as CreateEntryStatus | undefined,
  );
  const status: CreateEntryStatus = 'draft';
  const decodedAttachments: DecodedAttachment[] = input.attachments?.length
    ? decodeAndValidateAttachments([...input.attachments])
    : [];
  const labelIds = input.labels?.length
    ? await resolveLabelIdsForWrite(input.projectId, input.labels)
    : [];
  const prepared =
    typeof input.description === 'string' && input.description.trim().length > 0
      ? prepareBody({ raw: input.description, format: input.descriptionFormat })
      : null;
  const detectorKey = input.detectorKey ?? null;
  const level = await dataPolicyOf(input.projectId);
  if (detectorKey) {
    const deduped = await dedupeByDetectorKey(input.projectId, detectorKey);
    if (deduped) return deduped;
  }

  const {
    created: born,
    pendingRelations,
    criteriaWarning,
  } = await db.transaction((tx) =>
    writeBirth(tx, { input, writer, status, labelIds, prepared, detectorKey, level }),
  );
  // admitted after the birth commits, its edges with it, by the move every draft takes
  const admission = admit
    ? await admitBorn(
        born,
        { type: 'user', id: writer.createdById, agency: writer.actor.agency },
        'filed asking open: admitted by its issue-ready checklist',
      )
    : null;
  const created =
    admission?.status === 'open'
      ? ((await db.select().from(issues).where(eq(issues.id, born.id)))[0] ?? born)
      : born;

  const persisted = decodedAttachments.length
    ? await persistDecodedIssueAttachments(
        created.id,
        decodedAttachments,
        writer.createdById,
        writer.actor.agency,
      )
    : { persisted: [], errors: [] };

  return {
    deduped: false,
    issue: created,
    labelIds,
    relations: pendingRelations.map((p: PendingIssueRelation) => p.applied),
    attachments: persisted.persisted,
    attachmentErrors: persisted.errors,
    bodyWarnings: prepared?.warnings ?? [],
    criteriaWarning,
    noteWarnings: await releaseNoteWarnings(created.projectId, created.releaseNotes),
    admission,
  };
}
