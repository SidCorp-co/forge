// A bound Rocket.Chat group's channel record (REQ-75 r6): its members, rules, recurring questions and routes, one record per group (BC-41).

import { z } from "zod";
import { reserveAskRequestSchema } from "./conversation-tree.js";
import { REASON_LINE_MAX, REASON_NOTE_MAX } from "./reason-text.js";
import { SCHEDULE_KINDS } from "./schedules.js";
import {
	chatUsernameSchema,
	masterVoiceSchema,
	ROOM_IMAGE_CAPS,
	SECRET_WRITE_HOURS_CEILING,
	SUPPORT_CONFIRM_CODE_PATTERN,
	SUPPORT_PROPOSAL_KINDS,
	SUPPORT_READERS,
	supportCheckThreadSchema,
	supportProjectSlugSchema,
	supportRoomConfigSchema,
	supportSecretLinkRequestSchema,
	supportThreadIdSchema,
} from "./support.js";
import { operationsRoomConfigSchema } from "./support-operations.js";

/** What a member does in the channel (BC-31); a member carries one or more. */
export const CHANNEL_ROLES = [
	"user",
	"product",
	"technical",
	"maintenance",
	"bot",
] as const;
export type ChannelRole = (typeof CHANNEL_ROLES)[number];

export const CHANNEL_ROLE_LABEL: Record<ChannelRole, string> = {
	user: "User",
	product: "Product",
	technical: "Technical",
	maintenance: "Maintenance",
	bot: "Bot",
};

/** The roles whose instructions become channel rules (BC-35): the team, never a product user. */
export const CHANNEL_RULE_ROLES: readonly ChannelRole[] = [
	"product",
	"technical",
	"maintenance",
];

/** The roles a reply may carry developer detail to (BC-37); every other asker reads plain words. */
export const CHANNEL_DETAIL_ROLES: readonly ChannelRole[] = [
	"technical",
	"maintenance",
	"bot",
];

/**
 * The roles that allow a change to a running system (REQ-77 BC-10): a channel agent's fix, build,
 * deploy or command in a group is confirmed by a named confirmer, the owner under owner mode, or a
 * member a person confirmed in the channel record as one of these. A User, a Product member, a Bot
 * or a role the bot only inferred confirms nothing.
 */
export const CHANGE_CONFIRM_ROLES: readonly ChannelRole[] = [
	"technical",
	"maintenance",
];

/** inferred: the bot read it from messages (BC-32). confirmed: a person set it (BC-33). */
export const CHANNEL_MEMBER_STATES = ["inferred", "confirmed"] as const;
export type ChannelMemberState = (typeof CHANNEL_MEMBER_STATES)[number];

/**
 * Where a need goes, never mixed (BC-38): a problem with Forge itself to the Forge master as Forge
 * feedback; an act only a technical person can do to a Technical member; a business rule or a
 * user's need to a Product member. The last two are asked in the asker's thread.
 */
export const CHANNEL_ROUTES = ["forge", "technical", "product"] as const;
export type ChannelRoute = (typeof CHANNEL_ROUTES)[number];

export const SUPPORT_COMMON_ISSUE_MIN_THREADS = 2;
export const SUPPORT_ANNOUNCE_EVERY_MS = 60 * 60_000;

/**
 * A Rocket.Chat binding's `outsideRids`: the groups an agent outside Forge answers. Forge keeps each
 * one's channel record, which that agent reads, and answers nothing there itself: no room, no
 * session, no reply. A group is in `rids` (answered by Forge) or here, never both.
 */
export const outsideRidsSchema = z
	.array(z.string().min(1).max(200))
	.min(1)
	.max(20)
	.refine((rids) => new Set(rids).size === rids.length, {
		message: "a group is named once",
	});

/**
 * The groups a `rocketchat` binding names and who answers them: a support group (one room, REQ-75),
 * operations rooms (BC-20), or the project's channel agent (REQ-77), at most one of the three and
 * each refused by name otherwise (core's `integrations/rocketchat/support-binding.ts`); and the
 * groups an agent outside Forge answers, whose channel record only Forge keeps (REQ-75 r6). The
 * project document and the connection's binding both validate it.
 */
export const rocketchatBindingTargetShape = {
	rids: z.array(z.string().min(1).max(200)).min(1).max(20).optional(),
	support: supportRoomConfigSchema.optional(),
	operations: operationsRoomConfigSchema.optional(),
	agent: z
		.never({
			error:
				"`agent` was retired: a room is voiced by its project's master, so name `masterVoice` ({ projects: [<slug>, ...], grants, readers, answers, rooms, limits, checks }) instead",
		})
		.optional(),
	outsideRids: outsideRidsSchema.optional(),
	/** Retired (ISS-2027): refused by name, naming the block that replaces it. */
	roomSession: z
		.never({
			error:
				"`roomSession` was retired: a room is voiced by its project's master, so name `masterVoice` ({ projects: [<slug>, ...] }) instead",
		})
		.optional(),
	/** The project's master voices every room the binding names; no room session (ISS-1885). */
	masterVoice: masterVoiceSchema.optional(),
};

export const channelRolesSchema = z
	.array(z.enum(CHANNEL_ROLES))
	.min(1)
	.max(CHANNEL_ROLES.length)
	.refine((r) => new Set(r).size === r.length, "a role is named once");

/** What to ask a member for, in a few words: `DNS via the domain manager`. */
export const channelAskForSchema = z.string().trim().min(2).max(300);
/** How a person is addressed in a channel, as they or a person confirmed it: `anh Thanh`. */
export const channelAddressSchema = z.string().trim().min(2).max(60);
export const channelRuleTextSchema = z.string().trim().min(3).max(600);

/**
 * What a channel record's entry is (ISS-1834): a standing `rule`, or the room's notebook: a `decision`
 * the room's decider made, or a `wait` someone owes. A notebook entry carries its date, its source
 * message and the condition that has it read again.
 */
export const CHANNEL_NOTE_KINDS = ["rule", "decision", "wait"] as const;
export type ChannelNoteKind = (typeof CHANNEL_NOTE_KINDS)[number];

/** The most live decisions and waits a channel's notebook holds; an older one is replaced or removed first. */
export const CHANNEL_NOTEBOOK_MAX = 40;

export const channelRecheckSchema = z
	.string()
	.trim()
	.min(3)
	.max(200)
	.describe(
		"when this entry is to be read again: a date, or the change that makes it stale (`after the 20/12 release`, `when she answers`)",
	);
const feedbackKeySchema = z
	.string()
	.regex(/^FB-\d{1,9}$/, "a feedback key of this project, such as FB-12");

