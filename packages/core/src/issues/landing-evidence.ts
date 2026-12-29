/**
 * What a mark is, per project shape, and what it may carry — the ONE answer.
 *
 * Whether work is done is the agent's call (owner, 2026-11-05, ISS-1017): a mark is evidence that the
 * work landed whatever it names, on every shape, and every door that asks whether an issue is marked
 * reads it here: the close and `awaiting_release` (`merged-at.ts`), the release-record blocker and the
 * mark writer. The shape still says how a named commit is read and where a landing's artifacts come
 * from: docs/modules/issues/merge-mark.md.
 */

import {
  designArtifact,
  designLandingRef,
  type LandingArtifact,
  type ReadPaths,
} from '@forge/contracts/landing-artifacts';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Db, db } from '../db/client.js';
import { projectConfigDocuments } from '../db/schema-project-config.js';
import { CLAIMABLE_COMMIT } from './mark-trail.js';
import { describeMergeMark, type MergeMarkColumns, mergeMarkKindOf } from './merge-mark-kind.js';

export const mergedCommitShaSchema = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{7,64}$/i, 'commit must be a git sha: 7 to 64 hex characters, nothing else');

/** The act that clears a standing mark, as every refusal naming the mark as standing words it. */
export const CLEAR_THE_MARK =
  'clear the mark with `DELETE /api/issues/:id/merge` and `{ reason }` (Unmark on the rail)';

/**
 * A mark's `commit` that is not the whole sha, or `null` where it is or none was sent. Asked where no
 * host or repository resolved the commit, so the mark records it as the caller's claim: the claim is
 * read only as the whole sha (`mark-trail.ts:CLAIMABLE_COMMIT`), and an abbreviation stamped would be
 * a mark whose claim the release never reads (ISS-575). One a host resolved is stamped whole.
 */
export function wholeCommitRefusal(
  commit: string | undefined,
): { code: 'COMMIT_NOT_WHOLE'; detail: string } | null {
  if (commit === undefined || CLAIMABLE_COMMIT.test(commit)) return null;
  return {
    code: 'COMMIT_NOT_WHOLE',
    detail:
      `commit ${commit} is ${commit.length} characters, and a mark takes the whole 40-character sha ` +
      `the work landed at (\`git rev-parse ${commit}\` prints it), so nothing was marked. An ` +
      'abbreviated sha is refused, never expanded.',
  };
}

/** `git`: the work lands as commits. `outside_git`: it lands as a live resource, a CMS entry, a
 *  storefront change — the repository, where there is one, holds none of it. */
export type LandingShape = 'git' | 'outside_git';

type SourceType = 'git' | 'storefront' | 'none';

const SHAPE_OF_SOURCE: Readonly<Record<SourceType, LandingShape>> = {
  git: 'git',
  storefront: 'outside_git',
  none: 'outside_git',
};

/** Why a project with no project document has no shape to read a mark's evidence by. */
export const SOURCE_UNDECLARED =
  'this project declares no project document, so its `source.type` — whether its work lands in git — is unknown and nothing says how to read the evidence a mark names. Declare it with PUT /api/projects/:id/config (`source.type` `git`, `storefront` or `none`)';

export function undeclaredLandingShape(mark: {
  landing?: string | undefined;
  note?: string | undefined;
  commit?: string | undefined;
  changedPaths?: unknown;
  adoptions?: readonly string[] | undefined;
  contracts?: readonly string[] | undefined;
}): LandingShape | null {
  const delivery = Boolean(mark.landing?.trim() || mark.note?.trim());
  const code = mark.commit || mark.changedPaths || mark.adoptions || mark.contracts?.length;
  return delivery && !code ? 'outside_git' : null;
}

export function sourceUndeclaredFor(issueId: string): string {
  return (
    `${SOURCE_UNDECLARED}. Where this project has no repository and the issue was delivered as an act ` +
    `outside one, no document is needed: POST /api/issues/${issueId}/merge naming the delivery in ` +
    '`landing` (or `note`), with no `commit`, `changedPaths`, `contracts` or `adoptions`'
  );
}

