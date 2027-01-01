// The codes a device and the run sessions it opens are refused by, in the refusal envelope.
import type { RefusalStatuses } from "./refusal.js";

/**
 * Why `/me/pool/prepare` or `/me/pool/start` took nothing. The box reads the reason back as the
 * code with its `POOL_` prefix dropped and lower-cased (`POOL_ALREADY_HELD` → `already_held`).
 */
export const POOL_CLAIM_REFUSAL_CODES = [
	"POOL_NOT_FOUND",
	"POOL_ALREADY_HELD",
	"POOL_ISSUE_BUSY",
	"POOL_HOLD_LOST",
	"POOL_RUN_PAUSED",
	"POOL_RUN_NOT_RUNNING",
	"POOL_RUNNER_TOO_OLD",
	"POOL_RUNNER_WITHDRAWN",
	"POOL_DEVICE_DISABLED",
	"POOL_RUNNER_UNBOUND",
	"POOL_TOKEN_CANNOT_REACH",
	"POOL_RELEASE_LABEL_MISSING",
	/** The job declares a platform or tooling this box lacks, or declares none and the box is bound only for work that does (ISS-1486). */
	"POOL_CAPABILITY_UNMET",
	"POOL_NO_PROMPT",
	"POOL_POLICY_REFUSED",
	"POOL_CHECKOUT_UNBOUND",
	/** A steward job whose steward account cannot be given a token for it: the reason is in the detail (ISS-972). */
	"POOL_STEWARD_CANNOT_ACT",
	/** A prepare that did not finish within core's bound, under the box's wait; the detail names each step's time (ISS-1650). */
	"POOL_PREPARE_OVER_BOUND",
	"RELEASE_WAITS_ON_THIS_BOX",
] as const;

export type PoolClaimRefusalCode = (typeof POOL_CLAIM_REFUSAL_CODES)[number];

export const DEVICE_REFUSAL_CODES = [
	"DEVICE_REFUSED",
	"DEVICE_REVOKED",
	"RUN_SESSION_REFUSED",
	"RUNNER_NOT_ADMITTED",
	/** A run declared while its project already uses every subagent slot it holds on the box (ISS-1245). */
	"RUN_SLOT_UNAVAILABLE",
	"WORKSPACE_HOLDER_REFUSED",
	"ISSUE_LEASE_AMBIGUOUS",
	/** A box's lease give-back named no run session over a lease a live run session of that box holds (ISS-752). */
	"ISSUE_LEASE_RUN_UNNAMED",
	"MASTER_SESSION_NOT_HELD",
	/** A project has no live master and no runner box, so no master is shown an owed line (ISS-1421). */
	"MASTER_OWED_NO_BOX",
	"CHECKOUT_HEAD_NOT_ASKED",
	"CHECKOUT_HEAD_MALFORMED",
	"CHECKOUT_HEAD_OTHER_REPOSITORY",
	"CHECKOUT_ANCESTRY_NOT_ASKED",
	"CHECKOUT_ANCESTRY_MALFORMED",
	"CHECKOUT_ANCESTRY_OTHER_REPOSITORY",
	/** A box answered a `host.command` or `build.push` (REQ-75 r5) that nobody asked of it, or after the wait ended. */
	"BOX_ANSWER_NOT_ASKED",
	/** A token core handed a chat (a turn, a session, an agreed proposal) on a route only a box may call. */
	"TURN_CREDENTIAL_NOT_A_BOX",
	/** A review run named a box that no runner of the project's organisation is bound to, or one revoked. */
	"REVIEW_RUN_BOX_NOT_IN_ORG",
	/** A review run named a box by a name several of the organisation's boxes carry. */
	"REVIEW_RUN_BOX_AMBIGUOUS",
	/** A review run named an issue that is none of its project's: absent, another project's, or no issue reference. */
	"REVIEW_RUN_ISSUE_NOT_IN_PROJECT",
	/** A run declared over a requirement named one its project does not hold (ISS-735). */
	"RUN_REQUIREMENT_UNKNOWN",
	/** A run declared over requirements names no role, names issues beside them, or names them in both fields (ISS-735, ISS-2094). */
	"RUN_REQUIREMENT_MISDECLARED",
	"RUN_NAME_EMPTY",
	"RUN_NAME_TOO_LONG",
	"RUN_NAME_ONLY_KEYS",
	/** A login poll named a pairing code this instance holds no row for. */
	"PAIRING_CODE_GONE",
	/** A login poll named a pairing code whose device token was already handed out. */
	"PAIRING_CODE_CONSUMED",
	/** A login poll named a pairing code past its expiry. */
	"PAIRING_CODE_EXPIRED",
	"MACHINE_HOLD_HELD",
	/** A resume named a run session this box's run never had (ISS-2396 c24, FB-1854). */
	"RUN_RESUME_SESSION_UNKNOWN",
	/** A resume named a run session core still holds open: there is nothing to resume. */
	"RUN_RESUME_SESSION_LIVE",
	...POOL_CLAIM_REFUSAL_CODES,
] as const;

export type DeviceRefusalCode = (typeof DEVICE_REFUSAL_CODES)[number];

export const DEVICE_REFUSAL_STATUSES = {
	RUN_NAME_EMPTY: 400,
	RUN_NAME_TOO_LONG: 400,
	RUN_NAME_ONLY_KEYS: 400,
	MASTER_SESSION_NOT_HELD: 404,
	MASTER_OWED_NO_BOX: 409,
	CHECKOUT_HEAD_NOT_ASKED: 404,
	CHECKOUT_ANCESTRY_NOT_ASKED: 404,
	BOX_ANSWER_NOT_ASKED: 404,
	TURN_CREDENTIAL_NOT_A_BOX: 403,
	PAIRING_CODE_GONE: 404,
	PAIRING_CODE_CONSUMED: 409,
	MACHINE_HOLD_HELD: 409,
	RUN_RESUME_SESSION_UNKNOWN: 404,
	RUN_RESUME_SESSION_LIVE: 409,
	ISSUE_LEASE_RUN_UNNAMED: 409,
	POOL_NOT_FOUND: 404,
	POOL_ALREADY_HELD: 409,
	POOL_ISSUE_BUSY: 409,
	POOL_HOLD_LOST: 409,
	POOL_RUN_PAUSED: 409,
	POOL_RUN_NOT_RUNNING: 409,
	POOL_STEWARD_CANNOT_ACT: 409,
	POOL_PREPARE_OVER_BOUND: 409,
	RELEASE_WAITS_ON_THIS_BOX: 409,
} as const satisfies RefusalStatuses<DeviceRefusalCode>;
