// The refusal vocabulary of sign-in, registration, preferences and a chat turn's authority.
import type { RefusalStatuses } from "./refusal.js";

export const AUTH_REFUSAL_CODES = [
	"AUTH_REFUSED",
	"AGENT_CANNOT_LOGIN",
	"REGISTRATION_CLOSED",
	"PREFERENCE_CHANGE_SUPERSEDED",
	"DEMO_MODE_OFF",
	"DEMO_MEMBER_MISSING",
] as const;

export type AuthRefusalCode = (typeof AUTH_REFUSAL_CODES)[number];

/** Why a turn will not act as the person who spoke. */
export const TURN_AUTHORITY_REFUSAL_CODES = [
	"TURN_NO_ROLE",
	"TURN_TOKEN_NOT_LIVE",
	"TURN_TOKEN_FENCED",
	"TURN_TOKEN_GRANT_UNSTATED",
	"TURN_GRANT_EMPTY",
	"TURN_DEVICE_NO_ROLE",
	"TURN_DEVICE_OUTRANKED",
	"TURN_ORIGIN_REFUSED",
] as const;

export type TurnAuthorityRefusalCode =
	(typeof TURN_AUTHORITY_REFUSAL_CODES)[number];
export const AUTH_REFUSAL_STATUSES = {
	REGISTRATION_CLOSED: 403,
	PREFERENCE_CHANGE_SUPERSEDED: 409,
	DEMO_MODE_OFF: 404,
	DEMO_MEMBER_MISSING: 409,
	TURN_NO_ROLE: 403,
	TURN_DEVICE_NO_ROLE: 403,
	TURN_ORIGIN_REFUSED: 403,
} as const satisfies RefusalStatuses<
	AuthRefusalCode | TurnAuthorityRefusalCode
>;