/** `null` where the project declares no document. A stored type no schema admits is refused by name. */
export function landingShapeOf(sourceType: string | null): LandingShape | null {
  if (sourceType === null) return null;
  const shape = (SHAPE_OF_SOURCE as Record<string, LandingShape | undefined>)[sourceType];
  if (!shape) {
    throw new Error(
      `source.type \`${sourceType}\` is not one of ${Object.keys(SHAPE_OF_SOURCE)
        .map((k) => `\`${k}\``)
        .join(', ')}, ` +
        'so whether its work lands in git is unknown and no mark can be judged against it',
    );
  }
  return shape;
}

export const MERGED_LANDING_MAX = 2000;

/** The landing a mark names: text, because a URL or a CMS entry is not a sha. */
export const mergedLandingSchema = z
  .string()
  .trim()
  .min(1, 'landing must name where the work landed — a URL, a CMS entry, a storefront resource')
  .max(MERGED_LANDING_MAX, `landing must be at most ${MERGED_LANDING_MAX} characters`);

/** How work that did land is claimed, written once for every refusal naming it. */
export const MARK_ROUTE =
  'Where the work DID land, mark it with `POST /api/issues/:id/merge` naming what you have — `commit`, ' +
  '`landing`, `artifacts`, a `liveReading` of where it is live, or a `note` — or nothing at all: the ' +
  "mark is the agent's word that it landed, recorded as given with who said it.";

/** Why this row carries no mark, or `null` where it does: any mark is evidence that the work landed. */
export function landingShortfall(row: MergeMarkColumns): string | null {
  if (mergeMarkKindOf(row) !== 'unmarked') return null;
  return describeMergeMark({ kind: 'unmarked' });
}

type ArtifactsRefusalCode = 'ARTIFACTS_NOT_DESIGN' | 'ARTIFACTS_ADOPTION_BY_HAND';

/**
 * The artifacts a mark records, or its refusal: on every shape the list the agent named, as named
 * (ISS-1017). On `git` a release also reads the landing commit's changed paths through the project's
 * surface map where a commit was observed or read by a box, beside these. A landing naming a design
 * revision is surface `design` whether or not the caller said so, and a non-design artifact beside it
 * is refused: a revision deploys nothing.
 */
export function markArtifacts(args: {
  landing: string | null;
  sent: readonly LandingArtifact[] | null;
}):
  | { ok: true; artifacts: LandingArtifact[] | null }
  | { ok: false; code: ArtifactsRefusalCode; detail: string } {
  const { landing, sent } = args;
  // an adoption is stamped only off the record Forge read (`adoptions`), never off a list sent by hand
  const adopted = (sent ?? []).filter((a) => a.surface === 'adoption');
  if (adopted.length > 0) {
    return {
      ok: false,
      code: 'ARTIFACTS_ADOPTION_BY_HAND',
      detail:
        `the call names \`adoption\` ${adopted.map((a) => a.ref).join(', ')} as an artifact, and an adoption is ` +
        "stamped only from the record Forge reads off the project's interface and links, so nothing was " +
        'marked. Send `adoptions: ["<project>/<contract>@<version>"]` instead.',
    };
  }
  const design = designLandingRef(landing);
  if (!design) return { ok: true, artifacts: sent ? [...sent] : null };
  const stray = (sent ?? []).filter((a) => a.surface !== 'design');
  if (stray.length > 0) {
    return {
      ok: false,
      code: 'ARTIFACTS_NOT_DESIGN',
      detail:
        `the landing names design revision ${design}, which deploys nothing, and the call names ` +
        `${stray.map((a) => `\`${a.surface}\` ${a.ref}`).join(', ')} beside it, so nothing was marked. ` +
        'Mark the design issue with the revision alone, and the work that builds it on its own issue.',
    };
  }
  return { ok: true, artifacts: sent && sent.length > 0 ? [...sent] : [designArtifact(design)] };
}

/**
 * The paths a box read sent with a mark, as the row stores them, or the refusal. They describe a
 * commit, so they belong to a project that lands in git, and to the commit the mark names.
 */
export function markReadPaths(args: {
  shape: LandingShape;
  commit: string | null;
  sent: { commit: string; changes: ReadPaths['changes'] } | null;
}):
  | { ok: true; paths: ReadPaths | null }
  | {
      ok: false;
      code: 'CHANGED_PATHS_NOT_THIS_SHAPE' | 'CHANGED_PATHS_UNMATCHED';
      detail: string;
    } {
  const { shape, commit, sent } = args;
  if (!sent) return { ok: true, paths: null };
  if (shape !== 'git') {
    return {
      ok: false,
      code: 'CHANGED_PATHS_NOT_THIS_SHAPE',
      detail:
        "`changedPaths` are a commit's changed files, and this project's work lands outside git, so " +
        'nothing was marked. Name what landed with `artifacts` beside `landing` instead.',
    };
  }
  const read = sent.commit.toLowerCase();
  const named = (commit ?? '').toLowerCase();
  if (!named || !(read.startsWith(named) || named.startsWith(read))) {
    return {
      ok: false,
      code: 'CHANGED_PATHS_UNMATCHED',
      detail: `\`changedPaths\` were read at ${sent.commit}, and the mark names ${commit ? `commit ${commit}` : 'no commit'}, so nothing was marked. Send them with the \`commit\` they were read at.`,
    };
  }
  return { ok: true, paths: { commit: sent.commit, read: 'box', changes: sent.changes } };
}

