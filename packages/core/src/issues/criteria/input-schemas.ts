// ISS-55 — the wire shapes of the criteria and verdict writes, shared by REST and MCP. The verdict
// word is a free string here on purpose: an unknown one is refused by name by
// `verdict-input.ts:verdictDraftFault` (VERDICT_VALUE_UNKNOWN), not by a schema's generic 400.

import { REASON_TEXT_MAX } from '@forge/contracts/comments';
import { criterionProbeSchema } from '@forge/contracts/criterion-probes';
import { criterionTitleSchema } from '@forge/contracts/criterion-title';
import { CRITERION_JUDGES, ISSUE_CRITERIA_MAX } from '@forge/contracts/issue-design';
import { INTEGRATION_PROOFS } from '@forge/contracts/release-page';
import { RELEASE_VISUAL_SECONDS_MAX } from '@forge/contracts/release-visual';
import {
  storefrontDraftIdentitySchema,
  verdictEvidenceSchema,
} from '@forge/contracts/verdict-identity';
import { z } from 'zod';
import { criterionLeadingNumber } from '../../messaging/criterion-named.js';
import type { CriterionInput } from './store.js';

const criterionItem = z
  .object({
    n: z.number().int().min(1).optional(),
    statement: z.string().trim().min(1).max(10_000),
    requirementCriterionId: z.uuid().nullable().optional(),
    /** A short title its row shows, at most eight words, refused by name over that (ISS-1131). */
    title: criterionTitleSchema,
  })
  .strict();

/** Give every criterion sent without a number the next one after the highest sent. */
function numberCriteria(items: ReadonlyArray<z.infer<typeof criterionItem>>): CriterionInput[] {
  let next = Math.max(0, ...items.map((c) => c.n ?? 0)) + 1;
  return items.map((c) => ({
    n: c.n ?? next++,
    statement: c.statement,
    requirementCriterionId: c.requirementCriterionId,
    title: c.title,
  }));
}

export const criteriaPutSchema = z
  .object({
    criteria: z.array(criterionItem).max(ISSUE_CRITERIA_MAX),
    /** Run every check the write runs and keep nothing: the answer says what it would have kept (REQ-137 BC-3). */
    dryRun: z.boolean().optional(),
  })
  .strict()
  .transform(({ criteria, dryRun }) => ({
    criteria: numberCriteria(criteria),
    dryRun: dryRun === true,
  }));

/** One criterion of an issue, named by its number on the issue or by its id. */
export const criterionParamSchema = z.object({
  id: z.uuid(),
  ref: z.union([
    z.uuid().transform((id) => ({ id })),
    z
      .string()
      .regex(/^[1-9][0-9]{0,5}$/, 'a criterion number or id')
      .transform((n) => ({ n: Number(n) })),
  ]),
});

/** One criterion's corrected wording and why: its id, and so its verdicts, are kept (`criterion-reword.ts`). */
export const criterionPatchSchema = z
  .object({
    statement: z.string().trim().min(1).max(10_000),
    reason: z.string().trim().min(1).max(REASON_TEXT_MAX),
  })
  .strict();

/** A landed criterion retired as superseded by a later landed issue's criterion, and why (`supersede.ts`). */
export const criterionSupersedeSchema = z
  .object({
    by: z.string().trim().min(1).max(200),
    criterion: z.number().int().min(1),
    reason: z.string().trim().min(1).max(REASON_TEXT_MAX),
  })
  .strict();

const bcCode = z.string().trim().min(1).max(32);

/**
 * The business criteria to tie an issue to (ISS-1283): `ties` traces existing lines by number, `codes`
 * adds a line per code, and `deliveredIn` says where a landed issue's shipped code delivers a code no
 * line traces (ISS-2355); a body with neither, or a code of the wrong shape, is refused by name (`tie.ts`).
 */
export const criteriaTracePostSchema = z
  .object({
    ties: z
      .array(z.object({ n: z.number().int().min(1), code: bcCode }).strict())
      .min(1)
      .max(50)
      .optional(),
    codes: z.array(bcCode).min(1).max(50).optional(),
    deliveredIn: z.string().trim().min(1).max(REASON_TEXT_MAX).optional(),
  })
  .strict();

/** Why a trace added in error is taken back while its criterion is unjudged (`retract.ts`). */
export const criterionRetractSchema = z
  .object({ reason: z.string().trim().min(1).max(REASON_TEXT_MAX) })
  .strict();

const verdictIdentitySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('commit'), sha: z.string().trim().min(1).max(64) }).strict(),
  z.object({ kind: z.literal('runtime'), ref: z.string().trim().min(1).max(64) }).strict(),
  z
    .object({
      kind: z.literal('design'),
      workflow: z.string().trim().min(1).max(200),
      revision: z.number().int(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('contract'),
      ref: z.string().trim().min(1).max(300),
      version: z.string().trim().min(1).max(100),
    })
    .strict(),
  storefrontDraftIdentitySchema,
  // the release version the app reported, where production names no commit it serves (ISS-900): a
  // free string here, so a malformed one is refused by name (`verdict-record.ts`, VERDICT_RELEASE_SHAPE)
  z.object({ kind: z.literal('release'), version: z.string().trim().min(1).max(100) }).strict(),
]);

/**
 * One repository path prefix a verdict's criterion rests on (ISS-845): relative to the repository's
 * root and `/`-separated, as a changed file is named. A pass carried to a later landing does not carry
 * where a file changed between the two falls under one.
 */
const coversPrefixSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((p) => !p.startsWith('/') && !p.includes('\\') && !p.split('/').includes('..'), {
    message:
      'a covers entry is a path prefix relative to the repository root, such as `packages/core/src/issues/`: no leading `/`, no `..`, no `\\`',
  });

export const verdictPostSchema = z
  .object({
    /**
     * The criterion's number, or its exact line as the issue holds it (`messaging/criterion-named.ts`).
     * A number leading a label names that number, so the label, never read, has no length cap.
     */
    criterion: z.union([
      z.number().int().min(1),
      z
        .string()
        .trim()
        .min(1)
        .refine((text) => text.length <= 2000 || criterionLeadingNumber(text) !== null, {
          message:
            'a criterion named by its line is at most 2000 characters; name it by its number, or by its number leading the line',
        }),
    ]),
    verdict: z.string().trim().min(1).max(32),
    reason: z.string().trim().max(REASON_TEXT_MAX).nullable().optional(),
    identity: verdictIdentitySchema.nullable().optional(),
    evidence: verdictEvidenceSchema.optional(),
    /** The path prefixes the criterion rests on; omitted, a pass carries on descent alone (ISS-845). */
    covers: z
      .array(coversPrefixSchema)
      .min(1, 'covers names at least one path prefix; omit it where the criterion rests on none')
      .max(100)
      .optional(),
    /** Recorded as QA's judgement of the running build (the default) or as the review's. */
    judge: z.enum(CRITERION_JUDGES).optional(),
    /** The probe this verdict keeps on its criterion: what it runs against the build and expects. */
    probe: criterionProbeSchema.optional(),
    /** Why a judgement of an observable criterion cites no screen clip (REQ-40 BC-4). */
    withoutClip: z.string().trim().min(1).max(REASON_TEXT_MAX).optional(),
    /** The run recording it, on a box whose runs share one credential: the box's run id, or core's session or run id (ISS-475). */
    run: z.string().trim().min(1).max(200).optional(),
    /**
     * The owner's `decision` record on this issue accepting this commit pass's proof (REQ-36 BC-22):
     * the release reads it accepted, never proven, and owes no live verdict on it.
     */
    acceptedOn: z.uuid().optional(),
    /**
     * The attachments of this issue that show its line on a release page (ISS-1308): each frame by its
     * id or download URL, checked against the issue's files by name (`release-visual-mark.ts`).
     */
    releaseVisual: z
      .object({
        desktop: z.string().trim().min(1).max(300).optional(),
        phone: z.string().trim().min(1).max(300).optional(),
        still: z.string().trim().min(1).max(300).optional(),
        seconds: z.number().int().min(1).max(RELEASE_VISUAL_SECONDS_MAX).optional(),
      })
      .strict()
      .optional(),
    /**
     * How this criterion's call to an outside provider was proven (ISS-1329): `live` against the
     * provider or its test account, `simulated` against a mock. Its release page line reads it.
     */
    integrationProof: z
      .enum(INTEGRATION_PROOFS, {
        error: (issue) =>
          `integrationProof ${JSON.stringify(issue.input)} is no proof: \`live\` where the outside call ran against the provider or its test account, \`simulated\` where it ran against a mock; leave it out where the criterion calls no outside provider`,
      })
      .optional(),
  })
  .strict();
