// The needs-me read (REQ-41 BC-1, BC-2, BC-13): the rows of
// the one Needs you read (`./needs-you.ts`) that are a decision only a person can make, grouped by
// the act they ask for, each with its question, a recommended answer and the buttons that answer
// it. The assistant answers "what waits on me" from this read and the project home draws it, so
// the two cannot disagree. A button is the act the record's own page performs, through the same
// route and under the same permission, run as the person who presses it (BC-9).

import { z } from "zod";
import {
	MOCKUP_ACCEPT_CONSEQUENCES,
	MOCKUP_KINDS,
	MOCKUP_LIMITS,
} from "./mockups.js";
import {
	NEEDS_YOU_AREA_SPACE,
	NEEDS_YOU_AREAS,
	NEEDS_YOU_ENTITIES,
	type NeedsYouAreaKey,
	type NeedsYouEntity,
	type NeedsYouSpace,
} from "./needs-you.js";
import {
	decisionProposalSchema,
	NEEDS_YOU_TOPICS,
	type NeedsYouTopic,
} from "./needs-you-proposal.js";
import { PLAIN_DECISION_MAX } from "./plain-decision.js";
import { questionSubjectSchema } from "./questions.js";
import { CHANGE_REQUEST_STATES, RELEASE_ROSTER_LIMIT } from "./releases.js";
import { ACTS_ON_ANOTHER_RECORD } from "./standing.js";

/** What a decision asks for, in the order the home and the chat list them. */
export const NEEDS_YOU_DECISION_GROUPS = [
	"answer",
	"approve",
	"accept",
	"verify",
] as const;
export type NeedsYouDecisionGroup = (typeof NEEDS_YOU_DECISION_GROUPS)[number];

export const NEEDS_YOU_DECISION_GROUP_LABELS: Record<
	NeedsYouDecisionGroup,
	string
> = {
	answer: "Answer a question",
	approve: "Approve or return",
	accept: "Accept what was delivered",
	verify: "Say whether it is fixed",
};

/**
 * Why a row the Needs you read lists for the viewer is not one of their decisions, so the reply says
 * what it left out and why. `own_work`: their own draft or revision to finish. `work`: a task to carry
 * out, not a choice. `unreadable`: a record waiting on them that no decision could be made of, opened on
 * its own page (the log says what broke). `agent_takes`: one the project's agent may take itself (REQ-68
 * BC-3). `triage`: a feedback item theirs to triage on its page (ISS-924). `overtaken`: a case wait on
 * them its master recorded overtaken, waiting on nobody until taken up on the case's page (ISS-2395).
 */
export const NEEDS_YOU_NOT_DECISION_REASONS = [
	"own_work",
	"triage",
	"work",
	"unreadable",
	"agent_takes",
	"overtaken",
] as const;
export type NeedsYouNotDecisionReason =
	(typeof NEEDS_YOU_NOT_DECISION_REASONS)[number];

/**
 * The acts a decision's buttons perform, each the route the record's own page calls. `:projectId`,
 * `:key` (the record's key or id, as the route takes it) and the act's own ids are filled by core
 * when it builds the decision; the browser posts `body` to the filled path as the signed-in person.
 * `reason` acts take the reason the person types before the post is sent.
 */
