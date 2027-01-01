// The release page (REQ-40): one release as a reader reads it, built from Forge's own records. A
// projection of the release read model (`releases.ts:ReleaseDetail`) under one truth rule (BC-13):
// a criterion is claimed only with a pass verdict on the commit the release deploys.
// Everything else it says is a known issue. Design: docs/proposals/release-page.md.

import { z } from "zod";
import { releaseNoteReferences } from "./content-language.js";
import type { CriterionClass } from "./issue-design.js";
import {
	CRITERION_STANDINGS,
	type CriterionStanding,
} from "./issue-vocabulary.js";
import type { Refusal, RefusalStatuses } from "./refusal.js";
import {
	type ReleaseNamer,
	type ReleaseNamingStanding,
	ReleaseNamingStandingSchema,
} from "./release-naming.js";
import {
	RELEASE_STATES,
	RELEASE_VERIFICATIONS,
	RELEASE_VERIFIED_LEVELS,
	type ReleaseChanges,
	type ReleasePendingApproval,
	type ReleasePerson,
	type ReleaseShippedFailing,
	type ReleaseState,
	type ReleaseVerified,
} from "./releases.js";
import type { ReleaseCard, ReleaseVisualsOwed } from "./release-visual.js";
import type { ReleaseStalls } from "./stalls.js";
import {
	digestWordCount,
	WHATS_NEW_KINDS,
	WHATS_NEW_SECTIONS,
	type WhatsNewKind,
	type WhatsNewSection,
} from "./whats-new.js";

/** `user` reads what changed for them; `developer` adds the technical notes (BC-9). */
export const RELEASE_PAGE_VIEWS = ["user", "developer"] as const;
export type ReleasePageViewKind = (typeof RELEASE_PAGE_VIEWS)[number];

const COMMIT = /^[0-9a-f]{40}$/;
const MIB = 1024 * 1024;

// ---- media: a clip or a picture QA kept as verdict evidence (BC-3, BC-4) ----

export const RELEASE_CLIP_MIMES = ["video/webm", "video/mp4"] as const;