/** The session's inference about one member (BC-32), read from the message it names. */
export const supportMemberRequestSchema = z.strictObject({
	member: chatUsernameSchema,
	roles: channelRolesSchema,
	askFor: channelAskForSchema.optional(),
	address: channelAddressSchema.optional(),
	/** The message the inference was read from. */
	message: supportThreadIdSchema,
	/** The thread that message is in, as handed: places the act in one group of a channel agent's (ISS-1361). */
	thread: supportThreadIdSchema.optional(),
});

/**
 * What a decider may be named for: the acts a proposal waits on an agreement for, a release's go or
 * no (ISS-1383), a requirement's acceptance and an issue's reopen or status move at their request
 * (REQ-90 BC-15). A decider declared by chat identity (`speaker`) decides them as that identity, with
 * no Forge account; `accept` and `reopen` are declared only that way.
 */
export const CHANNEL_DECIDER_ACTS = [
	...SUPPORT_PROPOSAL_KINDS,
	"release",
	"accept",
	"reopen",
] as const;
export type ChannelDeciderAct = (typeof CHANNEL_DECIDER_ACTS)[number];

/** Each act as the session's brief names it. */
export const CHANNEL_DECIDER_ACT_LABEL: Record<ChannelDeciderAct, string> = {
	filing: "recording work (a filing)",
	fix: "a fix through the product's tools",
	deploy: "a deploy",
	build: "a build",
	command: "a host command",
	release: "a release's go or no",
	accept: "accepting a requirement",
	reopen: "an issue's reopen or status move",
};

/** The acts a decider is named for only by chat identity (REQ-90 BC-15). */
export const DECLARED_ONLY_ACTS: readonly ChannelDeciderAct[] = [
	"accept",
	"reopen",
];

/**
 * A delegated decider's chat identity (REQ-90 BC-15): the chat source and the account id that server
 * signs their messages with, which a username change never moves. A project admin declares it.
 */
export const deciderSpeakerSchema = z.strictObject({
	source: z.enum(["rocketchat"]),
	externalId: z
		.string()
		.regex(
			/^[A-Za-z0-9_-]{1,64}$/,
			"the chat account id its server signs with",
		),
});
export type DeciderSpeaker = z.infer<typeof deciderSpeakerSchema>;

/**
 * One member the project's rulings name as the one who decides acts (ISS-1042), by the chat username
 * the room knows them by, and the acts. It lives on a project knowledge entry of kind `rule`, under
 * `metadata.deciders` (`RULING_DECIDERS_KEY`), which a master or orchestrator writes from a ruling
 * through the knowledge door; a rule said in a room never names one. That member's go in any words, on
 * a proposal of one of those acts put to them or in their own request for it, is their agreement.
 */
/** A ruling's `member` that names every member of the room (REQ-90 BC-12): any of them agrees. */
export const ANY_ROOM_MEMBER = "*";

export const rulingDeciderSchema = z
	.strictObject({
		/** The chat username, or `*` for any member of the room. */
		member: z.union([z.literal(ANY_ROOM_MEMBER), chatUsernameSchema]),
		acts: z
			.array(z.enum(CHANNEL_DECIDER_ACTS))
			.min(1)
			.max(CHANNEL_DECIDER_ACTS.length)
			.refine((a) => new Set(a).size === a.length, "an act is named once"),
		/**
		 * The projects, by slug, whose acts this member decides (REQ-90 BC-12): a filing names the project
		 * it is for. Absent, every project the room files to.
		 */
		targets: z
			.array(z.string().trim().min(1).max(100))
			.min(1)
			.max(20)
			.refine((t) => new Set(t).size === t.length, "a target is named once")
			.optional(),
		/**
		 * The chat identity a project admin declared this member by (REQ-90 BC-15): their word in the
		 * project's room decides the acts named as that identity, with no Forge account or invite.
		 * `member` is then the name the room shows them by.
		 */
		speaker: deciderSpeakerSchema.optional(),
	})
	.refine((d) => !(d.speaker && d.member === ANY_ROOM_MEMBER), {
		message: "a chat identity is one member's, never any member of the room",
		path: ["speaker"],
	})
	.refine(
		(d) => d.speaker || !d.acts.some((a) => DECLARED_ONLY_ACTS.includes(a)),
		{
			message: `${DECLARED_ONLY_ACTS.join(" and ")} are declared by chat identity: name the member's speaker { source, externalId }`,
			path: ["speaker"],
		},
	);
export type RulingDecider = z.infer<typeof rulingDeciderSchema>;

/** The key of a `rule` knowledge entry's metadata that names its deciders (ISS-1042). */
export const RULING_DECIDERS_KEY = "deciders";

/** A ruling's deciders: one entry per member, at least one. */
export const rulingDecidersSchema = z
	.array(rulingDeciderSchema)
	.min(1)
	.max(50)
	.refine(
		(d) =>
			new Set(
				d.map(
					(x) =>
						`${x.member.toLowerCase()}|${[...(x.targets ?? [])].sort().join(",")}`,
				),
			).size === d.length,
		"a member is named once per set of targets; list all their acts in one entry",
	);

/** The valid shape of `metadata.deciders`, as a refusal names it. */
export const RULING_DECIDERS_SHAPE = `metadata.${RULING_DECIDERS_KEY}: [{ member: <chat username> | "${ANY_ROOM_MEMBER}" (any member of the room), acts: (${CHANNEL_DECIDER_ACTS.join(" | ")})[], targets?: <project slug>[], speaker?: { source: "rocketchat", externalId: <chat account id> } (a delegated decider a project admin declares by chat identity; ${DECLARED_ONLY_ACTS.join(" and ")} need it) }], on an entry of kind rule`;

/** An instruction a member gave in the channel, kept as a rule linked to its message (BC-35). */
/**
 * Who wrote a member's message and what its thread holds around it (ISS-1250): their Forge account,
 * organization and project roles, the record's row for them, the thread's last lines, what they said
 * there earlier and the asks still open. Read only.
 */
export const supportAskerRequestSchema = z.strictObject({
	thread: supportThreadIdSchema,
	message: supportThreadIdSchema.describe(
		"the member's message you are reading (`message` in what you were handed)",
	),
});

/** The room agent's guide (ISS-1251): the project's or its org's own, or the one Forge ships. */
export const supportGuideRequestSchema = z.strictObject({});

export const supportRuleFieldsSchema = z.strictObject({
	thread: supportThreadIdSchema,
	message: supportThreadIdSchema,
	text: channelRuleTextSchema,
	entry: z
		.enum(CHANNEL_NOTE_KINDS)
		.optional()
		.describe(
			"rule (default): a standing instruction. decision: what the room's decider decided, so it is never asked again. wait: what is open and who owes it. The last two need recheck.",
		),
	recheck: channelRecheckSchema.optional(),
	replaces: z
		.string()
		.trim()
		.regex(
			/^[0-9a-f]{8}$/,
			"the 8-character mark an entry of the record is shown with",
		)
		.optional()
		.describe(
			"the mark of the entry this one corrects or settles, which it retires instead of standing beside it",
		),
});

