/**
 * The REST issue routes' request schemas, kept apart from `routes.ts` so the module's light face
 * can export them without building a router. Definitions only — nothing here reads a request or
 * the database.
 */

import { ISSUE_CREATE_ATTACHMENTS_MAX } from '@forge/contracts/attachments';
import { ISSUE_INITIAL_STATUSES } from '@forge/contracts/issue-machine';
import { ISSUE_CATEGORY_LABELS } from '@forge/contracts/issue-vocabulary';
import { ReleaseNotesWriteSchema } from '@forge/contracts/release-notes';
import { writtenLangSchema } from '@forge/contracts/written-lang';
import { z } from 'zod';
import { BODY_FORMATS } from '../body/formats.js';
import { issueComplexities, issuePriorities, issueStatuses } from '../db/schema.js';
import { paginationSchema } from '../lib/pagination.js';
import {
  attachmentInputSchema,
  labelAttachItemSchema,
  workStatePatchSchema,
} from './input-schemas.js';
import { issueMetadataSchema } from './metadata.js';
import { issueRelationInputSchema } from './relations-service.js';
import { sessionContextExpectSchema, sessionContextSchema } from './session-context.js';
import { issueSortValues } from './sort.js';
import { ATTENTION_FILTERS, STANDING_SORT, WAITING_ON_FILTERS } from './standing-filter.js';

const ISSUE_KINDS = Object.keys(ISSUE_CATEGORY_LABELS) as [string, ...string[]];

// a kind the Issues page names, so a change never stores one the open move then reads as none (FB-1412)
const issueKindSchema = z.enum(ISSUE_KINDS, {
  error: (i) => `"${String(i.input)}" is no issue kind; one of: ${ISSUE_KINDS.join(', ')}`,
});

export const issuePatchSchema = z
  .object({
    title: z.string().trim().min(1).max(500).optional(),
    description: z.string().max(100_000).nullable().optional(),
    descriptionFormat: z.enum(BODY_FORMATS).optional(),
    priority: z.enum(issuePriorities).optional(),
    category: issueKindSchema.nullable().optional(),
    complexity: z.enum(issueComplexities).nullable().optional(),
    plan: z.string().max(200_000).nullable().optional(),
    acceptanceCriteria: z.string().max(100_000).nullable().optional(),
    assigneeId: z.uuid().nullable().optional(),
    labels: z.array(labelAttachItemSchema).max(100).optional(),
    metadata: issueMetadataSchema.optional(),
    releaseNotes: ReleaseNotesWriteSchema.nullable().optional(),
    sessionContext: sessionContextSchema,
    workState: workStatePatchSchema.optional(),
    detectorKey: z.string().trim().min(1).max(120).optional(),
    expect: sessionContextExpectSchema.optional(),
    writtenLang: writtenLangSchema.optional(),
  })
  .strict()
  .refine((o) => Object.keys(o).length > 0, { message: 'no fields to update' })
  .refine((o) => Object.keys(o).some((k) => k !== 'expect'), {
    message: '`expect` is a precondition on a write — send the field(s) to write alongside it',
  });

export type IssuePatchInput = z.infer<typeof issuePatchSchema>;

const issueKeyFilterSchema = z
  .string()
  .trim()
  .regex(
    /^(?:[A-Za-z][A-Za-z0-9]{1,5}-)?\d{1,10}$/,
    'expected a display id like `ISS-42`, or its bare sequence number',
  );

const oneOrMany = <T extends z.ZodType>(item: T) =>
  z
    .union([item, z.array(item)])
    .optional()
    .transform((v) => (v === undefined ? undefined : Array.isArray(v) ? v : [v]));

const instantSchema = z
  .union([z.iso.date(), z.iso.datetime({ offset: true })])
  .transform((v) => new Date(v));

/** The issue-list filters `issues/list-service.ts:listIssues` reads, as both REST lists take them. */
export const issueListFilterFields = {
  status: oneOrMany(z.enum(issueStatuses)),
  statusNot: oneOrMany(z.enum(issueStatuses)),
  priority: oneOrMany(z.enum(issuePriorities)),
  category: z.string().trim().min(1).max(100).optional(),
  complexity: z.enum(issueComplexities).optional(),
  createdAfter: instantSchema.optional(),
  createdBefore: instantSchema.optional(),
  updatedAfter: instantSchema.optional(),
  createdBy: z.union([z.uuid(), z.literal('agent')]).optional(),
  origin: z.enum(['detector', 'human']).optional(),
  /** ISS-1257 — widen `status` to also match an issue a person owes an answer, whatever its status. */
  orWaitingOnPerson: z.stringbool().optional(),
  key: issueKeyFilterSchema.optional(),
  source: z.enum(['auto', 'manual']).optional(),
  label: oneOrMany(z.string().trim().min(1)),
  module: oneOrMany(z.string().trim().min(1)),
  // absent: a `search` list reads in the find door's order (ISS-1256), any other newest first
  sort: z.enum([...issueSortValues, STANDING_SORT]).optional(),
  waitingOn: oneOrMany(z.enum(WAITING_ON_FILTERS)),
  attention: oneOrMany(z.enum(ATTENTION_FILTERS)),
  withAgentSessions: z.coerce.boolean().optional().default(false),
  /** ISS-1237 — archived issues are left out unless asked for; a `key` is retrieval and always answers. */
  includeArchived: z.stringbool().optional(),
};

export const issueFiltersSchema = paginationSchema
  .extend({
    ...issueListFilterFields,
    assigneeId: z.uuid().optional(),
    search: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

export type IssueFilters = z.infer<typeof issueFiltersSchema>;

export const issueCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(500),
    description: z.string().max(100_000).nullable().optional(),
    descriptionFormat: z.enum(BODY_FORMATS).optional(),
    priority: z.enum(issuePriorities).optional(),
    category: z.string().trim().min(1).max(100).nullable().optional(),
    complexity: z.enum(issueComplexities).nullable().optional(),
    reportedBy: z.string().trim().min(1).max(200).nullable().optional(),
    assigneeId: z.uuid().nullable().optional(),
    labels: z.array(labelAttachItemSchema).max(100).optional(),
    attachments: z.array(attachmentInputSchema).max(ISSUE_CREATE_ATTACHMENTS_MAX).optional(),
    detectorKey: z.string().trim().min(1).max(120).optional(),
    relations: z.array(issueRelationInputSchema).max(20).optional(),
    // the Feedback an agent's feature issue serves, `FB-n`: the item must be triaged to issues (REQ-133 BC-8)
    feedback: z
      .string()
      .trim()
      .regex(/^FB-[1-9]\d*$/, 'a feedback key looks like FB-12')
      .optional(),
    // the agreed requirement the issue delivers, `REQ-n` of this project: linked in the same act (ISS-2289)
    requirement: z
      .string()
      .trim()
      .regex(/^REQ-[1-9]\d*$/, 'a requirement key looks like REQ-12')
      .optional(),
    status: z.enum(ISSUE_INITIAL_STATUSES).optional(),
    writtenLang: writtenLangSchema.optional(),
    // the criteria filed on the record with it, numbered `1. …`: a list only in the description is
    // none (ISS-1080)
    acceptanceCriteria: z.string().max(100_000).nullable().optional(),
  })
  .strict();

export type IssueCreateInput = z.infer<typeof issueCreateSchema>;
