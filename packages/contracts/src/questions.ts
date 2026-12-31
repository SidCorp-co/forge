// One declaration of the codes a question write is refused with; core throws them and both doors
// answer them in the refusal envelope.
import { z } from "zod";
import type { RefusalStatuses } from "./refusal.js";

export const QUESTION_REFUSAL_CODES = [
	"QUESTION_REFUSED",
	"QUESTION_NOT_OPEN",
	/** The question is its issue's park: it ends when the issue leaves the park, never by a void of its own. */
	"QUESTION_IS_PARK",
	"QUESTION_EXPIRED",
	"QUESTION_ROUND_STALE",
	"QUESTION_OPTION_UNKNOWN",
	"QUESTION_ISSUE_ELSEWHERE",
	"QUESTION_ISSUE_TERMINAL",
	"QUESTION_OPTIONS_REQUIRED",
	"QUESTION_RECOMMENDED_UNKNOWN",
	"QUESTION_OPTION_IDS_DUPLICATE",
	/** The same question, word for word, is still open on the same subject; the refusal names it (ISS-918). */
	"QUESTION_ALREADY_OPEN",
	"QUESTION_ALREADY_ANSWERED",
	"QUESTION_SHAPE_INVALID",
	"QUESTION_ANSWER_WRONG_SHAPE",
	"QUESTION_MESSAGE_REFUSED",
	"QUESTION_CURSOR_INVALID",
	"QUESTION_NOTE_NOT_TAKEN",
	"QUESTION_IN_QUESTIONNAIRE",
	"QUESTION_DESIGN_UNKNOWN",
	"QUESTION_DESIGN_NOT_AWAITING",
	"QUESTION_DESIGN_AMBIGUOUS",
	/** `askedOf` on a park names an account that is no member of the project: nobody there could answer it (ISS-1863). */
	"QUESTION_ASKED_OF_NOT_MEMBER",
	/** A park naming another issue's mark: ordering between issues is a `blocks` edge, never a park (ISS-738). */
	"QUESTION_MERGE_IS_ORDERING",
	"QUESTION_MERGE_ALREADY_MARKED",
	"QUESTION_HOLD_NO_ISSUE",
	"QUESTION_HOLD_REASON_REQUIRED",
	"QUESTION_HOLD_BLOCKER_UNKNOWN",
	/** `stillWaits` on an answer to a question whose issue is not parked at `needs_info`: there is no park to keep (ISS-1862). */
	"QUESTION_HOLD_NOT_PARKED",
	"QUESTION_KEEP_TAKES_REASON_ONLY",
	/** `stillWaits.blockedBy` names an issue already closed or dropped: it holds nothing (ISS-1862). */
	"QUESTION_HOLD_BLOCKER_DONE",
	"QUESTION_ABOUT_UNKNOWN",
	"QUESTION_ABOUT_NO_REQUIREMENT",
	/** `{feedback: null}` on an issue that carries no feedback item, or several (name it by key). */
	"QUESTION_ABOUT_NO_FEEDBACK",
	/** A question a delivery run asks on an issue that delivers a requirement or carries feedback names it in `about` (REQ-67 BC-5). */
	"QUESTION_ABOUT_REQUIRED",
	"QUESTION_ABOUT_ON_MERGE_WAIT",
	/** A park waiting on a design revision's decision: the approver's decision answers it, never a business answer. */
	"QUESTION_ABOUT_ON_DESIGN_WAIT",
	"QUESTION_ABOUT_SHAPE",
	"QUESTION_PROJECT_ID_SHAPE",
	/** An ask on no issue names what it is about: with neither, it would stand on nothing a person reads it from. */
	"QUESTION_SUBJECT_REQUIRED",
	/** An ask on no issue names the project it is asked in: `about` resolves a REQ-n key only there. */
	"QUESTION_PROJECT_REQUIRED",
	"QUESTION_RECOMMENDATION_REQUIRED",
	"QUESTION_TOKEN_NOT_OWN",
	"QUESTION_OWED_BY_PERSON",
	"QUESTION_BLOCKED_ON_AGENT",
	/** An agent asking a person what it may decide itself (REQ-79 BC-14): outside strict, or not serious. */
	"QUESTION_AGENT_DECIDES",
	/** An agent answering a question a person was asked records why (REQ-79 BC-11, BC-14). */
	"QUESTION_AGENT_REASON_REQUIRED",
	/** A question naming a `rule` that is no live rule of its project's knowledge (ISS-869). */
	"QUESTION_RULE_UNKNOWN",
	/** An answer's `source` naming no decision of the project (ISS-1985). */
	"QUESTION_SOURCE_UNKNOWN",
	/** An answer's `source` recorded on an item the question does not stand on (ISS-1985). */
	"QUESTION_SOURCE_ELSEWHERE",
	/** An answer's `source` that a later decision replaced (ISS-1985). */
	"QUESTION_SOURCE_SUPERSEDED",
	/** An answer's `source` decided by no person who owns the question (ISS-1985). */
	"QUESTION_SOURCE_NOT_PERSON",
	/** An answer's `source` recorded for another question than this one (ISS-1985). */
	"QUESTION_SOURCE_NOT_ABOUT",
	/** An answer's `source` sent by one answering in their own words, a person (ISS-1985). */
	"QUESTION_SOURCE_NOT_TAKEN",
	"QUESTION_OPTIONS_STEWARDS",
	/** A product question asked where the project names no product decider (`productDecider` of its document, ISS-1978). */
	"QUESTION_PRODUCT_DECIDER_UNNAMED",
	/** The named product decider holds no `project.write` on the project, so nobody there could be asked (ISS-1978). */
	"QUESTION_PRODUCT_DECIDER_NOT_MEMBER",
	/** An option asked to be answered in words (`takesText`), chosen without its text (ISS-826). */
	"QUESTION_OPTION_TEXT_REQUIRED",
	/** Text sent with an option that takes none; the refusal names the options that do (ISS-826). */
	"QUESTION_OPTION_TAKES_NO_TEXT",
	"QUESTION_PRODUCT_NOT_A_QUESTION",
	"QUESTION_LANGUAGE_NOT_ROOMS",
	// a decline answers none of what a round offers and says why (ISS-2174)
	"QUESTION_DECLINE_NEEDS_REASON",
	"QUESTION_DECLINE_NOT_TAKEN",
] as const;
export type QuestionRefusalCode = (typeof QUESTION_REFUSAL_CODES)[number];