/** The request as the door takes it; `ruleFromMessage` refuses a decision or a wait with no `recheck`, and a rule with one, by name. */
export const supportRuleRequestSchema = supportRuleFieldsSchema;
export type SupportRuleRequest = z.infer<typeof supportRuleRequestSchema>;

/**
 * A person's release decision, recorded from his own message in the room (ISS-1206): core checks the
 * message is that member's in the thread, that he is a Forge person holding releases.approve on the
 * project, and that the release has an approval pending, then decides it as him, never as the agent.
 */
export const supportReleaseDecisionRequestSchema = z.strictObject({
	thread: supportThreadIdSchema,
	message: supportThreadIdSchema.describe(
		"the member's own message giving the decision, in that thread (`message` in what you were handed): the decision is his",
	),
	project: supportProjectSlugSchema.describe(
		"the release's project: your own, or one you follow, by its slug",
	),
	version: z
		.string()
		.trim()
		.min(1)
		.max(64)
		.describe("the release's whole version as its page names it, e.g. 0.19.0"),
	decision: z
		.enum(["approve", "return"])
		.describe(
			"approve: he let it go to production; return: he sent it back, saying why",
		),
	reason: z
		.string()
		.trim()
		.min(1)
		.max(300)
		.optional()
		.describe(
			"his why in a few words, where he gave one; his message is quoted beside it either way",
		),
});
export type SupportReleaseDecisionRequest = z.infer<
	typeof supportReleaseDecisionRequestSchema
>;

/** The same decision as the master of a room it voices records it, citing the decider's message (ISS-2199). */
export const supportMasterReleaseDecisionRequestSchema =
	supportReleaseDecisionRequestSchema.extend({
		rid: z
			.string()
			.trim()
			.min(1)
			.max(200)
			.describe("the room it voices that holds the decider's message"),
	});
export type SupportMasterReleaseDecisionRequest = z.infer<
	typeof supportMasterReleaseDecisionRequestSchema
>;

/**
 * The Forge acts the owner asks for in chat that his room's agent makes as him (ISS-1243 item 24):
 * each the act an item's page offers (`item-acts.ts`), the merge mark, a document write, an
 * ecosystem membership act, a decision his Needs you owes that no item page offers (ISS-1299), or
 * a project rule he rules (ISS-1357), made through its own door.
 */
export const SUPPORT_FORGE_ACTS = [
	"requirement.propose",
	"requirement.agree",
	"requirement.accept",
	"requirement.return",
	"requirement.defer",
	"requirement.undefer",
	"requirement.drop",
	"requirement.accept_delivery",
	"workflow.propose",
	"workflow.approve",
	"workflow.return",
	"release.cut",
	"release.approve",
	"release.return",
	// a landed release promoted on his go: the owner's own message cited on the release's record, its carried criteria named (ISS-1724)
	"release.promote",
	// a release's production deploy parked on a confirm, confirmed as his press (ISS-1441)
	"release.confirmDeploy",
	// the owner's ruling to remove a project: archived, its groups and deploy binding unbound, its repository and site untouched (ISS-1449)
	"project.archive",
	"issue.merge",
	"config.write",
	// one or a few settings of the project document changed as he said, the rest of it kept as it stands (ISS-1487)
	"config.set",
	"binding.write",
	// a project rule he rules in the room, written or amended in his name (ISS-1357)
	"rule.write",
	// a project admin's ruling for a production act, recorded on the issue as his (REQ-80 BC-11, ISS-1431)
	"issue.rule_production",
	// the owner's ruling for an act on a non-production environment, recorded on the issue as his decision (ISS-1503, REQ-109 BC-1)
	"issue.rule",
	// the steward's invite into an ecosystem and the member project's answer or leave (ISS-1299)
	"membership.invite",
	"membership.accept",
	"membership.decline",
	"membership.leave",
	// the rest of what his Needs you can owe, each its own button's door (ISS-1299)
	"feedback.verify",
	"feedback.reopen",
	"suggestion.accept",
	"suggestion.reject",
	"mockup.accept",
	"mockup.return",
	"schedule.create",
	"schedule.change",
	"connection.set",
	"testing_profile.declare",
] as const;
export type SupportForgeAct = (typeof SUPPORT_FORGE_ACTS)[number];

/**
 * The owner's Forge act, made as him from his own message (ISS-1243 item 24): core reads who wrote
 * the message from the chat server's record, never from its words, and only the owner the room's
 * binding names acts; his own Forge account's grants decide, through the act's own door.
 */