/**
 * What a mark naming none of `commit`, `landing` or `artifacts` adds to its answer (ISS-1345, FB-755):
 * it stands on the marker's word (owner, 2026-11-05, ISS-1017), and the answer names the bodies that
 * would name evidence, this project's shape first, and that the next one amends it in place.
 */
export function evidenceFreeSentence(shape: LandingShape): string {
  const git = 'in git, `{ "commit": "<the whole sha it landed at>", "target": "<the branch>" }`';
  const outside =
    'outside git, `{ "landing": "<where it now is: a URL, a CMS entry, a store resource>" }`, with `artifacts` naming what it changed';
  const [own, other] = shape === 'git' ? [git, outside] : [outside, git];
  return (
    'Evidence of a landing is a `commit`, `landing` or `artifacts`, and this mark names none of them. ' +
    `This project lands ${own}; a project landing ${other}. The next mark naming one amends this ` +
    "mark in place, and this mark's record keeps who made it."
  );
}

/** The sentence a mark that amended an evidence-free one carries (ISS-1345): what it wrote over. */
export function amendedSentence(at: Date): string {
  return (
    `It amends in place the mark standing since ${at.toISOString()}, which named no evidence; that ` +
    "mark's record still says who made it and what it named."
  );
}

/**
 * The sentence a mark carries where the commit it named, which the repository holds as this issue's,
 * amended an asserted mark in place (ISS-1445): what it wrote over, at any status, closed included.
 */
export function amendedAssertedSentence(amended: {
  at: Date;
  claimed: string | null;
  pathsAt: string | null;
}): string {
  const claim = amended.claimed
    ? `which claimed commit ${amended.claimed}`
    : 'which claimed no commit';
  const paths = amended.pathsAt
    ? `; the paths a box read at ${amended.pathsAt} were dropped with it, being another commit's`
    : '';
  return (
    `It amends in place the asserted mark standing since ${amended.at.toISOString()}, ${claim} Forge did ` +
    `not observe, and keeps that mark's time, so the issue's status and its order against a release do ` +
    `not move${paths}. That mark's record still says who made it and what it named.`
  );
}

/**
 * A commit the repository holds as this issue's, named over a merge Forge already observed at another
 * commit (ISS-1445): an observed mark is never written over, so it is refused by name, or `null`.
 */
export function standingObservedRefusal(args: {
  named: { sha: string; repository: string; branch: string };
  result: { wrote: boolean; commitSha: string | null };
}): { code: 'MARK_ALREADY_STANDS'; detail: string } | null {
  const held = (args.result.commitSha ?? '').trim().toLowerCase();
  if (args.result.wrote || held === '' || held === args.named.sha.toLowerCase()) return null;
  return {
    code: 'MARK_ALREADY_STANDS',
    detail:
      `this issue's mark is a merge Forge observed at ${held}, and an observed mark is never written ` +
      `over, so commit ${args.named.sha}, which ${args.named.repository} holds on ${args.named.branch} ` +
      `as this issue's, was not recorded and nothing changed. To change it, ${CLEAR_THE_MARK}, then mark ` +
      'again; on a closed issue, `POST /api/issues/:id/merge/correction` with the `commit` and a ' +
      '`reason` replaces it in place.',
  };
}