/**
 * What a relayed permission prompt's question ends with when nobody allowed or denied it within the
 * box's bound and the box denied the call itself (ISS-1268 B3): its `ended_reason`, which the
 * project's admins are told.
 */
export const PERMISSION_RELAY_TIMEOUT = "PERMISSION_RELAY_TIMEOUT";
export const QUESTION_REFUSAL_STATUSES = {
	QUESTION_ROUND_STALE: 409,
	QUESTION_ABOUT_SHAPE: 400,
	QUESTION_PROJECT_ID_SHAPE: 400,
	QUESTION_SUBJECT_REQUIRED: 400,
	QUESTION_PROJECT_REQUIRED: 400,
	QUESTION_TOKEN_NOT_OWN: 403,
	QUESTION_OWED_BY_PERSON: 403,
	QUESTION_BLOCKED_ON_AGENT: 403,
} as const satisfies RefusalStatuses<QuestionRefusalCode>;

/**
 * What every question read carries about its open round, whichever rounds it lists beside: the issue and
 * single-question reads list every round as `steps`, the project page only the last as `currentStep`.
 * A reader reaches the open round through these fields, never through one read's own listing (FB-80:
 * the issue composer read `currentStep`, which the issue read never carries, and offered no question).
 */
export interface QuestionRoundFacts {
	answerShape: "choice" | "free_text";
	/** The open round's number, which an answer or a decision settling it names; 0 with no round. */
	round: number;
	prompt: string;
	askedAt: string;
	/** What a free-text round asks for; empty on a choice. */
	needed: string;
	/** The option a choice round recommends; empty on free text. */
	recommendedOptionId: string;
	/** The viewer may not answer this free-text round. */
	locked: boolean;
	/**
	 * The asker's plain text the person decides the open round from (ISS-1006); null where it wrote
	 * none, which `PUT /api/questions/:id/plain` writes onto a question already asked.
	 */
	plain: string | null;
}

/**
 * The account that asked a question through its own door, by name and kind (REQ-48 BC-12): a person,
 * an agent token's account, the Steward. Null on a question the system asked (a sweep, a run's park)
 * and on every question written before migration 0512 recorded its asker.
 */
export interface QuestionAsker {
	id: string;
	name: string;
	kind: "human" | "agent";
}

/**
 * What an answer says the issue still waits on, stored on the round it answers (ISS-257). It keeps
 * the answer from returning the issue to the status its park left; `blockedBy` is the issue whose
 * `blocks` edge the answer wrote onto it.
 */
export interface AnswerHold {
	reason: string;
	blockedBy?: { id: string; key: string };
	/** Whom the answer says the park still waits on, as the answerer stated it (ISS-1739). */
	waitsOn?: WaitsOnParty;
}

export interface KeptOpen {
	reason: string;
	at: string;
	by: string;
}

/**
 * Who a park waits on, stated by the agent that parks or answers it (ISS-1739, ISS-1865): the asked
 * party is never guessed from free text. Only `owner` is asked in the owner's Needs you.
 */
