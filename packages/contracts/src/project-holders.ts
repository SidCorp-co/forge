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

export const HOLDER_REFUSAL_CODES = [
	/** A holder record carries what reads as a password, key or token: it names the holder, never the value. */
	"HOLDER_CARRIES_VALUE",
] as const;
