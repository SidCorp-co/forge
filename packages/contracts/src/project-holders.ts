// A holder is named with how to ask them, never a password or a key: a record carrying one is refused.

import { z } from "zod";

export const HOLDER_KINDS = ["account", "step"] as const;
export type HolderKind = (typeof HOLDER_KINDS)[number];

export const projectHolderSchema = z.strictObject({
	kind: z.enum(HOLDER_KINDS),
	who: z.string().trim().min(1).max(200),
	what: z.string().trim().min(1).max(500),
	ask: z.string().trim().min(1).max(500),
});
export type ProjectHolder = z.infer<typeof projectHolderSchema>;

export const projectHoldersSchema = z.array(projectHolderSchema).max(30);

export const TEST_LOGIN_ROLES = [
	"deployment-admin",
	"org-owner",
	"org-admin",
	"org-member",
	"project-admin",
	"project-member",
	"viewer",
] as const;

export const BOX_LOGIN_FIELDS = [
	"environment",
	"name",
	"role",
	"box",
	"path",
] as const;

export const boxLoginSchema = z
	.object({
		environment: z
			.string()
			.regex(/^[a-z][a-z0-9-]{0,62}$/u, "an environment's name"),
		name: z.string().regex(/^[a-z][a-zA-Z0-9-]{0,62}$/u, "a login's name"),
		role: z.enum(TEST_LOGIN_ROLES),
		box: z.string().trim().min(1).max(120),
		path: z
			.string()
			.trim()
			.max(500)
			.regex(
				/^(?:\/|~\/)\S+$/u,
				"the file's absolute path on the box, or one under ~/",
			),
	})
	.catchall(z.unknown());
export type BoxLogin = Pick<
	z.infer<typeof boxLoginSchema>,
	(typeof BOX_LOGIN_FIELDS)[number]
>;

export const boxLoginsSchema = z.array(boxLoginSchema).max(30);

export const HOLDER_REFUSAL_CODES = [
	"HOLDER_CARRIES_VALUE",
	"BOX_LOGIN_CARRIES_VALUE",
] as const;