export const WAITS_ON_PARTIES = [
	"owner",
	"ba",
	"master",
	"peer",
	"person",
] as const;
export type WaitsOnParty = (typeof WAITS_ON_PARTIES)[number];

/**
 * The token an answer arrived on, stored on the round it answers (REQ-27 BC-2): who acted is
 * `answeredBy`, and this is the credential they acted through. `client` is the MCP client holding
 * it where it is an OAuth access token, as the client registered itself; null for any other token.
 * A round answered in a session or a room carries none.
 */
export interface AnswerCredential {
	tokenId: string;
	client: { id: string; name: string } | null;
}

/**
 * What an answer did to the issue it stopped (ISS-258): returned it to the status its park left,
 * handed it to the run that asked, left it for a box to read back, found another question open,
 * kept it parked as the answer said, found no status to return to, a staged project where a person
 * moves it, or a resume the issue machine refused.
 */
export type AnswerOutcome =
	| { kind: "resumed"; to: string }
	| { kind: "sent_to_run"; sessionId: string }
	| { kind: "box_reads" }
	| { kind: "other_question"; questionIds: string[] }
	| { kind: "held" }
	| { kind: "no_left_status" }
	| { kind: "staged" }
	| { kind: "refused"; code: string; detail: string };

/** An outcome as the answer resume records it on the answered round, with when. */
export type AnswerResume = AnswerOutcome & { at: string };

/**
 * What a question is about, as its asker named it, stored beside the question (`agent_questions.about`).
 * It is not `requirementId`: that column is the BA clarification link and moves the question to the
 * requirement's operational surface, while `about` keeps the question where it was asked (its issue,
 * or no issue at all) and only lists it on the requirement it names, whose page records its answer
 * as a decision. A contract is `<project>/<contract>`. A feedback item is named by the steward's
 * decision about it (REQ-48 BC-5) and by a delivery run's question about it (REQ-67 BC-5), whose
 * answer is recorded on it as a decision: `feedbackId` is a reporter's clarification, which this is not.
 */
export type QuestionAbout =
	| { kind: "requirement"; requirementId: string }
	| { kind: "contract"; contract: string }
	| { kind: "feedback"; feedbackId: string };

/**
 * `about` on an ask body. `{ requirement }` names a requirement by key (REQ-n) or uuid; on a question
 * asked on an issue it may be left out (`{ requirement: null }`), which names the requirement the
 * issue delivers. `{ feedback }` names a feedback item by key (FB-n) or uuid, or the one the asking
 * issue carries (`{ feedback: null }`), REQ-67 BC-5. `{ contract }` names `<project>/<contract>`, a
 * contract this project publishes or consumes. Core never reads it from the prompt's prose.
 */
export const questionAboutRequestSchema = z.union([
	z.strictObject({ requirement: z.string().trim().min(1).max(200).nullable() }),
	z.strictObject({ feedback: z.string().trim().min(1).max(200).nullable() }),
	z.strictObject({
		contract: z
			.string()
			.trim()
			.regex(
				/^[a-z][a-z0-9-]{0,62}\/[a-z][a-z0-9-]{0,62}$/,
				"a contract reads <project>/<contract>",
			),
	}),
]);
export type QuestionAboutRequest = z.infer<typeof questionAboutRequestSchema>;

/**
 * The one shape `about` takes, in the words both ask doors refuse any other with
 * (`QUESTION_ABOUT_SHAPE`): a bare `"REQ-n"` names nothing until it sits under `requirement`.
 */
export const QUESTION_ABOUT_SHAPE_SENTENCE =
	'`about` is an object naming one thing: {"requirement":"REQ-n"} (a requirement key or uuid), {"requirement":null} (the requirement the asking issue delivers), {"feedback":"FB-n"} (a feedback item key or uuid), {"feedback":null} (the feedback item the asking issue carries), or {"contract":"<project>/<contract>"}; never a bare string';

/**
 * What a question is about, as every read a person answers it from names it (`subject`): a requirement
 * by its key and title, a contract by `<project>/<contract>`, a feedback item by its key and title.
 * Resolved from the stored `about` (`QuestionAbout`), never from the prompt; null where it names none.
 */
export const questionSubjectSchema = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("requirement"),
		key: z.string().regex(/^REQ-\d+$/),
		title: z.string().max(500),
	}),
	z.strictObject({
		kind: z.literal("contract"),
		key: z.string().min(1).max(200),
	}),
	z.strictObject({
		kind: z.literal("feedback"),
		key: z.string().regex(/^FB-\d+$/),
		title: z.string().max(500),
	}),
]);
export type QuestionSubject = z.infer<typeof questionSubjectSchema>;