export const DECISION_ACTS = {
	"question.answer": {
		path: "/api/questions/:questionId/answer",
		reason: false,
	},
	// the owner's say in a case that waits on him (ISS-1536): the case's own door, its body names the
	// option chosen, and the case goes on from his word
	"case.answer": {
		path: "/api/cases/:caseId/messages",
		reason: false,
	},
	"revision.accept": {
		path: "/api/projects/:projectId/requirements/:key/revisions/:n/accept",
		// every sign-off records who signed and why (REQ-4 BC-16, ADR 0007)
		reason: true,
	},
	"revision.return": {
		path: "/api/projects/:projectId/requirements/:key/revisions/:n/return",
		reason: true,
	},
	"requirement.agree": {
		path: "/api/projects/:projectId/requirements/:key/agree",
		// a sign-off that writes a baseline records why (REQ-4 BC-4, ADR 0007)
		reason: true,
	},
	"requirement.accept": {
		path: "/api/projects/:projectId/requirements/:key/accept",
		reason: false,
	},
	"requirement.drop": {
		path: "/api/projects/:projectId/requirements/:key/drop",
		reason: true,
	},
	"requirement.repin": {
		path: "/api/projects/:projectId/requirements/:key/repin",
		// a sign-off that writes a baseline records why (REQ-4 BC-4, ADR 0007)
		reason: true,
	},
	"requirement.defer": {
		path: "/api/projects/:projectId/requirements/:key/defer",
		reason: true,
	},
	"suggestion.accept": {
		path: "/api/projects/:projectId/suggestions/:suggestionId/accept",
		reason: false,
	},
	"suggestion.reject": {
		path: "/api/projects/:projectId/suggestions/:suggestionId/reject",
		reason: true,
	},
	"feedback.verify": {
		path: "/api/projects/:projectId/feedback/:key/verify",
		reason: false,
	},
	"feedback.reopen": {
		path: "/api/projects/:projectId/feedback/:key/reopen",
		reason: true,
	},
	"release.cut": {
		path: "/api/projects/:projectId/release-batches",
		reason: false,
	},
	"release.decide": {
		path: "/api/projects/:projectId/release-batches/:runId/approvals/:approvalId/decision",
		reason: false,
	},
	// a drafted release's approve or return, on a project declaring no production that requires the
	// approval before its landing is recorded (ISS-1075); a return asks its reason on its answer
	"release.decideDraft": {
		path: "/api/projects/:projectId/releases/:version/approval",
		reason: false,
	},
	// a release run's production deploy parked for a person's press (ISS-1096): the binding's own door
	"release.confirmDeploy": {
		path: "/api/projects/:projectId/integrations/:bindingId/confirm-prod-deploy",
		reason: false,
	},
	"preview.approve": {
		path: "/api/previews/:previewId/approve",
		reason: false,
	},
	"design.decide": {
		path: "/api/projects/:projectId/workflows/:workflowId/design/decision",
		reason: false,
	},
	"mockup.accept": {
		path: "/api/projects/:projectId/mockups/:mockupKey/accept",
		reason: false,
	},
	"mockup.return": {
		path: "/api/projects/:projectId/mockups/:mockupKey/return",
		reason: true,
	},
	"design.repin": {
		path: "/api/projects/:projectId/workflows/:workflowId/design/repins",
		reason: false,
	},
	// a proposed contract version's approve or return (ISS-1055); a return asks its reason on its answer
	"contract.decide": {
		path: "/api/projects/:projectId/contracts/:contract/versions/:version/decision",
		reason: false,
	},
} as const;
export type DecisionAct = keyof typeof DECISION_ACTS;
export const DECISION_ACT_NAMES = Object.keys(DECISION_ACTS) as [
	DecisionAct,
	...DecisionAct[],
];

const PATH_PARAM = /:([A-Za-z]+)/g;

/** The names an act's path needs filled, in order. */
export const decisionActParams = (act: DecisionAct): string[] =>
	[...DECISION_ACTS[act].path.matchAll(PATH_PARAM)].map((m) => m[1] as string);

/**
 * An act's path with its params filled, or the names it is missing. A value is URL-encoded, and one
 * that is empty is missing: a button never posts to a path with a hole in it.
 */
export function decisionPath(
	act: DecisionAct,
	params: Readonly<Record<string, string | number | undefined>>,
): { ok: true; path: string } | { ok: false; missing: string[] } {
	const missing = decisionActParams(act).filter(
		(p) => params[p] === undefined || String(params[p]) === "",
	);
	if (missing.length) return { ok: false, missing };
	return {
		ok: true,
		path: DECISION_ACTS[act].path.replace(PATH_PARAM, (_, p: string) =>
			encodeURIComponent(String(params[p])),
		),
	};
}

const LIMITS = {
	question: 2000,
	label: 120,
	why: 600,
	effect: 300,
	decisions: 200,
} as const;