export const supportForgeActRequestSchema = z.strictObject({
	thread: supportThreadIdSchema,
	message: supportThreadIdSchema.describe(
		"the owner's own message asking for the act, in that thread (`message` in what you were handed): the act is his",
	),
	project: supportProjectSlugSchema.describe(
		"the item's project: your own, or one you follow, by its slug",
	),
	act: z
		.string()
		.trim()
		.min(1)
		.max(64)
		.describe(
			`the act, as the item's page names it: ${SUPPORT_FORGE_ACTS.join(", ")}; any other is refused by name, saying where it is made`,
		),
	item: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.describe(
			"the item: REQ-n, FB-n, a workflow's flow such as chat-turn, a release version such as 0.19.0, an issue ISS-n, the project's own slug for project.archive, a suggestion's id, a mockup's key, a binding's id, the project's slug for config.write and config.set, the rule's slug for rule.write, the schedule's name for schedule.create and its id or name for schedule.change, or the ecosystem's slug for membership.* (project is then the member project)",
		),
	reason: z
		.string()
		.trim()
		.min(1)
		.max(300)
		.optional()
		.describe(
			"his why in a few words, where the act carries one (membership.leave requires it); his message is quoted beside it either way",
		),
	carry: z
		.union([
			z.strictObject({ all: z.literal(true), why: z.string().trim().min(1) }),
			z
				.array(
					z.strictObject({
						issue: z.string().trim().min(1),
						n: z.number().int().positive(),
						why: z.string().trim().min(1),
					}),
				)
				.min(1),
		])
		.optional()
		.describe(
			"release.approve only: the unproven criteria he lets go with it, [{ issue, n, why }] or { all: true, why }, as he said",
		),
	commit: z
		.string()
		.regex(/^[0-9a-f]{7,40}$/)
		.optional()
		.describe("issue.merge only: the commit it landed at, where he named one"),
	baseRevision: z
		.number()
		.int()
		.positive()
		.nullable()
		.optional()
		.describe(
			"config.write and binding.write: the revision of the document you read and changed, null where none is declared yet; config.set takes it only to refuse a change made on a document that has moved since you read it (it reads the document itself otherwise)",
		),
	document: z
		.record(z.string(), z.unknown())
		.optional()
		.describe(
			"config.write and binding.write: the whole document as it is to stand, the one you read with his change made",
		),
	set: z
		.array(
			z.strictObject({
				path: z
					.string()
					.trim()
					.min(1)
					.max(200)
					.describe(
						"the setting's place in the project document, dotted, as the document reads it (release.approval.required)",
					),
				value: z
					.unknown()
					.describe(
						"what the setting is to stand as: a boolean, number, text or object",
					),
			}),
		)
		.min(1)
		.max(20)
		.optional()
		.describe(
			"config.set only: the settings he asked to change, [{ path, value }]; core reads the document as it stands, changes exactly these and writes it through the document's own door as him, so nothing else in it moves and a secret is never read back into it. His own account needs project.admin: one without it is refused PERMISSION_FORBIDDEN, nothing written",
		),
	rule: z
		.strictObject({
			title: z.string().trim().min(1).max(500).optional(),
			body: z.string().trim().min(1).max(100_000),
			module: z.string().trim().min(1).max(128).optional(),
			injection: z.enum(["always", "on_demand", "none"]).optional(),
			scope: z.string().trim().min(1).max(500).optional(),
			recheckWhen: z.string().trim().min(1).max(1000).optional(),
		})
		.optional()
		.describe(
			"rule.write only: the rule as he ruled it, { title, body, module?, injection?, scope?, recheckWhen? }; an amend keeps each field you leave out, a new rule needs title, scope and recheckWhen. His own account writes it under project.write: one that may not write the project is refused PERMISSION_FORBIDDEN, nothing written. A slug that is a rule of the project's ORGANIZATION (the project holds no entry under it) amends that org rule whole, for every project of the org, and needs his account to be an org admin, else PERMISSION_FORBIDDEN and nothing written; it never writes a project twin",
		),
	schedule: z
		.strictObject({
			kind: z.enum(SCHEDULE_KINDS).optional(),
			cron: z.string().trim().min(1).max(200).optional(),
			timeZone: z.string().trim().min(1).max(64).optional(),
			prompt: z.string().trim().min(1).max(20_000).optional(),
			enabled: z.boolean().optional(),
			remove: z.literal(true).optional(),
		})
		.optional()
		.describe(
			"schedule.create and schedule.change only: the schedule as he asked for it. schedule.create, item its name: { kind (prompt by default, or daily_review and every other kind the schedule door takes), cron, timeZone?, prompt (a prompt schedule's task) }; schedule.change, item its id or name: only what he changed ({ cron?, timeZone?, prompt?, enabled: true to turn it on, false to turn it off }) or { remove: true }. Made through the schedule doors as him, so it runs under his account; his own account needs project.admin, else PERMISSION_FORBIDDEN and nothing written. The answer names the schedule, its kind, its times and whose account it runs under: tell him that",
		),
	connection: z
		.record(z.string(), z.unknown())
		.optional()
		.describe(
			"connection.set, item the Sentry connection's label or id: only what he changed of its non-secret fields, { label?: the connection's name, targets?: the whole list as it is to stand, [{ label, organizationSlug, projectSlug, environment? }] }; checked by the connection's own door, as him, and he must admin the organization. A secret (its auth token) is refused SUPPORT_CONNECTION_SECRET and never kept: the owner sets it on the Integrations page himself",
		),
	testing: z
		.strictObject({
			environment: z
				.string()
				.regex(/^[a-z][a-z0-9-]{0,62}$/, "an environment the project declares")
				.optional(),
			actors: z
				.record(
					z.string(),
					z.strictObject({
						role: z.string().trim().min(1).max(64),
						credential: z.string().trim().min(1).max(200),
						scope: z.array(z.string()).max(20).optional(),
					}),
				)
				.optional(),
		})
		.optional()
		.describe(
			"testing_profile.declare only, item the profile's id: { environment?: the environment whose `testing` it becomes, production included; actors?: { <name>: { role, credential: secret://test/<name> } } }. An actor named is added or replaced, every other part of a profile already held kept; a credential not stored yet is owed, and its value is then written by the master (a new test secret) or through support.secret_link. Written through the profile's own door as him: his own account needs project.admin, else PERMISSION_FORBIDDEN and nothing written",
		),
	ruling: z
		.strictObject({
			act: z.string().trim().min(3).max(300),
			environment: z.string().trim().min(1).max(64),
		})
		.optional()
		.describe(
			"issue.rule, item the issue: his ruling for an act on an environment that is NOT production-tier, { act: what is to be done, in his words; environment: the project's environment it is done on }; recorded on the issue as his decision, for the master to read as his word. A production-tier environment is refused SUPPORT_RULING_ENVIRONMENT_IS_PRODUCTION: issue.rule_production is the door for it. His own account needs project.write. issue.rule_production, item the issue: his ruling for a production act, { act: what the run is to do there, in his words; environment: the project's production-tier environment it is done on }. It is recorded on the issue as his decision, and a run working that open issue then reads that environment's protected variables. His own account needs project.admin: one without it is refused PERMISSION_FORBIDDEN, nothing recorded",
		),
});
export type SupportForgeActRequest = z.infer<
	typeof supportForgeActRequestSchema
>;

export const SUPPORT_MASTER_RULING_ACTS = [
	"issue.rule_production",
	"issue.rule",
	"testing_profile.declare",
] as const;

export const supportMasterRulingRequestSchema = supportForgeActRequestSchema
	.pick({
		thread: true,
		message: true,
		project: true,
		item: true,
		reason: true,
		testing: true,
	})
	.extend({
		rid: z
			.string()
			.trim()
			.min(1)
			.max(200)
			.describe("the room it voices that holds the speaker's message"),
		act: z
			.enum(SUPPORT_MASTER_RULING_ACTS)
			.describe(
				"issue.rule_production for a production-tier environment, issue.rule for any other; testing_profile.declare for a testing profile the owner declares, item its id, with testing",
			),
		ruling: supportForgeActRequestSchema.shape.ruling.describe(
			"issue.rule and issue.rule_production: { act: what is to be done, in their words; environment: the project's environment it is done on }",
		),
	});
export type SupportMasterRulingRequest = z.infer<
	typeof supportMasterRulingRequestSchema
>;

/** A question asked again, with its one answer (BC-36). */
/** A common issue's question and its one answer, as the session notes it and as a person adds it. */
const commonIssueQuestionSchema = z.string().trim().min(3).max(300);
const commonIssueAnswerSchema = z.string().trim().min(3).max(2000);

export const supportCommonIssueRequestSchema = z.strictObject({
	/** The threads it was asked in; a new common issue names at least two. */
	threads: z.array(supportThreadIdSchema).min(1).max(20),
	question: commonIssueQuestionSchema,
	answer: commonIssueAnswerSchema,
	/** The Feedback item a defect was recorded as. */
	feedback: feedbackKeySchema.optional(),
});