export function standingClaimRefusal(args: {
  sent: string;
  held: string | null;
  closed: boolean;
}): { code: 'MARK_ALREADY_STANDS'; detail: string } | null {
  const sent = args.sent.trim().toLowerCase();
  if (args.held?.toLowerCase() === sent) return null;
  const stands = args.held
    ? `this issue's mark already claims commit ${args.held}`
    : "this issue's mark already stands and claims no commit";
  const dropped = `${stands}, and the first mark stands, so commit ${sent} was not recorded and nothing changed.`;
  const way = args.closed
    ? `This issue is closed: to replace its landing with ${sent}, \`POST /api/issues/:id/merge/correction\` ` +
      'with the `commit` and a `reason`, which replaces it in place.'
    : `To name the follow-up landing ${sent} on the mark, ${CLEAR_THE_MARK}, then at once ` +
      `\`POST /api/issues/:id/merge\` with \`commit\` ${sent}, and the \`changedPaths\` read at it where ` +
      'the box can read them: the issue keeps its status (one at awaiting_release stays there), and ' +
      `where the project asks a merge check, a passing one must cover ${sent}.`;
  return { code: 'MARK_ALREADY_STANDS', detail: `${dropped} ${way}` };
}

/** Artifacts the stamp did not record because a mark already stands, or `null` where it did. */
export function standingArtifactsRefusal(args: {
  sent: readonly LandingArtifact[] | null;
  wrote: boolean;
  held: readonly LandingArtifact[] | null;
}): { code: 'MARK_ALREADY_STANDS'; detail: string } | null {
  if (!args.sent || args.wrote) return null;
  if (JSON.stringify(args.held ?? null) === JSON.stringify(args.sent)) return null;
  const stands = args.held
    ? `this issue's mark already names ${args.held.length} artifact(s)`
    : "this issue's mark already stands and names no artifact";
  return {
    code: 'MARK_ALREADY_STANDS',
    detail:
      `${stands}, and the first mark stands, so the artifacts sent were not recorded and nothing ` +
      `changed. To change them, ${CLEAR_THE_MARK}, then mark again with the landing and artifacts ` +
      'that are right.',
  };
}

/** A landing the stamp did not record because a mark already stands, or `null` where it did.
 *  The first stamp wins for the landing as for `merged_at`, so a correction is refused by name
 *  rather than answered as a success that dropped it: docs/modules/issues/merge-mark.md. */
export function standingMarkRefusal(args: {
  sent: string | null;
  wrote: boolean;
  held: MergeMarkColumns;
}): { code: 'MARK_ALREADY_STANDS'; detail: string } | null {
  if (!args.sent || args.wrote) return null;
  const heldLanding = args.held.mergedLanding ?? null;
  if (heldLanding === args.sent) return null;
  const heldKind = mergeMarkKindOf(args.held);
  const stands = heldLanding
    ? `this issue's mark already names ${heldLanding} as where the work landed`
    : `this issue already carries a mark (${heldKind}) that names no landing`;
  return {
    code: 'MARK_ALREADY_STANDS',
    detail:
      `${stands}, and the first mark stands, so ${args.sent} was not recorded and nothing ` +
      `changed. To change it, ${CLEAR_THE_MARK}, then mark again with the landing that is right.`,
  };
}

type ShapeExecutor = Pick<Db, 'select'>;

const sourceTypeOf = sql<string | null>`${projectConfigDocuments.document} -> 'source' ->> 'type'`;

export async function readLandingShape(
  projectId: string,
  executor: ShapeExecutor = db,
): Promise<LandingShape | null> {
  const [row] = await executor
    .select({ sourceType: sourceTypeOf })
    .from(projectConfigDocuments)
    .where(eq(projectConfigDocuments.projectId, projectId))
    .limit(1);
  return landingShapeOf(row?.sourceType ?? null);
}