/** One button: what it says, what pressing it changes, and the post it sends. */
export const decisionAnswerSchema = z.strictObject({
	/** Stable within the decision: an option id, or the act's own name. */
	id: z.string().min(1).max(100),
	label: z.string().min(1).max(LIMITS.label),
	act: z.enum(DECISION_ACT_NAMES),
	/** The filled route; never one with a `:param` left in it. */
	path: z
		.string()
		.startsWith("/api/")
		.refine((p) => !p.includes("/:"), {
			message: "a decision's path has every param filled",
		}),
	body: z.record(z.string(), z.unknown()).nullable(),
	/** The person types a reason before it is sent (a return, a drop, a reopen). */
	needsReason: z.boolean(),
	/**
	 * It says no to what is asked: a return, a reject, a drop, a defer, a reopen. A page's Decline
	 * presses this answer and no other; a decision none of whose acts says no has none (ISS-539).
	 */
	declines: z.boolean(),
	/** What pressing it changes, read before pressing (`WaitingOn.effect`'s rule). */
	effect: z.string().max(LIMITS.effect).nullable(),
	recommended: z.boolean(),
});
export type DecisionAnswer = z.infer<typeof decisionAnswerSchema>;

/** The recommended answer and where the recommendation came from. */
export const decisionRecommendationSchema = z.strictObject({
	/** The `id` of the answer it recommends. */
	answerId: z.string().min(1).max(100),
	why: z.string().min(1).max(LIMITS.why),
	/** Who recommended it: the question's asker, the assistant's proposal, Forge's own rule, the steward (REQ-48 BC-11). */
	by: z.enum(["asker", "assistant", "rule", "steward"]),
});

/**
 * The record a decision or a left-out row opens, as `ui.open` takes it: a product item, never an
 * issue, which the agents work (REQ-68 BC-6).
 */
export const decisionOpensSchema = z.strictObject({
	kind: z.enum(["requirement", "feedback", "workflow", "release", "contract"]),
	key: z.string().min(1).max(200),
});
export type DecisionOpens = z.infer<typeof decisionOpensSchema>;

/** The issue an owed row opens: the answered hold waiting on the orchestrator is the issue itself (ISS-1778). */
export const issueOpensSchema = z.strictObject({
	kind: z.literal("issue"),
	key: z.string().min(1).max(200),
});

export const caseOpensSchema = z.strictObject({
	kind: z.literal("case"),
	key: z.uuid(),
});

const BC_CODE = /^BC-\d+$/;

/**
 * What a decision about an issue or a requirement rests on (REQ-48 r3 BC-15), read by core from the
 * records themselves, never from the asker's words: the requirement and the revision the issue was
 * planned against, whether the issue holds a plan, and how many live criteria it has with the BC codes
 * they trace. Each opens its own page; a requirement's decision has no plan of its own (`plan: null`)
 * and counts the requirement's own criteria.
 */
export const decisionEvidenceSchema = z.strictObject({
	requirement: z
		.strictObject({
			key: z.string().regex(/^REQ-\d+$/),
			title: z.string().max(500),
			/** The revision the issue was planned against, else the requirement's current one. */
			revision: z.int().min(1).nullable(),
		})
		.nullable(),
	criteria: z.strictObject({
		count: z.int().min(0),
		/** The BC codes the live criteria trace, each once, in code order. */
		codes: z.array(z.string().regex(BC_CODE)).max(40),
	}),
});
export type DecisionEvidence = z.infer<typeof decisionEvidenceSchema>;

/** The id of a question's decision: the question's own, so a link to the question opens it (REQ-68 BC-9). */
export const questionDecisionId = (questionId: string): string =>
	`question:${questionId}`;

/** A sentence as two of a decision's fields would read alike: its words, case and end stop aside. */
export const sameSentence = (text: string): string =>
	text
		.trim()
		.toLowerCase()
		.replace(/\s+/g, " ")
		.replace(/[.!?…]+$/, "");

