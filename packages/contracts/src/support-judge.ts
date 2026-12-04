// The semantic judge of a room's replies (ISS-1534, ISS-1540; owner ruling 2026-12-04, REQ-117): a model
// reads each reply against four tests and keeps a verdict and a short reason per test. It is CALIBRATED
// before it may reopen an issue: the owner labels replies per test, the judge's agreement with those
// labels is computed and stored, and the owner accepts a run by a recorded act. Until the latest run is
// accepted the judge observes and warns, and never reopens. Declared once, here, for core and the web.

import { z } from "zod";

/** The four tests, line by line: what each asks of a reply. */
export const SEMANTIC_TESTS = {
	answer_first:
		"The reply opens with the outcome: done, or what the person must do. An interim post (not done yet, not checked yet, still waiting, will report back) holds no outcome and fails; a firm \"cannot, because\" with what the person can do next is an outcome and passes.",
	only_what_needed:
		"The reply says only what the person needs to act or understand: nothing about how it was found, and nothing they did not ask for. A post that only reports where the work stands (not done, not checked yet, waiting on someone, will report) is an interim post and fails. Its length is not the measure.",
	visual_when_explaining:
		"A reply that explains a process or a screen carries a picture or a small flow. A reply that explains no process and no screen passes this test, whatever it carries.",
	plain_language:
		"The words a person reads are plain: no internal terms, record names, codes or tooling words. Judge the words only, never the length, the order or the layout; a name the person knows (a site, a store, an order code) is plain.",
} as const;
export type SemanticTest = keyof typeof SEMANTIC_TESTS;
export const SEMANTIC_TEST_NAMES = Object.keys(SEMANTIC_TESTS) as [
	SemanticTest,
	...SemanticTest[],
];

export const SEMANTIC_VERDICTS = ["pass", "fail"] as const;
export type SemanticVerdict = (typeof SEMANTIC_VERDICTS)[number];

/** One test's reading of one reply: a verdict and a short reason, never the reply's words. */
export interface SemanticReading {
	verdict: SemanticVerdict;
	reason: string;
}
export type SemanticReadings = Record<SemanticTest, SemanticReading>;

/** The longest a reason runs. */
export const SEMANTIC_REASON_MAX = 200;

/**
 * The whole reply: it fails when any test fails. The owner labels a reply as a whole, so this verdict, not
 * the four tests one by one, is the figure the calibration is read by; the tests are its reasons.
 */
export const wholeVerdictOf = (
	readings: Partial<Record<SemanticTest, { verdict: SemanticVerdict }>>,
	tests: readonly SemanticTest[] = SEMANTIC_TEST_NAMES,
): SemanticVerdict | null => {
	const seen = tests.flatMap((t) => (readings[t] ? [readings[t].verdict] : []));
	if (seen.length === 0) return null;
	return seen.includes("fail") ? "fail" : "pass";
};

/** The stages a judge finding goes through: observed, then warned, and reopened only once calibrated. */
export const JUDGE_STAGES = ["observed", "warned", "reopened"] as const;

/** `labels`: the owner's verdict on one reply for one test: the sample the judge is calibrated on. */
export const supportJudgeLabelRequestSchema = z.strictObject({
	reply: z
		.uuid()
		.describe(
			"the reply to label, by the id the judge's read lists it with (`replyId`); it must be a reply of this project in a room its users read",
		),
	test: z.enum(SEMANTIC_TEST_NAMES),
	verdict: z.enum(SEMANTIC_VERDICTS),
});
export type SupportJudgeLabelRequest = z.infer<
	typeof supportJudgeLabelRequestSchema
>;
export const SUPPORT_JUDGE_LABEL_SHAPE =
	"{ reply: <replyId>, test: answer_first | only_what_needed | visual_when_explaining | plain_language, verdict: pass | fail }";

/** `calibrations/:id/accept`: the owner takes the measured agreement as enough for the judge to reopen. */
export const supportJudgeAcceptRequestSchema = z.strictObject({
	note: z
		.string()
		.trim()
		.min(1)
		.max(500)
		.optional()
		.describe("why the agreement is enough, in a line"),
});
export type SupportJudgeAcceptRequest = z.infer<
	typeof supportJudgeAcceptRequestSchema
>;

/** Per test: the labelled replies, those the judge agreed on, and the rate (null with none). */
export interface JudgeAgreement {
	n: number;
	agree: number;
	rate: number | null;
}
export type JudgeAgreements = Record<SemanticTest, JudgeAgreement>;

export interface JudgeCalibrationView {
	id: string;
	/** The whole-reply agreement (any test fail = fail): the calibrated figure. Null on a run made before it was kept. */
	whole: JudgeAgreement | null;
	/** The tests' own agreement: the reasons behind `whole`. */
	agreement: JudgeAgreements;
	/** The version of the judge text the run measured (`legacy` for a run before versions). */
	textVersion: string;
	samples: number;
	computedAt: string;
	acceptedAt: string | null;
	acceptedBy: string | null;
}

/** The agreement read: whether the judge may reopen, the latest run, and what the owner has labelled. */
export interface JudgeStateView {
	/** `observe_warn` until the latest calibration is accepted; then `may_reopen`. */
	mode: "observe_warn" | "may_reopen";
	/** The version of the judge text now served: verdicts and the calibration read this text's alone. */
	textVersion: string;
	latest: JudgeCalibrationView | null;
	labels: Record<SemanticTest, number>;
	/** Replies the judge has read, and the most recent of them (their ids, never their words). */
	judged: number;
	recent: {
		replyId: string;
		room: string;
		repliedAt: string;
		readings: SemanticReadings;
	}[];
}
