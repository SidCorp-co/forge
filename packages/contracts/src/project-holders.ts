// Who, besides the owner, holds an account on a project's product or takes a step an agent must leave
// to a person (ISS-2396 c8, FB-1806, REQ-129 BC-2): recorded on the project document as `holders`, and
// answered by the capability check. A holder is named with what they hold or do and how to ask them,
// never a password or a key: a record that carries a value is refused `HOLDER_CARRIES_VALUE`.

import { z } from "zod";

/** `account`: holds an account on the product; `step`: takes a step an agent may not, such as a human check. */
export const HOLDER_KINDS = ["account", "step"] as const;
export type HolderKind = (typeof HOLDER_KINDS)[number];

export const projectHolderSchema = z.strictObject({
	kind: z.enum(HOLDER_KINDS),
	/** Who holds it: a person, a team, or another project's master. */
	who: z.string().trim().min(1).max(200),
	/** What they hold or do, in the words an agent asks with ("the EPOD admin account", "ticks the sign-up captcha"). */
	what: z.string().trim().min(1).max(500),
	/** How to ask them: the room, thread or door that reaches them. */
	ask: z.string().trim().min(1).max(500),
});
export type ProjectHolder = z.infer<typeof projectHolderSchema>;

export const projectHoldersSchema = z.array(projectHolderSchema).max(30);

/** The roles a test login may hold, as a testing profile's actor declares them. */
export const TEST_LOGIN_ROLES = [
	"deployment-admin",
	"org-owner",
	"org-admin",
	"org-member",
	"project-admin",
	"project-member",
	"viewer",
] as const;

/** The fields a box login is declared by; any other key is refused `BOX_LOGIN_CARRIES_VALUE`. */
export const BOX_LOGIN_FIELDS = [
	"environment",
	"name",
	"role",
	"box",
	"path",
] as const;

/**
 * A test login a project keeps in a file on one runner box and not in Forge (ISS-2284 c94, FB-1798):
 * where it is, never what it holds. Any other key, or a field reading as a value, is refused
 * `BOX_LOGIN_CARRIES_VALUE` by the project document's rules.
 */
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
	/** A holder record carries what reads as a password, key or token: it names the holder, never the value. */
	"HOLDER_CARRIES_VALUE",
	/** A box login carries a value (a key beyond where it is, or a field reading as one): it names the file, never its contents. */
	"BOX_LOGIN_CARRIES_VALUE",
] as const;