/** One decision only a person can make (BC-1), with what BC-2 asks of it. */
export const needsYouDecisionSchema = z
	.strictObject({
		/** Unique within the read: what a page's peek and selection name it by. */
		id: z.string().min(1).max(300),
		group: z.enum(NEEDS_YOU_DECISION_GROUPS),
		area: z.enum(NEEDS_YOU_AREAS),
		entity: z.enum(NEEDS_YOU_ENTITIES),
		/** The row's key, as the Needs you read lists it. */
		key: z.string().min(1).max(200),
		title: z.string().max(500),
		/**
		 * The record that opens to decide it, as `ui.open` takes it (it may be the row's own key, or the
		 * issue a requirement waits on); null where no record holds it, a question a run asked on nothing.
		 */
		opens: decisionOpensSchema.nullable(),
		/** What is asked, in the asker's words, or Forge's for an approval. */
		question: z.string().min(1).max(LIMITS.question),
		/** What deciding it changes: the record and the move at stake, in one line (REQ-68 BC-1). */
		changes: z.string().trim().min(1).max(LIMITS.effect),
		/** Its impact: what waits on it, and what follows once it is decided, in one line (REQ-68 BC-1). */
		impact: z.string().trim().min(1).max(LIMITS.effect),
		recommended: decisionRecommendationSchema.nullable(),
		/** Set exactly when `recommended` is null: why none is offered (the asker gave none). */
		noRecommendation: z.string().min(1).max(LIMITS.why).nullable(),
		answers: z.array(decisionAnswerSchema).min(1).max(8),
		touchedAt: z.iso.datetime().nullable(),
		/** The item it decides reads stuck (`steward.ts:StuckReading`): it leads the list. */
		stuck: z.boolean(),
		/** When the act falls due (`StandingTimes.dueAt`), null where it never does. */
		dueAt: z.iso.datetime().nullable(),
		/** The page group it is read under (`needs-you-proposal.ts`). */
		topic: z.enum(NEEDS_YOU_TOPICS),
		/** What the agent proposes, where an agent proposed it; null on a person's question or sign-off. */
		proposal: decisionProposalSchema.nullable(),
		/**
		 * A mockup decision's preview and standing (REQ-49 BC-7): its key, the route serving its bytes, which
		 * `features/mockups` `MockupPreview` draws in the row and the peek, its kind and name, its round
		 * and the mockup it revises, the comments still open on it, and what accepting it does. Absent on
		 * every other decision.
		 */
		mockup: z
			.strictObject({
				/** Its MK-n, which its item's page opens full screen (`?mockup=MK-n&full=1`). */
				key: z.string().regex(/^MK-\d{1,9}$/),
				url: z.string().startsWith("/api/"),
				kind: z.enum(MOCKUP_KINDS),
				name: z.string().min(1).max(MOCKUP_LIMITS.nameChars),
				round: z.int().min(1),
				revises: z.string().max(200).nullable(),
				openComments: z.int().min(0),
				consequence: z.enum(MOCKUP_ACCEPT_CONSEQUENCES),
			})
			.optional(),
		/**
		 * The plain text the person decides from, written by the agent that asked (ISS-1006,
		 * `plain-decision.ts`): on a decision a question asks, null where its asker wrote none, which the
		 * screens show as such; absent on a decision no agent writes.
		 */
		plain: z.string().max(PLAIN_DECISION_MAX).nullable().optional(),
		/** What the question it answers is about (`questionSubjectSchema`); absent where it names nothing. */
		subject: questionSubjectSchema.optional(),
		/** What it rests on (`decisionEvidenceSchema`); absent on a decision about no issue or requirement. */
		evidence: decisionEvidenceSchema.optional(),
		/**
		 * The change requests a release decision covers, in the order the release merges them (REQ-63
		 * BC-5): each one's label, link and state, and the issues it delivers. Absent on every other decision.
		 */
		changeRequests: z
			.array(
				z.strictObject({
					label: z.string().regex(/^[!#]\d{1,9}$/),
					url: z.string().max(2000).nullable(),
					state: z.enum(CHANGE_REQUEST_STATES),
					order: z.int().min(1).nullable(),
					issues: z.array(z.string().min(1).max(40)).max(RELEASE_ROSTER_LIMIT),
				}),
			)
			.max(RELEASE_ROSTER_LIMIT)
			.optional(),
	})
	.superRefine((d, ctx) => {
		if ((d.recommended === null) === (d.noRecommendation === null)) {
			ctx.addIssue({
				code: "custom",
				path: ["noRecommendation"],
				message:
					"a decision either recommends an answer or says why it cannot, never both or neither",
			});
		}
		// each said once (REQ-68 BC-1): what changes, its impact, the question, why the answer is
		// recommended and what each answer does are never one sentence said twice
		const said = [
			["question", d.question],
			["changes", d.changes],
			["impact", d.impact],
			["recommended", d.recommended?.why ?? null],
			...d.answers.map((a, i) => [`answers.${i}.effect`, a.effect] as const),
		] as const;
		const seen = new Map<string, string>();
		for (const [where, text] of said) {
			if (text === null) continue;
			const key = sameSentence(text);
			const first = seen.get(key);
			if (first) {
				ctx.addIssue({
					code: "custom",
					path: where.split(".").map((p) => (/^\d+$/.test(p) ? Number(p) : p)),
					message: `a decision says each thing once: ${where} repeats ${first}`,
				});
			} else seen.set(key, where);
		}
		const ids = d.answers.map((a) => a.id);
		if (new Set(ids).size !== ids.length) {
			ctx.addIssue({
				code: "custom",
				path: ["answers"],
				message: "answer ids are unique within a decision",
			});
		}
		const declining = d.answers.filter((a) => a.declines);
		if (declining.length > 1) {
			ctx.addIssue({
				code: "custom",
				path: ["answers"],
				message: "at most one answer declines a decision",
			});
		}
		// the button declares what its route needs: an act whose route refuses a press with no reason
		// asks for one, or a one-click press could never succeed (REQ-41 BC-2, dev.281 re-pin)
		d.answers.forEach((a, i) => {
			const given =
				typeof a.body?.reason === "string" && a.body.reason.trim() !== "";
			if (DECISION_ACTS[a.act].reason && !a.needsReason && !given) {
				ctx.addIssue({
					code: "custom",
					path: ["answers", i, "needsReason"],
					message: `a ${a.act} answer takes a reason: its route refuses a press without one, so it asks for one or carries it in its body`,
				});
			}
		});
		// a declining answer asks why, or carries the why it was recommended for (REQ-68 BC-2)
		const carriesWhy = (a: DecisionAnswer) =>
			[a.body?.reason, a.body?.note].some(
				(w) => typeof w === "string" && w.trim() !== "",
			);
		for (const a of declining.filter((x) => !x.needsReason && !carriesWhy(x))) {
			ctx.addIssue({
				code: "custom",
				path: ["answers", d.answers.indexOf(a), "needsReason"],
				message:
					"a declining answer asks why: it takes a reason, or carries one",
			});
		}
		const marked = d.answers.filter((a) => a.recommended).map((a) => a.id);
		const want = d.recommended ? [d.recommended.answerId] : [];
		if (marked.length !== want.length || marked[0] !== want[0]) {
			ctx.addIssue({
				code: "custom",
				path: ["answers"],
				message:
					"exactly the recommended answer is marked recommended, and it is one of the answers",
			});
		}
	});
export type NeedsYouDecision = z.infer<typeof needsYouDecisionSchema>;

/** One row Needs you lists that is not a decision, named in plain words with its next step. */
export const notDecisionItemSchema = z.strictObject({
	key: z.string().min(1).max(200),
	/** Its title, or its key where it has none. */
	title: z.string().min(1).max(500),
	/** The step it waits on, as its standing says it ("check its criteria"); null where none is said. */
	next: z.string().min(1).max(300).nullable(),
	/** A row owed beside the decisions may open its issue, which no decision does (ISS-1778). */
	opens: z
		.union([decisionOpensSchema, issueOpensSchema, caseOpensSchema])
		.nullable(),
	/** What the row needs and who supplies it, where `next` alone does not say (ISS-1778); absent otherwise. */
	need: z.string().min(1).max(500).nullable().optional(),
});
export type NotDecisionItem = z.infer<typeof notDecisionItemSchema>;

/** `GET /api/projects/:id/needs-you/decisions` and the assistant's needs-me tool: one read, two doors. */
export const needsYouDecisionsSchema = z.strictObject({
	generatedAt: z.iso.datetime(),
	/** Group by group in `NEEDS_YOU_DECISION_GROUPS` order, oldest first inside a group. */
	decisions: z.array(needsYouDecisionSchema).max(LIMITS.decisions),
	/** How many decisions there are in all; `decisions` holds the first `LIMITS.decisions`. */
	total: z.int().min(0),
	/** The viewer's Needs you rows that are not decisions, by why, so a reply names what it left out. */
	notDecisions: z.array(
		z.strictObject({
			reason: z.enum(NEEDS_YOU_NOT_DECISION_REASONS),
			count: z.int().min(1),
			/** The first rows of it by name (REQ-48 r3 BC-17): what it is, the step it waits on, the page it opens. */
			items: z.array(notDecisionItemSchema).max(20),
		}),
	),
	/**
	 * In a chat only: the decisions left out because their act was refused twice in this conversation
	 * (REQ-41 BC-28, ISS-624), each with both refusals and the Forge feedback item that records them.
	 * No card is drawn for one, so it is not offered a third time.
	 */
	withheld: z
		.array(
			z.strictObject({
				decision: z.string(),
				key: z.string(),
				why: z.string(),
			}),
		)
		.optional(),
});
export type NeedsYouDecisions = z.infer<typeof needsYouDecisionsSchema>;

/**
 * One project's part of /attention: its Needs you `total` and the first `NEEDS_YOU_PERSON_CAP`
 * decisions, and every other row its Needs you lists as the viewer's (ISS-924): what the person's
 * home draws under Waiting on you beside the decisions, and nothing else.
 */
export interface NeedsYouProjectDecisions {
	projectSlug: string;
	projectName: string;
	total: number;
	/**
	 * Every row this project's Needs you lists as the viewer's: its decisions (`total`) and the rows owed
	 * beside them (`owed`), counted by core so no screen sums them (ISS-1198 c3). What an overview reads
	 * as waiting on the person.
	 */
	waiting: number;
	decisions: NeedsYouDecision[];
	/**
	 * The project's `notDecisions` but what the agent takes (`agent_takes` is the master's, REQ-68
	 * BC-3) and a case wait recorded overtaken (`overtaken`, waiting on nobody until taken up): each
	 * reason's `count` is all of them, its `items` the first of them by name.
	 */
	owed: NeedsYouDecisions["notDecisions"];
}

/**
 * The order decisions are listed in (REQ-48 BC-11): one carrying a stuck item first, then the
 * soonest due, then group, then oldest first, so what holds work up leads.
 */
export function byDecisionOrder(
	a: NeedsYouDecision,
	b: NeedsYouDecision,
): number {
	if (a.stuck !== b.stuck) return a.stuck ? -1 : 1;
	if (a.dueAt !== b.dueAt) {
		if (a.dueAt === null) return 1;
		if (b.dueAt === null) return -1;
		return a.dueAt.localeCompare(b.dueAt);
	}
	const g =
		NEEDS_YOU_DECISION_GROUPS.indexOf(a.group) -
		NEEDS_YOU_DECISION_GROUPS.indexOf(b.group);
	if (g !== 0) return g;
	return (a.touchedAt ?? "").localeCompare(b.touchedAt ?? "");
}

/** The decision act a said act key is taken by, and the page group where its act reads it differently. */
export interface DecisionActOfSaid {
	act: DecisionAct;
	/** `breakdown`: a suggestion accepted as a requirement's breakdown follows the breakdown gate. */
	topic?: Extract<NeedsYouTopic, "breakdown">;
}

/**
 * The said act keys a person decides, each one naming the decision act that takes it (ISS-758): an
 * answer to a question, an approval, an acceptance, a verify. Needs you builds a decision for each
 * and the steward reads the same table to know who owes the act a wait names, so the two cannot
 * disagree. A row whose act is none of these is work an agent takes, never Needs you, so every list
 * and the needs-me read hold the same rows.
 */
export const DECISION_ACT_OF_SAID: Readonly<Record<string, DecisionActOfSaid>> =
	{
		"issues.standing.act.answer": { act: "question.answer" },
		"issues.standing.act.answerOther": { act: "question.answer" },
		"issues.standing.act.decide": { act: "question.answer" },
		"issues.standing.act.supply": { act: "question.answer" },
		"standing.act.answerSteward": { act: "question.answer" },
		"standing.act.answerQuestion": { act: "question.answer" },
		"standing.act.acceptR": { act: "revision.accept" },
		"standing.act.agreeR": { act: "requirement.agree" },
		"standing.act.check": { act: "requirement.accept" },
		"standing.act.approveOrReturn": { act: "release.decide" },
		"standing.act.approveDraftOrReturn": { act: "release.decideDraft" },
		"standing.act.confirmProdDeploy": { act: "release.confirmDeploy" },
		"designs.act.approveOrReturn": { act: "design.decide" },
		"contracts.act.approveOrReturn": { act: "contract.decide" },
		"standing.act.confirmAnswer": { act: "feedback.verify" },
		"standing.act.verifyFix": { act: "feedback.verify" },
		"standing.act.verifyFixIn": { act: "feedback.verify" },
		"standing.act.updateToDesign": { act: "requirement.repin" },
		"standing.act.updateToContract": { act: "requirement.repin" },
		"standing.act.reviewBreakdown": {
			act: "suggestion.accept",
			topic: "breakdown",
		},
		"standing.act.reviewSuggestedRevision": { act: "suggestion.accept" },
		"designs.act.repinBatch": { act: "design.repin" },
	};

export const DECISION_ACT_KEYS: ReadonlySet<string> = new Set(
	Object.keys(DECISION_ACT_OF_SAID),
);

type SaidAct = {
	key: string;
	vars?: Readonly<Record<string, unknown>> | undefined;
};

const isSaidAct = (v: unknown): v is SaidAct =>
	typeof v === "object" && v !== null && "key" in v;

/**
 * The decision acts a wait's act is taken by: a wait on another record's act (`ACTS_ON_ANOTHER_RECORD`)
 * reads that act, and several acts said as one (`standing.acts`) are taken by each of theirs. Null
 * where any of them is no person's decision.
 */
export function decisionActsOf(act: SaidAct): DecisionActOfSaid[] | null {
	const inner = ACTS_ON_ANOTHER_RECORD.has(act.key) ? act.vars?.act : undefined;
	if (isSaidAct(inner)) return decisionActsOf(inner);
	const many = act.key === "standing.acts" ? act.vars?.acts : undefined;
	if (Array.isArray(many)) {
		const acts: DecisionActOfSaid[] = [];
		for (const a of many) {
			const one = isSaidAct(a) ? decisionActsOf(a) : null;
			if (one === null) return null;
			acts.push(...one);
		}
		return acts.length > 0 ? acts : null;
	}
	const hit = DECISION_ACT_OF_SAID[act.key];
	return hit ? [hit] : null;
}

/** Whether a wait's act is a person's decision (`decisionActsOf` reads one). */
export const isDecisionAct = (act: SaidAct): boolean =>
	decisionActsOf(act) !== null;

/**
 * The said act keys a person decides only on the record that owes them: a release's cut is the
 * admin's decision on the release itself (`release.cut`), so the requirement or feedback item that
 * waits on that cut reads it as waiting, and the one decision stays the release's (REQ-48 BC-11).
 */
const DECISION_ACT_KEYS_ON: Partial<
	Record<NeedsYouEntity, ReadonlySet<string>>
> = {
	release: new Set(["standing.act.cut"]),
};

/** Whether a wait's act is a person's decision on a row of `entity` (`isDecisionAct`, and its own acts). */
export function isDecisionActOn(entity: NeedsYouEntity, act: SaidAct): boolean {
	return (
		isDecisionAct(act) || (DECISION_ACT_KEYS_ON[entity]?.has(act.key) ?? false)
	);
}

/**
 * Whose list one row belongs on: its area's space (`NEEDS_YOU_AREA_SPACE`), except that a person's
 * decision is a member's ask whatever area lists it (ISS-1055): a proposed contract version waits on
 * its approver like a design revision does, while the rest of the contracts area (a consumer's
 * adaptation) stays Forge's upkeep. Needs you, the decisions read and the status report read this one
 * rule, so they count one set.
 */
export function rowSpaceOf(
	area: NeedsYouAreaKey,
	entity: NeedsYouEntity,
	act: SaidAct,
): NeedsYouSpace {
	return NEEDS_YOU_AREA_SPACE[area] === "asks" || isDecisionActOn(entity, act)
		? "asks"
		: "ops";
}

/**
 * Whether a wait's act is taken on another record than the one that names it: an issue's or a
 * release's act a requirement or feedback item waits on (`ACTS_ON_ANOTHER_RECORD`), or an act only
 * another record decides (a release's cut, `DECISION_ACT_KEYS_ON`). That record lists it for the viewer, so the one naming it is no
 * second Needs you row (REQ-48 BC-11, ISS-924).
 */
export function actTakenElsewhere(act: SaidAct): boolean {
	if (ACTS_ON_ANOTHER_RECORD.has(act.key)) return true;
	return Object.values(DECISION_ACT_KEYS_ON).some((keys) => keys?.has(act.key));
}

/** The first `cap` decisions a person is shown and how many more wait behind them, never dropped (BC-11). */
export function capDecisions<T>(
	decisions: readonly T[],
	cap: number,
): { shown: T[]; more: number } {
	return {
		shown: decisions.slice(0, cap),
		more: Math.max(0, decisions.length - cap),
	};
}