const ATTACHMENT_ID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ATTACHMENT_DOWNLOAD =
	/(?:^|\/)api\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/download\/?(?:[?#].*)?$/i;
/** A file kept on a comment (an issue's, or a requirement's: ISS-2396 c7) is served at `/api/comments/attachments/:id`. */
const COMMENT_ATTACHMENT =
	/(?:^|\/)api\/comments\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?(?:[?#].*)?$/i;

/**
 * The attachment id an evidence line names by id, or by its download URL (`/api/attachments/:id/download`,
 * or a comment's `/api/comments/attachments/:id`, relative or whole), lower case; null where it names one by name or names none. The same three
 * spellings the attachment door answers with (`name`, `id`, `url`) are one citation of one file.
 */
export function citedAttachmentId(cited: string): string | null {
	const line = cited.trim();
	if (ATTACHMENT_ID.test(line)) return line.toLowerCase();
	const url = ATTACHMENT_DOWNLOAD.exec(line) ?? COMMENT_ATTACHMENT.exec(line);
	return url?.[1]?.toLowerCase() ?? null;
}

/** Whether an evidence line cites `file`: by its name, its id or its download URL. */
export function citesAttachment(
	cited: string,
	file: { id: string; name: string },
): boolean {
	const line = cited.trim();
	return (
		line === file.name || citedAttachmentId(line) === file.id.toLowerCase()
	);
}
export const RELEASE_PICTURE_MIMES = [
	"image/png",
	"image/jpeg",
	"image/webp",
	"image/gif",
] as const;
export const RELEASE_MEDIA_KINDS = ["clip", "picture"] as const;
export type ReleaseMediaKind = (typeof RELEASE_MEDIA_KINDS)[number];

/** One criterion's clip, as QA records it: short enough to watch inline, small enough to upload. */
export const RELEASE_CLIP_MAX_SECONDS = 20;
/** The deployment's default upload ceiling (`UPLOADS_MAX_BYTES`); a clip over it is re-recorded smaller, never the ceiling raised. */
export const RELEASE_CLIP_MAX_BYTES = 10 * MIB;

/** What a stored file shows on a release page, read off its type; null for a file no page shows. */
export function releaseMediaKindOf(mime: string): ReleaseMediaKind | null {
	if ((RELEASE_CLIP_MIMES as readonly string[]).includes(mime)) return "clip";
	if ((RELEASE_PICTURE_MIMES as readonly string[]).includes(mime))
		return "picture";
	return null;
}

/**
 * The still a clip opens on before it plays: a picture the same verdict cites beside the clip (a
 * recorder writes one per clip). Its link is minted when it is shown, as the clip's is.
 */
export const ReleaseMediaPosterSchema = z.strictObject({
	attachmentId: z.uuid(),
	name: z.string().min(1).max(180),
	mime: z.enum(RELEASE_PICTURE_MIMES),
	url: z.string().min(1).optional(),
});
export type ReleaseMediaPoster = z.infer<typeof ReleaseMediaPosterSchema>;

/**
 * A file a release page shows: an issue attachment that a verdict's `evidence` cites by name. It
 * names the verdict and what that verdict judged, so a reader can trace the picture to its proof: the
 * build's commit, or, where it was judged on a release by version (ISS-900: production names no
 * commit it serves), that release; exactly one.
 */
export const ReleaseMediaRefSchema = z
	.strictObject({
		kind: z.enum(RELEASE_MEDIA_KINDS),
		attachmentId: z.uuid(),
		name: z.string().min(1).max(180),
		mime: z.enum([...RELEASE_CLIP_MIMES, ...RELEASE_PICTURE_MIMES]),
		bytes: z.number().int().positive().max(RELEASE_CLIP_MAX_BYTES),
		verdictId: z.uuid(),
		issueKey: z.string().min(1),
		/** The issue criterion's number and the requirement criterion it traces to, where it traces. */
		criterion: z.strictObject({
			n: z.number().int().positive(),
			bc: z.string().nullable(),
		}),
		commitSha: z.string().regex(COMMIT, "a full 40-hex commit").optional(),
		/** The release its verdict was judged on, where it names one in place of a commit (ISS-900). */
		releaseVersion: z.string().min(1).optional(),
		/** Where a reader fetches the file: set when the page is served or a share is opened, never stored. */
		url: z.string().min(1).optional(),
		/** A clip's opening still, where its verdict cites one; absent on a picture and on media kept before posters. */
		poster: ReleaseMediaPosterSchema.nullable().optional(),
	})
	.refine(
		(m) => (m.commitSha === undefined) !== (m.releaseVersion === undefined),
		{
			error:
				"media names the commit or the release its verdict judged, exactly one",
			path: ["commitSha"],
		},
	);
export type ReleaseMediaRef = z.infer<typeof ReleaseMediaRefSchema>;

// ---- a line's visual: what its judge marked (ISS-1308) ----

/** One file a judge marked as a line's visual: an attachment of the line's issue. */
export const ReleaseVisualFileSchema = z.strictObject({
	attachmentId: z.uuid(),
	name: z.string().min(1).max(180),
	kind: z.enum(RELEASE_MEDIA_KINDS),
	mime: z.enum([...RELEASE_CLIP_MIMES, ...RELEASE_PICTURE_MIMES]),
	bytes: z.number().int().positive(),
	/** Where a reader fetches it: set when the page is served or a share is opened, never stored. */
	url: z.string().min(1).optional(),
});
export type ReleaseVisualFile = z.infer<typeof ReleaseVisualFileSchema>;

/**
 * The clip or shots a New or Fixed line shows: the files the judge marked on a passing verdict of
 * its issue (`POST /api/issues/:id/verdicts`, `releaseVisual`), never a file core picked. `desktop`
 * shows at 16:10 and `phone` at 9:19.5; each is a clip or a picture, at least one is set. `still` is
 * the picture a clip opens on and `seconds` the clip's length, as the judge's recorder wrote them.
 */
export const ReleaseLineVisualSchema = z.strictObject({
	desktop: ReleaseVisualFileSchema.nullable(),
	phone: ReleaseVisualFileSchema.nullable(),
	still: ReleaseVisualFileSchema.nullable(),
	seconds: z.number().int().min(1).nullable(),
	/** The verdict that marked it, and its criterion's number on the issue. */
	verdictId: z.uuid(),
	criterion: z.number().int().min(1),
});
export type ReleaseLineVisual = z.infer<typeof ReleaseLineVisualSchema>;

// ---- a line's outside-call proof: what its judge said (ISS-1329) ----

/**
 * How a verdict proved its criterion's call to an outside provider (`POST /api/issues/:id/verdicts`,
 * `integrationProof`): `live` against the provider or its test account, `simulated` against a mock.
 * A line reads `simulated` while any of its issue's criteria rests on a mock, so a release whose
 * outside call ran only against a simulation never reads as proven live.
 */
export const INTEGRATION_PROOFS = ["live", "simulated"] as const;
export type IntegrationProof = (typeof INTEGRATION_PROOFS)[number];

// ---- the truth rule (BC-13, BC-8) ----

/** Why a criterion the release carries is not claimed: its verdict on this build, or none on it, or
 *  an owner's decision accepting another proof of it (`accepted`, REQ-36 BC-22). */
export const RELEASE_KNOWN_ISSUE_STANDINGS = [
	"fail",
	"short",
	"skipped",
	"not_judged",
	"accepted",
] as const;
export type ReleaseKnownIssueStanding =
	(typeof RELEASE_KNOWN_ISSUE_STANDINGS)[number];

export interface ReleaseVerdictReading {
	verdict: "pass" | "short" | "fail" | "skipped";
	identityKind: string | null;
	commitSha: string | null;
	/** The build a `runtime` verdict was judged on, as it served it; null on every other identity. */
	runtimeRef: string | null;
	/** The release a `release` verdict was judged on (ISS-900); absent or null on every other identity. */
	releaseVersion?: string | null;
	/** The owner's decision a commit pass names as accepting its proof (REQ-36 BC-22); absent or null otherwise. */
	acceptedOn?: string | null;
	at: string;
}

const NO_VERSIONS: ReadonlySet<string> = new Set();

/**
 * Whether a verdict was judged on a release's `build`, the one place every count of a release's proof
 * reads it (REQ-36 BC-18..BC-20): where the project names no testing environment (`judgedOn` null),
 * a verdict whose identity is that commit; where it names one, only a verdict judged on the running
 * build at that commit (`runtime`, whatever corroborated it), and never a commit verdict, which gates
 * the merge. A code-property criterion is the exception, read by `countedForClass` (ISS-914): only the
 * review judges it, against the diff, so its commit pass proves it. A verdict judged on a release (ISS-900: where production
 * names no commit it serves, a release is its agent's record by version) counts on a release whose
 * `versions` hold the one it names: that release, those its record says it carries, and those that
 * carry it (`released-line.ts:versionsCountedOn`), whether or not the release names a build.
 */
export function judgedOnReleaseBuild(
	v: Pick<
		ReleaseVerdictReading,
		"identityKind" | "commitSha" | "runtimeRef" | "releaseVersion"
	>,
	build: string | null,
	judgedOn: string | null,
	versions: ReadonlySet<string> = NO_VERSIONS,
): boolean {
	if (v.identityKind === "release")
		return v.releaseVersion != null && versions.has(v.releaseVersion);
	if (build === null) return false;
	if (judgedOn === null) {
		return v.identityKind === "commit" && v.commitSha === build;
	}
	return v.identityKind === "runtime" && v.runtimeRef?.toLowerCase() === build;
}

/**
 * The verdicts a release reads a criterion by: those judged on it (`judgedOnReleaseBuild`), or, on a
 * release with no build (a draft, or a release recorded by version alone), every one but a verdict on
 * another release. A commit pass naming an owner's decision that accepts its proof counts on every
 * release carrying its issue, whatever build it names and wherever the project is judged (REQ-36
 * BC-22): it stands accepted there, and the verified rule never proves it (`verified-rule.ts:acceptedWhy`).
 */
export function countedOnRelease(
	v: Pick<
		ReleaseVerdictReading,
		"identityKind" | "commitSha" | "runtimeRef" | "releaseVersion" | "acceptedOn"
	>,
	build: string | null,
	judgedOn: string | null,
	versions: ReadonlySet<string> = NO_VERSIONS,
): boolean {
	if (v.acceptedOn && v.identityKind === "commit") return true;
	if (build === null && v.identityKind !== "release") return true;
	return judgedOnReleaseBuild(v, build, judgedOn, versions);
}

/**
 * The verdicts a release reads a criterion of class `criterionClass` by: those `countedOnRelease`
 * counts, and on a code-property criterion every commit verdict recorded after the issue's last
 * reopen (`reopenedAt`, ISO; null where it was never reopened) too, wherever the project is judged
 * and whatever build the release names (ISS-914). Only the review judges a code property, against the
 * diff (`issue-design.ts:JUDGE_OF_CLASS`), and QA is refused on it (`VERDICT_JUDGED_BY_REVIEW`), so a
 * runtime pass at the build is one it can never earn. Forge reads no commit ancestry
 * (release-is-the-agents-record), so the commit is not compared with the build; a reopen means the
 * code changed, so a review before it counts no more. An observable or server-side criterion, and
 * one with no class recorded, read exactly as `countedOnRelease`.
 */
export function countedForClass(
	v: Pick<
		ReleaseVerdictReading,
		"identityKind" | "commitSha" | "runtimeRef" | "releaseVersion" | "acceptedOn" | "at"
	>,
	criterionClass: CriterionClass | null,
	build: string | null,
	judgedOn: string | null,
	versions: ReadonlySet<string> = NO_VERSIONS,
	reopenedAt: string | null = null,
): boolean {
	if (countedOnRelease(v, build, judgedOn, versions)) return true;
	if (criterionClass !== "code_property" || v.identityKind !== "commit")
		return false;
	return reopenedAt === null || Date.parse(v.at) > Date.parse(reopenedAt);
}

/** Why a release criterion with no verdict on the running build is not proven, naming the environment (REQ-36 BC-19). */
export const notJudgedOnWhy = (judgedOn: string, build: string): string =>
	`Not judged on ${judgedOn} at ${build.slice(0, 12)}`;

/** Why a code-property criterion no pass proves is not proven: the review owes its pass (ISS-914). */
export const reviewPassOwedWhy =
	"Not reviewed: the diff review owes its pass";

/** Why a criterion of class `criterionClass` no verdict on the release's build proves is not proven. */
export const unjudgedOnReleaseWhy = (
	criterionClass: CriterionClass | null,
	judgedOn: string,
	build: string,
): string =>
	criterionClass === "code_property"
		? reviewPassOwedWhy
		: notJudgedOnWhy(judgedOn, build);

/** Whether a release page claims a criterion, as its release record weighed it (core `release-page/claims.ts:claimsOf`). */
export type ReleaseClaim =
	| { claimed: true; at: string }
	| {
			claimed: false;
			standing: ReleaseKnownIssueStanding;
			/** The newest verdict on another build, so `not_judged` can say where it was judged instead. */
			elsewhere: {
				verdict: ReleaseVerdictReading["verdict"];
				commitSha: string | null;
			} | null;
	  };

/**
 * The build a release describes and counts its criteria on: the commit it was cut at and deploys;
 * none on a draft nobody cut, and none where the record holds no full commit.
 */
export function releaseBuildOf(
	state: ReleaseState,
	head: string | null,
): string | null {
	if (state === "draft" || !head) return null;
	return COMMIT.test(head) ? head : null;
}

// ---- highlights (BC-2, BC-3) ----

export const RELEASE_HIGHLIGHTS_MIN = 1;
export const RELEASE_HIGHLIGHTS_MAX = 3;
export const RELEASE_HIGHLIGHT_TITLE_MAX = 80;
export const RELEASE_HIGHLIGHT_BODY_WORDS_MAX = 40;

/**
 * One highlight as the assistant drafts it: one requirement the release completes or advances, what
 * it now does for the reader, the criteria it claims (each a pass on the build), and the clip or
 * picture from QA evidence that shows it (REQ-70 BC-2). A highlight nothing shows is never written:
 * the drafter picks a requirement QA kept a clip or picture of, or the QA agent records one.
 */
export const ReleaseHighlightSchema = z.strictObject({
	requirement: z.strictObject({
		key: z.string().min(1),
		title: z.string().min(1),
	}),
	title: z.string().trim().min(1).max(RELEASE_HIGHLIGHT_TITLE_MAX),
	body: z
		.string()
		.trim()
		.min(1)
		.refine((b) => digestWordCount(b) <= RELEASE_HIGHLIGHT_BODY_WORDS_MAX, {
			error: `a highlight body runs to ${RELEASE_HIGHLIGHT_BODY_WORDS_MAX} words at most`,
		}),
	/** The requirement's BC codes this highlight claims; never empty, since a highlight says something works. */
	claims: z.array(z.string().min(1)).min(1),
	media: ReleaseMediaRefSchema,
});
export type ReleaseHighlight = z.infer<typeof ReleaseHighlightSchema>;

/** A highlight as drafted, before it is judged: its media may be missing, which the judge refuses. */
export type ReleaseHighlightDraft = Omit<ReleaseHighlight, "media"> & {
	media: ReleaseMediaRef | null;
};

/**
 * A highlight kept before REQ-70 BC-2, which may say why no clip or picture shows it (`mediaGap`). A
 * release that ended keeps the highlights it ended with, and a share keeps what it froze, so this
 * shape is still read there; nothing drafts it any more.
 */
export const ReleaseHighlightKeptSchema = z
	.strictObject({
		requirement: ReleaseHighlightSchema.shape.requirement,
		title: ReleaseHighlightSchema.shape.title,
		body: ReleaseHighlightSchema.shape.body,
		claims: ReleaseHighlightSchema.shape.claims,
		media: ReleaseMediaRefSchema.nullable(),
		/** Set exactly when `media` is null: why no clip or picture shows it. */
		mediaGap: z.string().min(1).nullable(),
	})
	.refine((h) => (h.media === null) !== (h.mediaGap === null), {
		error:
			"a highlight carries media or says why it has none, never both and never neither",
		path: ["mediaGap"],
	});
export type ReleaseHighlightKept = z.infer<typeof ReleaseHighlightKeptSchema>;

/** A highlight as a page shows it: drafted under today's rule, or kept by a release that ended before it. */
export const ReleaseShownHighlightSchema = z.union([
	ReleaseHighlightSchema,
	ReleaseHighlightKeptSchema,
]);
export type ReleaseShownHighlight = ReleaseHighlight | ReleaseHighlightKept;

/**
 * The release states that end a release: it shipped, landed, failed or was aborted. Its page is history from
 * then on, so a rule tightened after it ended never changes it (REQ-70): it keeps the highlights and
 * reads the notes it ended with, and nothing drafts its highlights again.
 */
export const RELEASE_ENDED_STATES = [
	"shipped",
	"landed",
	"failed",
	"aborted",
] as const;
export const releaseEnded = (state: ReleaseState): boolean =>
	(RELEASE_ENDED_STATES as readonly string[]).includes(state);

export const RELEASE_HIGHLIGHTS_STATES = [
	"drafted",
	"none",
	"pending",
	"failed",
] as const;
export type ReleaseHighlightsState = (typeof RELEASE_HIGHLIGHTS_STATES)[number];

/**
 * The release's highlights as stored and refreshed: `drafted` at the cut and again whenever a verdict
 * on the build changes what may be claimed, until the release ends; `none` where the release completes
 * or advances no requirement, or ended before any was drafted; `pending` while a draft is owed;
 * `failed` with the refusal the last draft earned.
 */
export const ReleaseHighlightsSchema = z.discriminatedUnion("state", [
	z.strictObject({
		state: z.literal("drafted"),
		highlights: z
			.array(ReleaseShownHighlightSchema)
			.min(RELEASE_HIGHLIGHTS_MIN)
			.max(RELEASE_HIGHLIGHTS_MAX),
		/** The gateway model that wrote it, as the gateway names it. */
		model: z.string().min(1),
		draftedAt: z.iso.datetime({ offset: true }),
		/** A digest of the facts it was drafted from; a different digest means it is owed again. */
		sourceDigest: z.string().min(1),
	}),
	z.strictObject({ state: z.literal("none"), why: z.string().min(1) }),
	z.strictObject({
		state: z.literal("pending"),
		since: z.iso.datetime({ offset: true }),
	}),
	z.strictObject({
		state: z.literal("failed"),
		at: z.iso.datetime({ offset: true }),
		refusals: z.array(
			z.strictObject({
				code: z.string(),
				path: z.string(),
				detail: z.string(),
			}),
		),
	}),
]);
export type ReleaseHighlights = z.infer<typeof ReleaseHighlightsSchema>;

/**
 * What the drafter is shown, and the only thing a highlight may draw on: the Product record of each
 * requirement the release completes or advances (title, summary, criterion statements), the codes
 * the truth rule lets it claim, and the media that release's verdicts kept of those claims, each under
 * the requirement its criterion traces, so one requirement never borrows another's clip. Never the codebase.
 */
export interface ReleaseHighlightFacts {
	version: string;
	requirements: {
		key: string;
		title: string;
		/** The requirement's own words the drafter read: its tldr and its criterion statements. */
		text: string;
		completes: boolean;
		claimable: string[];
		/** The clips and pictures pass verdicts on the build kept of its claimable criteria, clips first. */
		media: ReleaseMediaRef[];
	}[];
}

/** The media a highlight of `requirement` claiming `claims` may show. */
export const highlightMediaOf = (
	requirement: ReleaseHighlightFacts["requirements"][number],
	claims: readonly string[],
): ReleaseMediaRef[] =>
	requirement.media.filter(
		(m) => m.criterion.bc !== null && claims.includes(m.criterion.bc),
	);

const NUMERAL = /\d+(?:[.,:]\d+)*/g;
/** The figures a text states, as written. */
export function numeralsIn(text: string): string[] {
	return text.match(NUMERAL) ?? [];
}

/**
 * Every reason a set of drafted highlights may not be shown, by the code a refusal names it with; an
 * empty list means it may. A drafter that earns a refusal retries once with it, then stores `failed`.
 */
export function judgeHighlights(
	highlights: readonly ReleaseHighlightDraft[],
	facts: ReleaseHighlightFacts,
): Refusal[] {
	const out: Refusal[] = [];
	const shown = facts.requirements.filter((r) => r.media.length > 0);
	if (facts.requirements.length > 0 && shown.length === 0)
		return [
			{
				code: "RELEASE_HIGHLIGHTS_NO_MEDIA",
				path: "highlights",
				detail: `QA kept no clip or picture of any criterion ${facts.version} proves (${facts.requirements.map((r) => `${r.key} ${r.claimable.join(", ")}`).join("; ")}), so no highlight can show one; the QA agent records a clip of one on this build`,
			},
		];
	const want =
		facts.requirements.length === 0
			? "none, since the release completes or advances no requirement"
			: `${RELEASE_HIGHLIGHTS_MIN} to ${Math.min(RELEASE_HIGHLIGHTS_MAX, shown.length)}, one per requirement QA kept a clip or picture of`;
	const max = Math.min(RELEASE_HIGHLIGHTS_MAX, shown.length);
	const min = Math.min(RELEASE_HIGHLIGHTS_MIN, max);
	if (highlights.length < min || highlights.length > max)
		out.push({
			code: "RELEASE_HIGHLIGHT_COUNT",
			path: "highlights",
			detail: `${highlights.length} highlights; this release takes ${want}`,
		});
	const seen = new Set<string>();
	highlights.forEach((h, i) => {
		const at = `highlights.${i}`;
		const req = facts.requirements.find((r) => r.key === h.requirement.key);
		if (!req) {
			out.push({
				code: "RELEASE_HIGHLIGHT_REQUIREMENT_FOREIGN",
				path: `${at}.requirement`,
				detail: `${h.requirement.key} is not a requirement ${facts.version} completes or advances`,
			});
			return;
		}
		if (seen.has(req.key))
			out.push({
				code: "RELEASE_HIGHLIGHT_REPEATED",
				path: `${at}.requirement`,
				detail: `${req.key} already has a highlight; one highlight per requirement`,
			});
		seen.add(req.key);
		for (const code of h.claims)
			if (!req.claimable.includes(code))
				out.push({
					code: "RELEASE_HIGHLIGHT_UNCLAIMED",
					path: `${at}.claims`,
					detail: `${req.key} ${code} has no pass verdict on the build ${facts.version} describes`,
				});
		for (const field of ["title", "body"] as const) {
			const found = releaseNoteReferences(h[field]);
			if (found.length > 0)
				out.push({
					code: "RELEASE_HIGHLIGHT_JARGON",
					path: `${at}.${field}`,
					detail: `${field} carries ${found.join(", ")}: a person using the product cannot follow these`,
				});
		}
		const backed = new Set(
			numeralsIn(`${req.title} ${req.text} ${facts.version}`),
		);
		for (const n of numeralsIn(`${h.title} ${h.body}`))
			if (!backed.has(n))
				out.push({
					code: "RELEASE_HIGHLIGHT_FIGURE_UNBACKED",
					path: at,
					detail: `"${n}" is not a figure ${req.key}'s record states`,
				});
		const showable = highlightMediaOf(req, h.claims);
		const media = h.media;
		if (showable.length === 0)
			out.push({
				code: "RELEASE_HIGHLIGHT_MEDIA_MISSING",
				path: `${at}.media`,
				detail: `QA kept no clip or picture of ${req.key} ${h.claims.join(", ")} on this build; highlight ${shown.length > 0 ? `a requirement it kept one of (${shown.map((r) => r.key).join(", ")})` : "another requirement"}, or the QA agent records a clip of it`,
			});
		else if (media === null)
			out.push({
				code: "RELEASE_HIGHLIGHT_MEDIA_MISSING",
				path: `${at}.media`,
				detail: `${showable.length} clip or picture of its claims is kept (${showable[0]?.name}); a highlight shows one`,
			});
		else if (!showable.some((m) => m.attachmentId === media.attachmentId))
			out.push({
				code: "RELEASE_HIGHLIGHT_MEDIA_FOREIGN",
				path: `${at}.media`,
				detail: `${media.name} is not evidence of a criterion this highlight claims in ${facts.version}`,
			});
	});
	return out;
}

// ---- the page (BC-1, BC-5..9, BC-12) ----

/**
 * Who approved it (BC-1), and whether the release setting asked anyone to (BC-12): `not_asked` where
 * it asks nobody and nobody approved of their own accord; an approval given anyway still shows.
 * `unapproved` where gate `release_approval` advised an approval and the release went ahead with no
 * person's (REQ-79 r6): `at` is when its first production act was recorded so.
 */
export interface ReleasePageApproval {
	required: boolean;
	state: "not_asked" | "pending" | "approved" | "returned" | "unapproved";
	by: ReleasePerson | null;
	at: string | null;
}

export interface ReleasePageHeader {
	version: string;
	/** The release's name and summary, written once it is drafted (REQ-40 BC-14); null until written. */
	name: string | null;
	summary: string | null;
	/** Whether the name is written, owed to the assistant, or refused and why; absent on a share frozen before it was said. */
	naming?: ReleaseNamingStanding | undefined;
	/** Who names it while it is unnamed (ISS-590); absent once named, and on a share, which names no person. */
	namer?: ReleaseNamer | undefined;
	state: ReleaseState;
	releasedAt: string | null;
	/** Where it runs: the production environment the release was verified on. */
	environment: { name: string | null; url: string | null } | null;
	/** The build the page describes: the commit the release was cut at and deploys; null on a draft nobody cut. `verified` says whether it was proven live. */
	build: string | null;
	verified: ReleaseVerified;
	approval: ReleasePageApproval;
	/**
	 * Who may approve the release (REQ-70 BC-1), shown beside who decided; absent on a share, which
	 * names no person, and on a page read before it was said (ISS-1164).
	 */
	approvers?: ReleasePerson[] | undefined;
	pendingApproval?: ReleasePendingApproval | null | undefined;
	/** What a recorded landing shipped failing, said loud to every reader (REQ-45 BC-14); null where nothing did. */
	shippedFailing: ReleaseShippedFailing | null;
	/**
	 * A draft its master records rather than cuts: the project declares no production, so the gate
	 * stands at NO_RELEASE_GATE and no run is cut (ISS-1019). False on every release cut as a run.
	 */
	recordedNotCut: boolean;
}

/**
 * One carried criterion proven on `header.build` by the rule a requirement counts by (core
 * contracts `verified-rule.ts:unverifiedWhy`), in its own wording, so two criteria proving one requirement criterion
 * read apart: `issueKey` and `n` name it, and `code` is the requirement criterion it traces (null
 * where it traces none). `short` is false on every page read since a short stopped counting as proven
 * (2026-10-14); a share frozen before then may carry true, and reads as it was frozen.
 */
export interface ReleasePageProven {
	code: string | null;
	statement: string;
	short: boolean;
	issueKey: string | null;
	/** Its number on its issue; null on a share frozen before rows carried it. */
	n: number | null;
	/**
	 * Proven by the building run's own pass, recorded before the builder-pass cutover
	 * (`verified-rule.ts:BUILDER_PASS_CUTOVER`); false on a share frozen before rows said so.
	 */
	countedUnderCutover: boolean;
}

/** The carried criteria of one group, each row one issue criterion: what the header counts, listed. */
export interface ReleasePageCriteria {
	proven: ReleasePageProven[];
	/** How many of its carried issue criteria are not proven on the build: the known issues among them. */
	unproven: number;
}

/** One requirement criterion the build proves, said once in its own wording: the rows tracing it prove it. */
export interface ReleasePageCode {
	code: string;
	statement: string;
}

export interface ReleasePageRequirement extends ReleasePageCriteria {
	key: string;
	title: string;
	completes: boolean;
	/**
	 * The requirement's own criteria, counted in them: how many are live, and each the build proves
	 * (one proven row tracing it is enough), in code order. Null on a share frozen before it was counted.
	 */
	business: { total: number; proven: ReleasePageCode[] } | null;
}

/**
 * One change as users read it (`customer-notes.ts:customerNotes` output), with the kind its section
 * reads as and the section itself, so a Security entry groups apart from the fixes its kind folds it
 * into; `section` is null or absent where a row was made before it carried one (a share frozen
 * earlier). `line` is the note's short title, or the whole sentence of a note written before titles;
 * `detail` is the one sentence a titled note says in full (REQ-40 BC-6). Neither is ever cut.
 */
export interface ReleasePageChange {
	issueKey: string;
	kind: WhatsNewKind;
	section?: WhatsNewSection | null;
	line: string;
	detail: string | null;
	/** The requirement the change's issue traces, for the row's link; null where it traces none. */
	requirementKey: string | null;
	/**
	 * The screen a user meets the change on: its issue's module (the primary module label, else its
	 * first), the smallest record that names one (ISS-1001). Null where the issue has no module, and
	 * on a share frozen before screens were read.
	 */
	screen?: string | null;
	/** The clip or shots its judge marked (ISS-1308); null where none is marked, absent on a share frozen before. */
	visual?: ReleaseLineVisual | null;
	/**
	 * Whether its landing touched a `ui` surface, so a line showing nothing reads as having no screen
	 * or as owing a visual: null where its landing names nothing, absent on a share frozen before.
	 */
	ui?: boolean | null;
	/**
	 * How its outside call was proven, as its judges said (ISS-1329): `simulated` while any criterion's
	 * newest saying is a mock, else `live`; null where no judge said, absent on a share frozen before.
	 */
	proof?: IntegrationProof | null;
}

/**
 * Why a change is internal (REQ-40 BC-16): its note says nobody using the product sees it (`skip`),
 * or its issue only carries another change of this release out (`carries`, a publish or a contract).
 */
export const RELEASE_INTERNAL_WHYS = ["skip", "carries"] as const;

export interface ReleasePageInternal {
	issueKey: string;
	title: string;
	why: (typeof RELEASE_INTERNAL_WHYS)[number];
}

/** The changes nobody using the product sees: counted on every view, listed only on the developer one. */
export interface ReleasePageInternals {
	count: number;
	/** Null on the user view. */
	changes: ReleasePageInternal[] | null;
}

/** What an admin must do once the release lands (BC-7). */
export const RELEASE_ACTION_KINDS = [
	"setting",
	"migration",
	"permission",
	/** A step an issue's note names for an admin (`releaseNotes.adminSteps`), said as its writer said it. */
	"step",
] as const;
export type ReleaseActionKind = (typeof RELEASE_ACTION_KINDS)[number];

export interface ReleaseActionItem {
	kind: ReleaseActionKind;
	/** The act, in a sentence an admin follows. */
	sentence: string;
	/** The artifact that owes it: a migration file, a permission key, a project-config path; null on a written step. */
	ref: string | null;
	issues: string[];
}

/** Whether an ask's sentence already names its artifact, so a reader prints the ref once. */
export const actionSaysRef = (
	a: Pick<ReleaseActionItem, "sentence" | "ref">,
): boolean => a.ref === null || a.sentence.includes(a.ref);

export interface ReleaseKnownIssue {
	issueKey: string;
	requirementKey: string | null;
	bc: string | null;
	statement: string;
	standing: ReleaseKnownIssueStanding;
	reason: string | null;
	elsewhere: { verdict: CriterionStanding; commitSha: string | null } | null;
}

/**
 * What the release's own commit range ships, as the run that cut it reported it from its checkout
 * (`ReleaseRangeReport`) rather than what an issue filled in (BC-7, BC-9): `base` is the commit the
 * previous shipped release served and `head` the commit this one deploys. A range not reported, or
 * reported for another head, says why, so a page never reads "None" for what nobody looked at.
 */
export type ReleaseShipped =
	| {
			state: "read";
			base: string;
			head: string;
			/** Migration files the range adds to the journal, as `<dir>/<tag>.sql`. */
			migrations: string[];
			/** Paths under a `migrations/` directory the reader does not recognise, named so they never read as no schema change. */
			unrecognisedMigrations: string[];
			/** Operations of the generated API contract the range adds, changes or removes: `added GET /api/x`. */
			contracts: string[];
			/** Package dependency moves: `packages/core: hono 4.1.0 -> 4.2.0`. */
			dependencies: string[];
			/** Environment settings a deployment file of the range names that its base did not. */
			settings: { name: string; required: boolean }[];
			/**
			 * Gate issues outside the release's roster whose landing the range could not be checked
			 * against, each with why (ISS-962); null on a reading kept before that check existed.
			 */
			unchecked: ReleaseRangeUnchecked[] | null;
	  }
	| { state: "unread"; why: string };

/** A gate issue outside a release's roster whose landing its range could not be placed against, and why. */
export interface ReleaseRangeUnchecked {
	issueKey: string;
	/** The commit its merge names; null where it names none. */
	commit: string | null;
	why: string;
}

/** The changed files of a range, as the release run's checkout names them; a rename is its old path removed and its new one added. */
export const RELEASE_RANGE_CHANGES = ["added", "changed", "removed"] as const;

const RangeChangeSchema = z.strictObject({
	path: z.string().trim().min(1).max(1000),
	change: z.enum(RELEASE_RANGE_CHANGES),
});

/** At most this many commits go with one range report. */
export const RANGE_COMMITS_MAX = 5_000;

/** One commit of a release's range: its subject line and the paths it changed against its first parent. */
export const RangeCommitSchema = z.strictObject({
	sha: z.string().regex(COMMIT, "a range commit is a full 40-hex commit"),
	subject: z.string().max(2_000),
	paths: z.array(z.string().trim().min(1).max(1000)).max(20_000),
});
export type RangeCommit = z.infer<typeof RangeCommitSchema>;

/** The release run asks which of its range's changed files the reader reads. */
export const ReleaseRangeReadsBodySchema = z.strictObject({
	changes: z.array(RangeChangeSchema).max(20_000),
});

/**
 * What the run that cut a release reports of its range (BC-7, BC-9), from the checkout on its box:
 * every file changed `base...head`, and the text at each end of each file the reader reads (`null`
 * where the file does not exist at that end). Core reads it with the one reader and keeps the
 * reading on the release run; no source host is called.
 */
export const ReleaseRangeReportSchema = z.strictObject({
	base: z.string().regex(COMMIT, "base is a full 40-hex commit"),
	head: z.string().regex(COMMIT, "head is a full 40-hex commit"),
	changes: z.array(RangeChangeSchema).max(20_000),
	/**
	 * Each commit of `base..head`, its subject and the files it changed, so the files of an issue
	 * that landed over several commits are the paths of every commit whose subject names it (ISS-1259).
	 * Absent from a runner that predates it: the range is kept, and no issue's files are read from it.
	 */
	commits: z
		.array(RangeCommitSchema)
		.max(
			RANGE_COMMITS_MAX,
			`a range report names at most ${RANGE_COMMITS_MAX} commits`,
		)
		.optional(),
	files: z
		.array(
			z.strictObject({
				path: z.string().trim().min(1).max(1000),
				base: z.string().nullable(),
				head: z.string().nullable(),
			}),
		)
		.max(200),
});
export type ReleaseRangeReport = z.infer<typeof ReleaseRangeReportSchema>;

/** Where a release run's range starts: the commit the release shipped before it served, or why there is none. */
export type ReleaseRangeBase =
	| { base: string; why: null }
	| { base: null; why: string };

/**
 * What core's replay of the room agent's replies concluded on this release (ISS-1528): `not_required`
 * where the release touched no room-agent file, `error` where the replay itself failed, each with its
 * reason; a fail names the thread and rule of each finding.
 */
export const RELEASE_REPLAY_VERDICTS = [
	"pass",
	"fail",
	"not_run",
	"not_required",
	"error",
] as const;
export interface ReleaseReplayShape {
	replies: number;
	questions: number;
	questionsInShape: number;
	medianLines: number;
	longestLines: number;
	pictures?: ReleaseReplayPictures;
}
export interface ReleaseReplayPictures {
	screens: number;
	screensPictured: number;
	flowsAndChoices: number;
	flowsAndChoicesPictured: number;
	unrecorded: number;
}
export interface ReleaseReplayThreadShape {
	thread: string;
	before: ReleaseReplayShape;
	after: ReleaseReplayShape;
}
export interface ReleaseReplayView {
	verdict: (typeof RELEASE_REPLAY_VERDICTS)[number];
	reason: string;
	checkedAt: string;
	threads: number;
	replies: number;
	findings: { thread: string; rule: string }[];
	/** How many room-agent issues the replay sent back to not done. */
	reopened: number;
	shape?: {
		before: ReleaseReplayShape;
		after: ReleaseReplayShape;
		threads?: ReleaseReplayThreadShape[];
	} | null;
}

/** The developer view's addition (BC-9). */
export interface ReleaseTechnicalNotes {
	notes: { issueKey: string; title: string; technical: string }[];
	migrations: string[];
	contracts: string[];
	dependencies: string[];
	/** New environment settings, each saying whether the deployment refuses to start without it. */
	settings: string[];
	changes: ReleaseChanges;
	/** The room-agent replay's conclusion on this release; null where core holds none for its run (no run, or the replay never reached it). */
	replay?: ReleaseReplayView | null;
}

/**
 * An issue the release carries whose user-facing line the page does not show, named rather than
 * invented: `no_note` where it has none, `held` where its line names what a reader cannot follow,
 * `reworked` where it was reopened after this release claimed it and its line now says a later round.
 */
export const RELEASE_PAGE_UNNOTED_WHYS = [
	"no_note",
	"held",
	"reworked",
	/** Its note has no short title yet (written before titles); it shows once its writer gives it one. */
	"untitled",
	/** Its note says more or less than one sentence; it shows once its writer says it in one. */
	"not_one_sentence",
] as const;

export interface ReleasePageUnnoted {
	issueKey: string;
	title: string;
	why: (typeof RELEASE_PAGE_UNNOTED_WHYS)[number];
}

export interface ReleasePage {
	view: ReleasePageViewKind;
	projectId: string;
	header: ReleasePageHeader;
	highlights: ReleaseHighlights;
	requirements: ReleasePageRequirement[];
	/** The carried criteria of issues that trace no requirement; null where every issue traces one. */
	untraced: ReleasePageCriteria | null;
	improvements: ReleasePageChange[];
	fixes: ReleasePageChange[];
	/** The developer view's lines that touched a screen and show nothing, counted (ISS-1308); null on the user view. */
	visualsOwed: ReleaseVisualsOwed | null;
	/**
	 * What a master's release post in the project's thread carries (ISS-1308,
	 * `release-visual.ts:releaseCardOf`); null on a share, which no master posts from.
	 */
	card: ReleaseCard | null;
	internal: ReleasePageInternals;
	withoutNotes: ReleasePageUnnoted[];
	actionRequired: ReleaseActionItem[];
	/** What the commit range was read as: where it is unread, "nothing required" is not claimed. */
	shipped: ReleaseShipped;
	knownIssues: ReleaseKnownIssue[];
	/** Null on the user view. */
	technical: ReleaseTechnicalNotes | null;
	/**
	 * What stalled delivery of this release's issues, counted by cause (REQ-67 BC-7). Null on a frozen
	 * share: a stall is the team's record, not the reader's, so a share neither carries nor denies one.
	 */
	stalls: ReleaseStalls | null;
	can: { share: boolean; export: boolean; approve: boolean };
}

const ISO = z.iso.datetime({ offset: true });
const PersonSchema = z.strictObject({
	id: z.string().min(1),
	name: z.string(),
	kind: z.enum(["human", "agent"]),
});
// a share frozen before every carried criterion was listed has a code on each row and no issue key;
// one frozen before rows carried their own wording has no number, its row saying the code's wording
const ProvenSchema = z.strictObject({
	code: z.string().min(1).nullable(),
	statement: z.string(),
	short: z.boolean().default(false),
	issueKey: z.string().min(1).nullable().default(null),
	n: z.number().int().min(1).nullable().default(null),
	countedUnderCutover: z.boolean().default(false),
});
// a share frozen before titles holds each change's whole sentence as its line, with no detail
const ChangeSchema = z.strictObject({
	issueKey: z.string().min(1),
	kind: z.enum(WHATS_NEW_KINDS),
	section: z.enum(WHATS_NEW_SECTIONS).nullable().default(null),
	line: z.string().min(1),
	detail: z.string().min(1).nullable().default(null),
	requirementKey: z.string().min(1).nullable().default(null),
	screen: z.string().min(1).nullable().default(null),
	// a share frozen before lines carried their judge's visual shows none
	visual: ReleaseLineVisualSchema.nullable().default(null),
	ui: z.boolean().nullable().default(null),
	// a share frozen before lines carried their outside-call proof says none
	proof: z.enum(INTEGRATION_PROOFS).nullable().default(null),
});

/**
 * The user view of a release page as a share freezes it (BC-11): every section a reader sees, no
 * technical notes, and nothing a reader of the link may act on. A frozen page that does not parse is
 * refused, never stored half-readable.
 */
export const ReleasePageSnapshotSchema = z.strictObject({
	view: z.literal("user"),
	projectId: z.uuid(),
	header: z.strictObject({
		version: z.string().min(1),
		name: z.string().min(1).nullable().default(null),
		summary: z.string().min(1).nullable().default(null),
		naming: ReleaseNamingStandingSchema.optional(),
		state: z.enum(RELEASE_STATES),
		releasedAt: ISO.nullable(),
		environment: z
			.strictObject({ name: z.string().nullable(), url: z.string().nullable() })
			.nullable(),
		build: z.string().regex(COMMIT, "a full 40-hex commit").nullable(),
		verified: z.strictObject({
			level: z.enum(RELEASE_VERIFIED_LEVELS),
			proven: z.number().int().min(0),
			total: z.number().int().min(0),
			check: z.enum(RELEASE_VERIFICATIONS).nullable(),
			provider: z.string().nullable(),
			// a share frozen before the testing environment was read counted commit verdicts
			judgedOn: z.string().nullable().default(null),
		}),
		approval: z.strictObject({
			required: z.boolean(),
			state: z.enum([
				"not_asked",
				"pending",
				"approved",
				"returned",
				"unapproved",
			]),
			by: PersonSchema.nullable(),
			at: ISO.nullable(),
		}),
		// a share frozen before a landing said what it shipped failing reads as saying nothing
		shippedFailing: z
			.strictObject({
				count: z.number().int().min(1),
				criteria: z.array(
					z.strictObject({
						issueId: z.string().min(1),
						issueKey: z.string().min(1),
						criterion: z.number().int().min(1),
					}),
				),
				sentence: z.string().min(1),
			})
			.nullable()
			.default(null),
		// a share frozen before a draft said it is recorded, not cut, reads as cut (ISS-1019)
		recordedNotCut: z.boolean().default(false),
	}),
	highlights: ReleaseHighlightsSchema,
	requirements: z.array(
		z.strictObject({
			key: z.string().min(1),
			title: z.string().min(1),
			completes: z.boolean(),
			proven: z.array(ProvenSchema),
			unproven: z.number().int().min(0),
			business: z
				.strictObject({
					total: z.number().int().min(0),
					proven: z.array(
						z.strictObject({ code: z.string().min(1), statement: z.string() }),
					),
				})
				.nullable()
				.default(null),
		}),
	),
	untraced: z
		.strictObject({
			proven: z.array(ProvenSchema),
			unproven: z.number().int().min(0),
		})
		.nullable()
		.default(null),
	improvements: z.array(ChangeSchema),
	fixes: z.array(ChangeSchema),
	/** A share is the user view, which counts no owed visual, and no master posts from it. */
	visualsOwed: z.null().default(null),
	card: z.null().default(null),
	/** A share counts its internal changes and never lists them; one frozen before they were counted reads none. */
	internal: z
		.strictObject({ count: z.number().int().min(0), changes: z.null() })
		.default({ count: 0, changes: null }),
	withoutNotes: z.array(
		z.strictObject({
			issueKey: z.string().min(1),
			title: z.string(),
			why: z.enum(RELEASE_PAGE_UNNOTED_WHYS),
		}),
	),
	actionRequired: z.array(
		z.strictObject({
			kind: z.enum(RELEASE_ACTION_KINDS),
			sentence: z.string().min(1),
			ref: z.string().min(1).nullable(),
			issues: z.array(z.string().min(1)),
		}),
	),
	/** A share frozen before the range was read says so: it never claims nothing was required. */
	shipped: z
		.discriminatedUnion("state", [
			z.strictObject({
				state: z.literal("read"),
				base: z.string().min(1),
				head: z.string().min(1),
				migrations: z.array(z.string()),
				// a page frozen before ISS-1591 never looked for them
				unrecognisedMigrations: z.array(z.string()).default([]),
				contracts: z.array(z.string()),
				dependencies: z.array(z.string()),
				settings: z.array(
					z.strictObject({ name: z.string(), required: z.boolean() }),
				),
				// a page frozen before ISS-962 checked the gate outside its roster says it was not checked
				unchecked: z
					.array(
						z.strictObject({
							issueKey: z.string().min(1),
							commit: z.string().nullable(),
							why: z.string().min(1),
						}),
					)
					.nullable()
					.default(null),
			}),
			z.strictObject({ state: z.literal("unread"), why: z.string().min(1) }),
		])
		.default({
			state: "unread",
			why: "this page was shared before it read the commit range, so what it requires of an admin is not recorded here",
		}),
	knownIssues: z.array(
		z.strictObject({
			issueKey: z.string().min(1),
			requirementKey: z.string().nullable(),
			bc: z.string().nullable(),
			statement: z.string(),
			standing: z.enum(RELEASE_KNOWN_ISSUE_STANDINGS),
			reason: z.string().nullable(),
			elsewhere: z
				.strictObject({
					verdict: z.enum(CRITERION_STANDINGS),
					commitSha: z.string().nullable(),
				})
				.nullable(),
		}),
	),
	technical: z.null(),
	can: z.strictObject({
		share: z.boolean(),
		export: z.boolean(),
		approve: z.boolean(),
	}),
});
export type ReleasePageSnapshot = z.infer<typeof ReleasePageSnapshotSchema>;

/** A frozen page is a page: what reads one reads the other. */
export function releasePageOfSnapshot(
	snapshot: ReleasePageSnapshot,
): ReleasePage {
	return { ...snapshot, stalls: null };
}

/** Where a reader's client reads one release page. */
export function releasePagePath(
	projectId: string,
	version: string,
	view: ReleasePageViewKind,
): string {
	return `/api/projects/${projectId}/releases/${encodeURIComponent(version)}/page?view=${view}`;
}

/** What a release page exports as (BC-11): the Markdown text, and a message a person sends. */
export const RELEASE_PAGE_EXPORT_FORMATS = ["markdown", "email"] as const;
export type ReleasePageExportFormat =
	(typeof RELEASE_PAGE_EXPORT_FORMATS)[number];

// ---- What's new, once per person per environment (BC-10) ----

/** The release a person last opened What's new on, in the environment it served. */
export const ReleaseSeenSchema = z.strictObject({
	environment: z.string().trim().min(1).max(200),
	version: z.string().trim().min(1).max(100),
	at: z.iso.datetime({ offset: true, error: "at is an ISO 8601 date-time" }),
});
export type ReleaseSeen = z.infer<typeof ReleaseSeenSchema>;

/**
 * Whether What's new opens by itself for a person: once, when the environment serves a release newer
 * than the one they last saw there. A rollback to an older version opens nothing; another environment
 * is its own count.
 */
export function whatsNewReleaseOwed(
	seen: ReleaseSeen | null,
	serving: { environment: string; version: string } | null,
): boolean {
	if (serving === null) return false;
	if (seen === null || seen.environment !== serving.environment) return true;
	return (
		serving.version.localeCompare(seen.version, "en", { numeric: true }) > 0
	);
}

// ---- refusals ----

export const RELEASE_PAGE_REFUSAL_CODES = [
	"RELEASE_PAGE_NOT_FOUND",
	"RELEASE_PAGE_VIEW_UNKNOWN",
	"RELEASE_PAGE_EXPORT_FORMAT_UNKNOWN",
	/** A drafted answer that is not the highlights' JSON shape, or a highlight its schema refuses. */
	"RELEASE_HIGHLIGHT_SHAPE",
	"RELEASE_HIGHLIGHT_COUNT",
	"RELEASE_HIGHLIGHT_REQUIREMENT_FOREIGN",
	"RELEASE_HIGHLIGHT_REPEATED",
	"RELEASE_HIGHLIGHT_UNCLAIMED",
	"RELEASE_HIGHLIGHT_FIGURE_UNBACKED",
	"RELEASE_HIGHLIGHT_MEDIA_FOREIGN",
	/** A highlight of claims QA kept no clip or picture of on the build (REQ-70 BC-2). */
	"RELEASE_HIGHLIGHT_MEDIA_MISSING",
	/** No criterion the release proves has a clip or picture from QA, so no highlight is drafted until the QA agent records one. */
	"RELEASE_HIGHLIGHTS_NO_MEDIA",
	/** No gateway model is configured, so no highlight can be drafted; never a direct provider key. */
	"RELEASE_HIGHLIGHTS_MODEL_UNCONFIGURED",
	/** The project's data policy keeps its requirements from a model, so nothing was drafted. */
	"RELEASE_HIGHLIGHTS_WITHHELD",
	/** The gateway call failed; the next refresh drafts again. */
	"RELEASE_HIGHLIGHTS_MODEL_FAILED",
	/** A seen mark for a version the environment does not serve. */
	"RELEASE_SEEN_NOT_SERVING",
	/** The running instance declares no environment name to count a seen mark against. */
	"RELEASE_SEEN_ENVIRONMENT_UNKNOWN",
	/** The release carries nothing a summary could say: no change, no requirement (`release-digest.ts`). */
	"RELEASE_SUMMARY_UNDERIVABLE",
] as const;
export type ReleasePageRefusalCode =
	(typeof RELEASE_PAGE_REFUSAL_CODES)[number];
export const RELEASE_PAGE_REFUSAL_STATUSES = {
	RELEASE_PAGE_NOT_FOUND: 404,
	RELEASE_PAGE_VIEW_UNKNOWN: 400,
	RELEASE_PAGE_EXPORT_FORMAT_UNKNOWN: 400,
	RELEASE_HIGHLIGHTS_MODEL_UNCONFIGURED: 503,
	RELEASE_SEEN_NOT_SERVING: 409,
	RELEASE_SEEN_ENVIRONMENT_UNKNOWN: 503,
} as const satisfies RefusalStatuses<ReleasePageRefusalCode>;