/** One need sent where it belongs (BC-38): its fields, before the rule tying them to the route. */
export const supportRouteFieldsSchema = z.strictObject({
	thread: supportThreadIdSchema,
	to: z.enum(CHANNEL_ROUTES),
	/** Technical or product: the one member asked, holding that role. */
	member: chatUsernameSchema.optional(),
	/** Forge: the report's title. */
	title: z.string().trim().min(3).max(200).optional(),
	text: z.string().trim().min(3).max(2000),
});

/** One need sent where it belongs (BC-38). */
export const supportRouteRequestSchema = supportRouteFieldsSchema.superRefine(
	(r, ctx) => {
		if (r.to === "forge") {
			if (!r.title) {
				ctx.addIssue({
					code: "custom",
					path: ["title"],
					message: "a Forge report needs a title",
				});
			}
			if (r.member) {
				ctx.addIssue({
					code: "custom",
					path: ["member"],
					message:
						"a Forge report goes to the Forge master, never to a member of the channel",
				});
			}
		} else if (!r.member) {
			ctx.addIssue({
				code: "custom",
				path: ["member"],
				message: `a ${r.to} route names the one member asked, by username`,
			});
		}
	},
);

/** The one top-level post: news that changes something for everyone in the channel (BC-39). */
export const supportAnnounceRequestSchema = z.strictObject({
	text: z.string().trim().min(3).max(1000),
});

/**
 * `POST /api/projects/:id/support/master-posts` (ISS-862, ISS-943): the project's master posts its
 * own words in any room its project binds (a support room, a channel agent's group, an operations
 * room), as that room's bot. `rid` names the room; with none, the project's one room the team reads.
 * Core writes none of the words (agent-is-the-voice): it screens, posts and records who posted.
 */
/**
 * An image a master's post carries (ISS-1024): an upload Forge already stores on an issue, a comment
 * or an agent session, named as the `uploads` door names it. Its project is read from the upload, and
 * the caller reads that project. A feedback item's file is reporter data and never leaves for a room.
 */
export const supportMasterPostAttachmentSchema = z.strictObject({
	target: z.enum(["issue", "comment", "session"]),
	attachmentId: z.uuid(),
	/**
	 * The file name the room sees (ISS-1568), such as "HPHOME - Hướng 1 - Việc hôm nay.pdf"; it wins over
	 * the upload's own. Absent, the room sees the upload's own name.
	 */
	name: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.regex(
			// biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to refuse them
			/^[^/\\\u0000-\u001f]+$/u,
			"a file name has no slash, backslash or control character",
		)
		.optional(),
});
export type SupportMasterPostAttachment = z.infer<
	typeof supportMasterPostAttachmentSchema
>;

/** A picture from the master's checkout (ISS-1717 c23): `path` is relative, and `forge-runner api` reads it, symlinks resolved, into `contentBase64`. */
export const supportMasterPostCheckoutFileSchema = z.strictObject({
	target: z.literal("checkout"),
	path: z.string().trim().min(1).max(500),
	contentBase64: z
		.string()
		.max(Math.ceil((ROOM_IMAGE_CAPS.bytes * 2) / 3) * 4)
		.regex(/^[A-Za-z0-9+/]*={0,2}$/, "standard base64, no line breaks"),
	name: supportMasterPostAttachmentSchema.shape.name,
});
export type SupportMasterPostCheckoutFile = z.infer<
	typeof supportMasterPostCheckoutFileSchema
>;
export type SupportMasterPostItem =
	| SupportMasterPostAttachment
	| SupportMasterPostCheckoutFile;

export const promiseWaitsOnSchema = z
	.string()
	.trim()
	.min(3)
	.max(300)
	.describe(
		"what the promise waits on, in a hold's words: `issue <key> closed` or `issue <key> live` (a release records it), `merge request <number> merged`, `branch <name> moves from <commit>`, `question <id> answered`, `case <id> due`, `variable <KEY> set` (or `set in <environment>`), `secret <scope>/<name> stored`, a release of this project by its version, several joined with `or`; it is not due until the first happens",
	);

export const PROMISE_DUE_MAX_HOURS = 720;

export const supportMasterPostRequestSchema = z.strictObject({
	text: z.string().trim().min(3).max(4000),
	attachments: z
		.array(
			z.discriminatedUnion("target", [
				supportMasterPostAttachmentSchema,
				supportMasterPostCheckoutFileSchema,
			]),
		)
		.min(1)
		.max(ROOM_IMAGE_CAPS.perMessage)
		.optional(),
	rid: z.string().trim().min(1).max(200).optional(),
	/**
	 * The thread the post goes in (ISS-871, ISS-943), by its first message's id: one of the named
	 * room, or of whichever bound room holds it; in a room the product's users read, only one a member
	 * wrote in. Absent, the post goes in the report thread of a room the team reads, never at its top
	 * level (ISS-1224); a room the product's users read takes none (ISS-872).
	 */
	thread: supportThreadIdSchema.optional(),
	/**
	 * The message this post follows up on (ISS-969, FB-498): a users' thread already told a recorded
	 * item's result takes a master's post only naming that told message, as the refusal names it,
	 * so a post repeating what the asker was told is never sent by default.
	 */
	followsUp: z.string().trim().min(1).max(100).optional(),
	/**
	 * The report this post is, such as the release it checks (`release 0.310.0`), ISS-1417. A report
	 * answers no one's request, so it never replaces a room agent's reply or a master's post: it
	 * updates in place only this project's own earlier post of the same report in the same thread,
	 * within the edit window, and otherwise posts a new message.
	 */
	report: z.string().trim().min(1).max(100).optional(),
	matter: z
		.string()
		.trim()
		.min(3)
		.max(100)
		.optional()
		.describe(
			"the matter this post tells, in a few words ('proxy approval'): a thread, or the room for a post opening one, is told one matter once; a second post naming it is refused naming the earlier post, whose new version edits that post or names it in `followsUp`",
		),
	/**
	 * What this post promises the room (ISS-1885): "I will ask you X", "I will send Y". Core stores it as
	 * an owed item of the thread before the post goes out, so a master that stops right after posting
	 * still leaves exactly one open item; it surfaces to the master's pass when `dueInHours` (default 24)
	 * has run out. Only a thread of a room its project's master voices takes one.
	 */
	promise: z
		.strictObject({
			what: z.string().trim().min(3).max(300),
			dueInHours: z.number().int().min(1).max(PROMISE_DUE_MAX_HOURS).optional(),
			waitsOn: promiseWaitsOnSchema.optional(),
		})
		.optional(),
	/**
	 * The promise (its id, as a post that made one or the owed line named it) this post keeps: only a post
	 * the chat server delivered closes it, so a question prepared and never sent leaves it open.
	 */
	closes: z.uuid().optional(),
	/**
	 * The waiting message (its id, as the owed line named it) this post asks the person about in another thread
	 * (ISS-1985), or an open question of this project it puts to its person (ISS-2282): core records the ask, and
	 * the owed line or the brief lists it asked, not overdue, until the person answers.
	 */
	asks: z.uuid().optional(),
	answers: z.array(z.uuid()).min(1).max(50).optional(),
	/**
	 * The open Forge question of this project the person's message in `answers` answers (ISS-2229): the question is
	 * settled by that message, recorded as the person who wrote it, once and idempotently; a question already
	 * answered is left as it stands. A choice names the `option` the words pick.
	 */
	settles: z
		.strictObject({
			question: z.uuid(),
			option: z.string().trim().min(1).max(200).optional(),
		})
		.optional()
		.describe(
			"an open Forge question of your project the person's message named in `answers` answers: it is settled by that message, as them, once (a question already answered stays as it is); for a choice, `option` is the id of the option their words pick",
		),
	ask: reserveAskRequestSchema.optional(),
	tookAsk: z
		.literal(true)
		.optional()
		.describe(
			"true where this post takes an ask a person made of your project (you will do something for them): give it `promise` with its due, or record it with POST /api/projects/:id/support/owner-asks; a take with neither is listed in the owner's evening message (REQ-130 BC-4)",
		),
});
export type SupportMasterPostRequest = z.infer<
	typeof supportMasterPostRequestSchema
