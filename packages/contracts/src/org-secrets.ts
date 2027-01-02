import { z } from "zod";
import type { RefusalStatuses } from "./refusal.js";

export const ORG_SECRET_REFUSAL_CODES = [
	"ORG_SECRET_REFUSED",
	"ORG_SECRET_SCOPE_RESERVED",
	"ORG_SECRET_TOO_SHORT",
	"ORG_SECRET_BLANK",
	"ORG_SECRET_NOT_FOUND",
	"ORG_SECRET_NOT_DECLARED",
	"ORG_SECRET_DECLARED",
	"ORG_SECRET_NAME_HELD",
	"ORG_SECRET_AGENT_REFUSED",
	"ORG_SECRET_VAULT_NOT_CONFIGURED",
	"ORG_ACCOUNT_SET_NOT_A_SIGN_IN",
] as const;
export type OrgSecretRefusalCode = (typeof ORG_SECRET_REFUSAL_CODES)[number];

export const ORG_SECRET_REFUSAL_STATUSES = {
	ORG_SECRET_NOT_FOUND: 404,
	ORG_SECRET_NOT_DECLARED: 404,
	ORG_SECRET_DECLARED: 409,
	ORG_SECRET_NAME_HELD: 409,
	ORG_SECRET_AGENT_REFUSED: 403,
	ORG_SECRET_VAULT_NOT_CONFIGURED: 503,
} as const satisfies RefusalStatuses<OrgSecretRefusalCode>;

export const orgSecretWriteSchema = (secretMax: number) =>
	z.strictObject({ value: z.string().min(1).max(secretMax) });

export const ORG_SECRET_EVENT_ACTS = ["created", "updated", "deleted"] as const;
export type OrgSecretEventAct = (typeof ORG_SECRET_EVENT_ACTS)[number];

/** An org secret under the test-account scope is an org account set (REQ-155 BC-13). */
export const ORG_SECRET_KINDS = ["secret", "account-set"] as const;
export type OrgSecretKind = (typeof ORG_SECRET_KINDS)[number];

export interface OrgSecretView {
	ref: string;
	kind: OrgSecretKind;
	scope: string;
	name: string;
	fingerprint: string;
	version: number;
	updatedAt: string;
	updatedBy: string | null;
	declaredBy: string[];
	signIn?: Array<OrgSecretSignInCheck & { projectId: string }>;
}

export interface OrgSecretSignInCheck {
	profile: string;
	actor?: string | undefined;
	service?: string | undefined;
	environment: string | null;
	answer: "signs-in" | "refused" | "unconfirmed" | "unprobeable";
	at?: string | undefined;
	status?: number | null | undefined;
	code?: string | null | undefined;
	says: string;
}

export interface OrgSecretEventView {
	id: string;
	ref: string;
	act: OrgSecretEventAct;
	actor: string | null;
	at: string;
}

export interface OrgSecretDeclarationView {
	id: string;
	ref: string;
	declaredAt: string;
	signIn?: OrgSecretSignInCheck[];
}
