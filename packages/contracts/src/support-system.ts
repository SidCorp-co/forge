// A room agent runs its project's work the way the orchestrator does (ISS-1516; owner ruling
// 2026-12-02, SidCRM room): it reads the live state of the system (`system`) and keeps work moving
// (`keep_moving`), speaking as one team. The first is a fresh read of every part, each named where it
// cannot be made; the second is the four acts the owner named, each refused by name when unsafe.

import { z } from "zod";
import { supportProjectSlugSchema, supportThreadIdSchema } from "./support.js";

/** Work with no progress for this long is a stall the room agent acts on first and reports after (ISS-1516). */
export const SUPPORT_STALL_MINUTES = 30;

/** `system`: the live state of a project's work, read fresh. */
export const supportSystemRequestSchema = z.strictObject({
	project: supportProjectSlugSchema
		.optional()
		.describe(
			"the project to read, by slug, one you follow; your home project when omitted",
		),
});
export type SupportSystemRequest = z.infer<typeof supportSystemRequestSchema>;

export const SUPPORT_SYSTEM_SHAPE = "{ project? }";

/** What `keep_moving` can do: each is one the owner named, and no other act is reachable through it. */
export const SUPPORT_KEEP_MOVING_DOS = [
	"nudge",
	"decision",
	"replace_master",
	"redispatch",
	// the acts a room's standing delegation lets it make (ISS-1784, REQ-128 BC-1): each calls its own
	// existing door, and none reaches production
	"dispatch",
	"land",
	"release_cut",
	"deploy",
] as const;
/** The `do`s that are made only under the room binding's standing delegation (`roomSession.delegation`). */
export const SUPPORT_DELEGATED_DOS = [
	"dispatch",
	"land",
	"release_cut",
	"deploy",
] as const;
export type SupportDelegatedDo = (typeof SUPPORT_DELEGATED_DOS)[number];
export type SupportKeepMovingDo = (typeof SUPPORT_KEEP_MOVING_DOS)[number];

/**
 * `keep_moving`: wake the project's master with what is owed (`nudge`), hand it a decision the room
 * made (`decision`, which names the member's message that made it), place a master where none is and
 * work is admissible (`replace_master`), or put a held job back on the queue (`redispatch`).
 */
export const supportKeepMovingRequestSchema = z
	.strictObject({
		thread: supportThreadIdSchema,
		do: z
			.enum(SUPPORT_KEEP_MOVING_DOS)
			.describe(
				"nudge: wake the master with `text`; decision: hand it what the room decided (`text`, and the `message` that decided it); replace_master: place one where none lives and work waits; redispatch: put the held `job` back on the queue, or send a dispatched `job` again whose run reads stuck, which core re-reads and refuses by name for a release or a run that is working (`message` asks); dispatch, land, release_cut, deploy: made only where this room's binding carries a standing delegation naming that act (a project admin grants it, never you), each through its own existing door, every one cited on its issue with the member's `message`: dispatch admits `issue` to the backlog, land marks `issue` merged (`commit` where named), release_cut cuts a release of `issues`, deploy sends `target`, a non-production deploy binding, for `issue`; none ever reaches production",
			),
		text: z
			.string()
			.trim()
			.min(3)
			.max(2000)
			.optional()
			.describe(
				"nudge, decision: what to continue, or what was decided, in plain words; never a password or key",
			),
		message: z
			.string()
			.min(1)
			.max(64)
			.regex(/^[A-Za-z0-9_-]+$/, "a Rocket.Chat message id")
			.optional()
			.describe(
				"decision, redispatch: the member's message that decided or asked, as you were handed it; the act runs as its writer, who must be allowed to write to the project",
			),
		job: z
			.uuid()
			.optional()
			.describe("redispatch: the held job `system` lists, by its id"),
		issue: z
			.string()
			.trim()
			.regex(/^ISS-\d+$/, "an issue key such as ISS-12")
			.optional()
			.describe(
				"dispatch, land, deploy: the issue, by key; the act is written on it",
			),
		issues: z
			.array(z.string().trim().regex(/^ISS-\d+$/, "an issue key such as ISS-12"))
			.min(1)
			.max(50)
			.optional()
			.describe("release_cut: the issues the release carries, by key"),
		target: z
			.uuid()
			.optional()
			.describe(
				"deploy: the deploy binding to send, by its id; one that reaches production is refused by name",
			),
		commit: z
			.string()
			.regex(/^[0-9a-f]{7,40}$/)
			.optional()
			.describe("land: the commit the work landed at, where one is named"),
		project: supportProjectSlugSchema
			.optional()
			.describe(
				"the project, by slug, one you follow; your home project when omitted",
			),
	})
	.superRefine((v, ctx) => {
		const need = (field: "text" | "message" | "job", dos: string) => {
			if (v[field] === undefined) {
				ctx.addIssue({
					code: "custom",
					path: [field],
					message: `${dos} needs \`${field}\``,
				});
			}
		};
		if (v.do === "nudge") need("text", "nudge");
		if (v.do === "decision") {
			need("text", "decision");
			need("message", "decision");
		}
		if (v.do === "redispatch") {
			need("job", "redispatch");
			need("message", "redispatch");
		}
		const delegated = (SUPPORT_DELEGATED_DOS as readonly string[]).includes(v.do);
		if (delegated) need("message", v.do);
		const needIssue = (field: "issue" | "issues" | "target") => {
			if (v[field] === undefined) {
				ctx.addIssue({
					code: "custom",
					path: [field],
					message: `${v.do} needs \`${field}\``,
				});
			}
		};
		if (v.do === "dispatch" || v.do === "land") needIssue("issue");
		if (v.do === "release_cut") needIssue("issues");
		if (v.do === "deploy") {
			needIssue("target");
			needIssue("issue");
		}
	});
export type SupportKeepMovingRequest = z.infer<
	typeof supportKeepMovingRequestSchema
>;

export const SUPPORT_KEEP_MOVING_SHAPE =
	"{ thread, do: nudge | decision | replace_master | redispatch | dispatch | land | release_cut | deploy, text? (nudge, decision), message? (decision, redispatch, dispatch, land, release_cut, deploy), job? (redispatch), issue? (dispatch, land, deploy), issues? (release_cut), target? (deploy), commit? (land), project? }";