>;

/**
 * `PATCH /api/projects/:id/support/master-posts/:messageId` (ISS-1238): the master's new words for
 * its own post, screened as the post was. Its images or PDF stay as they went.
 */
export const supportMasterPostEditRequestSchema = z.strictObject({
	text: supportMasterPostRequestSchema.shape.text,
});
export type SupportMasterPostEditRequest = z.infer<
	typeof supportMasterPostEditRequestSchema
>;

export const supportMasterPostAsksRequestSchema = z.strictObject({
	asks: z
		.uuid()
		.describe(
			"the open question of your project this post already put to its person: the brief then lists it asked, by this message, never to put again",
		),
});
export type SupportMasterPostAsksRequest = z.infer<
	typeof supportMasterPostAsksRequestSchema
>;

export const supportMasterPromiseMoveRequestSchema = z.strictObject({
	to: z.string().trim().min(1).max(100).optional(),
	waitsOn: promiseWaitsOnSchema.optional(),
	until: z.iso.datetime({ offset: true }).optional(),
	reason: z.string().trim().min(3).max(REASON_LINE_MAX),
});
export type SupportMasterPromiseMoveRequest = z.infer<
	typeof supportMasterPromiseMoveRequestSchema
>;

/** A thread a master's ledger door takes: a chat thread, or a check notice core recorded (FB-1503). */
export const masterLedgerThreadSchema = z.union(
	[supportThreadIdSchema, supportCheckThreadSchema],
	{
		error: (iss) =>
			`${JSON.stringify(iss.input)} is neither shape a thread takes: the chat message id that opens it (letters, digits, _ and -), or a check notice as it was handed, check:<name>:<firing>, the firing <YYYY-MM-DD>, <YYYY-MM-DD>-<8 hex> or <12 hex> (an owner notice)`,
	},
);

export const supportMasterSettleRequestSchema = z.strictObject({
	rid: z.string().trim().min(1).max(200),
	thread: masterLedgerThreadSchema,
	messages: z.array(z.uuid()).min(1).max(100),
	answer: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.regex(/^[A-Za-z0-9_-]+$/),
	reason: z.string().trim().min(3).max(REASON_LINE_MAX),
});
export type SupportMasterSettleRequest = z.infer<
	typeof supportMasterSettleRequestSchema
>;

export const supportMasterSettleReopenRequestSchema = z.strictObject({
	reason: z.string().trim().min(3).max(REASON_LINE_MAX),
});
export type SupportMasterSettleReopenRequest = z.infer<
	typeof supportMasterSettleReopenRequestSchema
>;

export const supportMasterSecretLinkRequestSchema =
	supportSecretLinkRequestSchema.extend({
		rid: z.string().trim().min(1).max(200),
		hours: z
			.number()
			.int()
			.min(1)
			.max(SECRET_WRITE_HOURS_CEILING)
			.optional()
			.describe(
				"with presign: how many hours the write address lasts, up to the slot project's policy `secrets.writeMaxHours`; 15 minutes when omitted",
			),
		grant: z
			.string()
			.trim()
			.min(1)
			.max(100)
			.optional()
			.describe(
				"a peer project, by slug, whose master may write this slot once when ready (GET /api/projects/:id/ecosystems lists the peers)",
			),
	});
export type SupportMasterSecretLinkRequest = z.infer<
	typeof supportMasterSecretLinkRequestSchema
>;

export const supportMasterFixRequestSchema = z.strictObject({
	rid: z.string().trim().min(1).max(200),
	thread: supportThreadIdSchema,
	tool: z.string().min(1).max(48),
	args: z
		.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
		.optional(),
	asker: z.string().min(1).max(64),
	message: z.string().min(1).max(64),
	project: supportProjectSlugSchema.optional(),
});
export type SupportMasterFixRequest = z.infer<
	typeof supportMasterFixRequestSchema
>;

export const supportMasterFixAgreeRequestSchema = z.strictObject({
	rid: z.string().trim().min(1).max(200),
	thread: supportThreadIdSchema,
	proposal: z.string().regex(SUPPORT_CONFIRM_CODE_PATTERN),
	message: z.string().min(1).max(64),
	decision: z.enum(["agree", "decline"]).optional(),
});
export type SupportMasterFixAgreeRequest = z.infer<
	typeof supportMasterFixAgreeRequestSchema
>;

/**
 * `PUT /api/projects/:id/support/rooms/:roomId/report-thread` (ISS-1224): names the room's report
 * thread, where a master's post naming no thread and core's room-down line go. `thread` is the
 * first message's id of a thread of that room people already wrote in; any other is refused.
 */
export const supportReportThreadRequestSchema = z.strictObject({
	thread: supportThreadIdSchema,
});
export type SupportReportThreadRequest = z.infer<
	typeof supportReportThreadRequestSchema
>;

/**
 * A question to the owner through the channel (REQ-77 BC-12). It is posted in the thread it names;
 * the owner's next message there, by the id the chat server signed, is the answer: it reaches the
 * asking session, and the issue `record` names, where one is named, as a note.
 */
