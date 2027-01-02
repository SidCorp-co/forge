// The body of a decision on a release's standing, and the hint a malformed one is refused with
// (`release-standing.ts`, ISS-1770).

import { z } from 'zod';

const WHY_MAX = 1_000;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/;

const reason = z.string().trim().min(1).max(WHY_MAX);

export const releaseStandingBodySchema = z.discriminatedUnion('decision', [
  z.strictObject({
    decision: z.literal('supersede'),
    by: z.string().trim().min(1).max(40),
    why: reason,
  }),
  z.strictObject({
    decision: z.literal('live'),
    why: reason,
    evidence: z.string().trim().min(10).max(WHY_MAX),
    carried: z
      .array(
        z.strictObject({
          issueId: z.uuid(),
          // null: no shipped release holds it, the way out the refusals of a version advise
          version: z.string().trim().min(1).max(40).nullable(),
        }),
      )
      .max(200)
      .optional(),
  }),
  z.strictObject({
    decision: z.literal('hold'),
    why: reason,
    until: z.string().trim().regex(ISO_DATE).optional(),
    condition: z.string().trim().min(1).max(300).optional(),
  }),
  z.strictObject({ decision: z.literal('lift'), why: reason }),
  // ISS-2276 c8: a roster member that should not be on the draft leaves it, the reason on its record
  z.strictObject({
    decision: z.literal('drop'),
    issueIds: z.array(z.uuid()).min(1).max(200),
    why: reason,
  }),
]);
export type ReleaseStandingBody = z.infer<typeof releaseStandingBodySchema>;

export const STANDING_BODY_HINT =
  'the body is { decision: "supersede", by: <a later shipped version>, why } | { decision: "live", why, evidence: <what was read showing production serves it>, carried?: [{ issueId, version }] for an issue whose work an earlier shipped release carried, `version: null` for one no shipped release holds } | { decision: "hold", why, until: <ISO 8601 date to come> | condition: <text> } (exactly one of until and condition) | { decision: "lift", why } | { decision: "drop", issueIds: [<a draft roster issue>], why } to take a member off a draft it should not be on until it lands again';
