import { z } from "zod";

export const TOKEN_EXPOSURE_REFUSAL_CODES = [
	"TOKEN_PREFIX_SHAPE",
] as const;
export type TokenExposureRefusalCode =
	(typeof TOKEN_EXPOSURE_REFUSAL_CODES)[number];

export const tokenExposureRequestSchema = z.strictObject({
	prefix: z.string().min(1).max(200),
});

export const TOKEN_EXPOSURE_ACTS = ["lookup", "revoke"] as const;
export type TokenExposureAct = (typeof TOKEN_EXPOSURE_ACTS)[number];

export const TOKEN_EXPOSURE_RESULTS = [
	"found",
	"revoked",
	"already_revoked",
	"no_match",
	"ambiguous",
] as const;
export type TokenExposureResult = (typeof TOKEN_EXPOSURE_RESULTS)[number];

/** A token as an org admin reads it: never its value or hash. */
export interface ExposedTokenView {
	id: string;
	name: string;
	prefix: string;
	account: { id: string; name: string; email: string | null };
	createdAt: string;
	lastUsedAt: string | null;
	revokedAt: string | null;
}

export interface TokenExposureAnswer {
	result: TokenExposureResult;
	token: ExposedTokenView | null;
	/** How many live tokens the prefix matches, where it matches more than one. */
	matches: number;
}

export interface TokenExposureEventView {
	id: string;
	act: TokenExposureAct;
	result: TokenExposureResult;
	prefix: string;
	actor: string | null;
	tokenId: string | null;
	accountId: string | null;
	at: string;
}