export const supportAskOwnerRequestSchema = z.strictObject({
	thread: supportThreadIdSchema,
	question: z.string().trim().min(3).max(1500),
	/** An issue of this project the answer is also written on, such as `ISS-12`. */
	record: z
		.string()
		.regex(
			/^ISS-\d{1,9}$/,
			"an issue key of this project, such as ISS-12: an answer is written on an issue only",
		)
		.optional(),
	/**
	 * A Forge question of this project a master asked (ISS-871), by its id: the owner's answer is
	 * recorded as that question's answer, as the owner, which wakes the master who asked.
	 */
	forgeQuestion: z
		.uuid()
		.optional()
		.describe(
			"a master's open Forge question of this project, by id: the owner's answer is recorded on it",
		),
	/**
	 * A case of this project that waits on the owner seat (ISS-1536): put to him once for that wait, and
	 * his reply here is written into the case as his say, as an answer on its page or in his list is.
	 */
	case: z
		.uuid()
		.optional()
		.describe(
			"the case of this project that waits on the owner, by id; required: he is asked only for a case, once for that wait, and his reply is written into it (a call with none is refused SUPPORT_OWNER_CASE_REQUIRED)",
		),
});

/**
 * A parked Forge question handed to a channel agent (ISS-873), answered by it: from the record,
 * citing where (`source`), or with the owner's message in the owner's room that answers it
 * (`message`). A person-owed question the agent was shown, named as `forgeQuestion`, takes the owner's
 * message from any thread (ISS-916). Nothing is posted.
 */
export const supportAnswerQuestionRequestSchema = z.strictObject({
	/** The `question:` thread the question was handed in; with `forgeQuestion`, the owner's message's thread. */
	thread: supportThreadIdSchema,
	forgeQuestion: z
		.uuid()
		.optional()
		.describe(
			"an open Forge question the owner owes, by the id you were shown: his `message` answers it from any thread",
		),
	ask: z
		.uuid()
		.optional()
		.describe(
			"an owner ask put to him in this technical thread, by the id the thread's note showed: his plain `message` here settles it and starts the answer's turn in the asker's thread",
		),
	case: z
		.uuid()
		.optional()
		.describe(
			"a case waiting on his seat, by the id the thread's note showed: his plain `message` here is recorded in it as his say",
		),
	source: z
		.string()
		.trim()
		.min(3)
		.max(500)
		.optional()
		.describe(
			"where in the record the answer is: the feedback item, its attached file, an earlier answer",
		),
	message: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.optional()
		.describe("the id of the owner's message that answers it"),
	option: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.optional()
		.describe("for a choice, the id of the option settled"),
	answer: z
		.string()
		.trim()
		.min(1)
		.max(4000)
		.optional()
		.describe(
			"for a question asked in words, the answer; for a choice with no `option`, the words of `message` verbatim, which pick none of the options",
		),
});
export type SupportAnswerQuestionRequest = z.infer<
	typeof supportAnswerQuestionRequestSchema
>;

/** A person's correction of a member (BC-33): written confirmed. */
export const channelMemberWriteSchema = z.strictObject({
	roles: channelRolesSchema,
	askFor: channelAskForSchema.nullable().optional(),
	address: channelAddressSchema.nullable().optional(),
});
export type ChannelMemberWrite = z.infer<typeof channelMemberWriteSchema>;

/** A rule a person adds on the channel's page. */
export const channelRuleWriteSchema = z.strictObject({
	text: channelRuleTextSchema,
});

/**
 * A common issue a person adds on the channel's page (ISS-1184): a question and its one answer. It
 * names no thread: a person knows the question is asked again without the session having seen it.
 */
export const channelCommonIssueWriteSchema = z.strictObject({
	question: commonIssueQuestionSchema,
	answer: commonIssueAnswerSchema,
});
export type ChannelCommonIssueWrite = z.infer<
	typeof channelCommonIssueWriteSchema
>;

export interface ChannelMemberView {
	username: string;
	roles: ChannelRole[];
	state: ChannelMemberState;
	askFor: string | null;
	/** The confirmed form of address, null while none is held. */
	address: string | null;
	/** Who confirmed it, by name; null while it is inferred. */
	confirmedBy: string | null;
	updatedAt: string;
}

export interface ChannelRuleView {
	id: string;
	/** rule, or a notebook entry: decision or wait (ISS-1834). */
	kind: ChannelNoteKind;
	/** When a decision or a wait is read again; null for a rule. */
	recheck: string | null;
	text: string;
	/** The member whose message it came from; null for a rule a person added in Forge. */
	author: string | null;
	/** The message it is linked to; null for a rule a person added in Forge. */
	message: string | null;
	thread: string | null;
	createdAt: string;
}

export interface ChannelCommonIssueView {
	id: string;
	question: string;
	answer: string;
	/** How many threads it was asked in. */
	threads: number;
	feedbackKey: string | null;
	updatedAt: string;
}

export interface ChannelRouteView {
	route: ChannelRoute;
	/** The members it goes to; empty for Forge, which goes to the Forge master. */
	members: string[];
}

export interface ChannelSummaryView {
	rid: string;
	/** The group's name on the chat server, where a bot can read it. */
	name: string | null;
	members: number;
	rules: number;
	commonIssues: number;
	/** The agent session answering the group now (BC-42), the list's and the page's one read; null when none is live or declared. */
	agent: AgentRoleView | null;
}

/**
 * Where a Forge-placed session is reached now: its session id, which a restart replaces. An agent
 * outside Forge is reached at the address it declared itself (REQ-75 r7 BC-42..BC-44).
 */
export const FORGE_SESSION_ADDRESS_PREFIX = "forge-session:";
export const forgeSessionAddress = (sessionId: string): string =>
	`${FORGE_SESSION_ADDRESS_PREFIX}${sessionId}`;

/**
 * The role a project's channel agent is listed under (REQ-77 BC-14): the one session Forge placed
 * to answer every group its binding names under `agent`.
 */
export const CHANNEL_AGENT_ROLE = "channel agent";

/** The two kinds of agent session a project lists by role (BC-43). */
export const AGENT_ROLE_KINDS = ["master", "channel"] as const;
export type AgentRoleKind = (typeof AGENT_ROLE_KINDS)[number];

/** An agent session as a peer finds it (BC-43, BC-44): its role, its box, and where it is now. */
export interface AgentRoleView {
	kind: AgentRoleKind;
	/** `master`; a Forge channel bot's room kind (`support`, `operations`); an outside agent's own. */
	role: string;
	/** The group a channel agent answers; null for a master. */
	channel: string | null;
	answeredBy: "forge" | "outside";
	/** The box it runs on, by name. */
	box: string | null;
	/** Where it is reached now: `forge-session:<id>` for Forge's own, or what an outside agent declared. */
	address: string;
	/** The terminal it runs in on its box, where the box named one. */
	terminal: string | null;
	/** Since when this address is current. */
	since: string;
}

/** An agent outside Forge declaring itself on the group it answers (BC-42), again on each restart. */
export const channelAgentWriteSchema = z.strictObject({
	role: z.string().trim().min(2).max(80),
	box: z.string().trim().min(1).max(120),
	address: z.string().trim().min(1).max(300),
});
export type ChannelAgentWrite = z.infer<typeof channelAgentWriteSchema>;

export interface ChannelView extends ChannelSummaryView {
	memberRows: ChannelMemberView[];
	ruleRows: ChannelRuleView[];
	commonIssueRows: ChannelCommonIssueView[];
	routes: ChannelRouteView[];
}

/**
 * A channel agent's one result for one firing of a scheduled check (REQ-77 BC-13): `check` is the
 * firing's thread as it was handed (`check:<name>:<date>`, or an owner notice's `check:<name>:<12 hex>`); a finding is posted in the group, none
 * posts nothing.
 */
export const supportCheckResultRequestSchema = z.strictObject({
	check: supportCheckThreadSchema,
	finding: z.string().trim().min(3).max(4000).nullable(),
	/**
	 * A morning reminder only (ISS-1499): a direct message to an owner who is not in the thread the
	 * reminder is posted in, by the chat name the note marked them with, where they read. Core opens the
	 * room and screens the line as every line it posts; one sent to anyone the reminder does not mark
	 * as outside the thread is refused by name, nothing posted.
	 */
	direct: z
		.array(
			z.strictObject({
				to: chatUsernameSchema.describe(
					"the owner's chat name, as the reminder marked them not in this thread",
				),
				text: z
					.string()
					.trim()
					.min(3)
					.max(1500)
					.describe(
						"your words to them, in their language, in the second person: the wait, how long it waited, the recommended option, and its link behind your own words",
					),
			}),
		)
		.min(1)
		.max(10)
		.optional(),
});

/**
 * A git credential an owner-mode channel agent's git or `gh` asks for (ISS-765): the host and the
 * repository path git names, as its credential helper is sent them.
 */
export const supportGitCredentialRequestSchema = z.strictObject({
	host: z.string().trim().min(1).max(255),
	path: z.string().trim().min(1).max(500),
});

/** One duty an outside bot does in a group, which the Forge agent passes before the switch (BC-16). */
export const channelSwitchDutySchema = z.strictObject({
	/** A short key, `owner-mode`, by which a person marks it passed. */
	key: z
		.string()
		.regex(
			/^[a-z0-9][a-z0-9-]{1,39}$/,
			"a duty's key is 2 to 40 lowercase letters, digits and dashes",
		),
	text: z.string().trim().min(3).max(600),
});

/**
 * A group's switch from its outside bot to the project's channel agent (REQ-77 BC-16..BC-19): the
 * outside bot's chat account, which the switch removes from the group; the duties the agent passes
 * first; the switch it waits on (AdminHub after OrbitInternal, BC-18); and whether the owner's word
 * is needed (mail, BC-19). No duties with `ownerWord: true` is the owner's waiver (ISS-945): the
 * owner's word, which only the organization's owner gives, stands in place of the duty list, and is
 * recorded as that, never as a duty passed.
 */
export const channelSwitchPlanSchema = z
	.strictObject({
		outsideBot: z.strictObject({
			/** The outside bot's account id on the chat server, as the server signs its messages. */
			userId: z.string().trim().min(1).max(200),
			username: z.string().trim().min(1).max(120).optional(),
		}),
		duties: z
			.array(channelSwitchDutySchema)
			.max(40)
			.refine(
				(d) => new Set(d.map((x) => x.key)).size === d.length,
				"a duty's key is named once",
			),
		/** Another channel's switch this one waits on until a person marks it proven. */
		after: z.uuid().optional(),
		/** The owner's word is needed before this group switches. */
		ownerWord: z.boolean().optional(),
	})
	.refine((p) => p.duties.length > 0 || p.ownerWord === true, {
		path: ["duties"],
		message:
			"a switch passes at least one duty, or is the owner's waiver: no duties and `ownerWord: true`, the owner's word standing in place of the duty list",
	});
export type ChannelSwitchPlan = z.infer<typeof channelSwitchPlanSchema>;

/** A person passing one duty, naming what they saw the agent do. */
export const channelSwitchPassSchema = z.strictObject({
	evidence: z.string().trim().min(3).max(1000),
});

/** The owner's word, as they gave it. */
export const channelSwitchOwnerWordSchema = z.strictObject({
	words: z.string().trim().min(2).max(600),
});

/** A person marking a switched group as answered as well as its outside bot answered it. */
export const channelSwitchProvenSchema = z.strictObject({
	note: z.string().trim().min(3).max(REASON_NOTE_MAX),
});

/**
 * An operator recording that the outside bot's own process is stopped (ISS-775): where the outside
 * bot answers as the binding's own chat account, the switch removes nobody from the group, and this
 * record is what stands for the stop.
 */
export const channelSwitchOutsideStoppedSchema = z.strictObject({
	note: z.string().trim().min(3).max(REASON_NOTE_MAX),
});

export interface ChannelSwitchDutyView {
	key: string;
	text: string;
	passedBy: string | null;
	passedAt: string | null;
	evidence: string | null;
}

/** What still stands between a group and its switch; empty once it may switch. */
export type ChannelSwitchOpen =
	| { kind: "duty"; key: string }
	| { kind: "after"; switchId: string; rid: string }
	| { kind: "owner_word" }
	| { kind: "outside_running" };

export interface ChannelSwitchView {
	id: string;
	projectId: string;
	rid: string;
	outsideBot: { userId: string; username: string | null };
	/** The outside bot answers as the binding's own chat account: the switch removes nobody. */
	outsideIsSelf: boolean;
	/** The operator's record that the outside bot's process is stopped. */
	outsideStopped: { note: string; by: string; at: string } | null;
	duties: ChannelSwitchDutyView[];
	after: string | null;
	ownerWordNeeded: boolean;
	ownerWord: { words: string; by: string; at: string } | null;
	/** No duty list: the owner's word stands in its place (ISS-945), recorded as a waiver, never a duty passed. */
	waiver: boolean;
	open: ChannelSwitchOpen[];
	switchedAt: string | null;
	provenAt: string | null;
	provenNote: string | null;
}

export const ROOM_SETUP_SHAPE =
	"{ name | rid, people: [<chat username>, ...], readers: users | team, connectionId? }";

export const roomSetupRequestShape = {
	name: z
		.string()
		.regex(
			/^[A-Za-z0-9._-]{1,80}$/,
			"a group name is 1 to 80 letters, digits, `.`, `_` or `-`, with no space",
		)
		.optional(),
	rid: z.string().min(1).max(200).optional(),
	people: z.array(chatUsernameSchema).min(1).max(20),
	readers: z.enum(SUPPORT_READERS),
	connectionId: z.uuid().optional(),
};

export const roomSetupRequestSchema = z
	.strictObject(roomSetupRequestShape)
	.refine((r) => (r.name === undefined) !== (r.rid === undefined), {
		message:
			"name the group to create (`name`), or the group to finish (`rid`), exactly one",
		path: ["name"],
	});
export type RoomSetupRequest = z.infer<typeof roomSetupRequestSchema>;
