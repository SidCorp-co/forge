// A room incident (REQ-138): recorded by the agent that read the room, told to its owners. It puts its thread in careful mode and
// stops nothing: an explicit stop said in that thread is the only pause, and the same people's word ends it (ISS-2138).

import { z } from "zod";
import type { RefusalStatuses } from "./refusal.js";

export const ROOM_INCIDENT_SIGNALS = [
	"answer_already_given",
	"complaint",
	"question_repeated",
] as const;
export type RoomIncidentSignal = (typeof ROOM_INCIDENT_SIGNALS)[number];

export const ROOM_INCIDENT_CAREFUL: RoomIncidentSignal = "complaint";

/** settled: the master recorded, with its reason, that the incident is not about the agent (ISS-2283 c137). */
export const ROOM_INCIDENT_STATES = ["standing", "resumed", "settled"] as const;
export type RoomIncidentState = (typeof ROOM_INCIDENT_STATES)[number];

export interface RoomIncidentLine {
	messageId: string | null;
	thread: string;
	author: string | null;
	text: string;
	at: string;
}

export interface RoomIncidentView {
	id: string;
	rid: string;
	thread: string;
	bindingId: string;
	signal: RoomIncidentSignal;
	state: RoomIncidentState;
	pauses: boolean;
	careful: boolean;
	stop: {
		by: string | null;
		messageId: string;
		text: string | null;
		at: string;
	} | null;
	quotes: RoomIncidentLine[];
	agentPosts: RoomIncidentLine[];
	postsAnyway: RoomIncidentLine[];
	threadLink: string | null;
	ownersTold: string[];
	toldInChatAt: string | null;
	word: {
		text: string;
		/** The Forge account of whoever said it; null where the person has no linked account (a complaint's author). */
		by: string | null;
		messageId: string | null;
		at: string;
	} | null;
	/** The master's record that the incident is not about the agent, and why; an explicit stop said after it stands again. */
	settled: {
		reason: string;
		by: string | null;
		at: string;
	} | null;
	createdAt: string;
}

export const ROOM_INCIDENT_WORD_MAX = 1_000;
export const roomIncidentWordSchema = z.strictObject({
	word: z.string().trim().min(1).max(ROOM_INCIDENT_WORD_MAX),
	message: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.optional()
		.describe(
			"the chat message the owner said it in; an agent's credential always names one",
		),
});
export type RoomIncidentWord = z.infer<typeof roomIncidentWordSchema>;
export const ROOM_INCIDENT_WORD_SHAPE =
	"{ word, message? }, `word` the owner's own words and `message` the id of the chat message he said them in";

export const roomIncidentStopSchema = z.strictObject({
	message: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.describe(
			"the chat message, in the incident's thread, in which a binding or org owner or the author of a quoted complaint said stop",
		),
	word: z
		.string()
		.trim()
		.min(1)
		.max(ROOM_INCIDENT_WORD_MAX)
		.optional()
		.describe("their stop as they wrote it"),
});
export type RoomIncidentStop = z.infer<typeof roomIncidentStopSchema>;
export const ROOM_INCIDENT_STOP_SHAPE =
	"{ message, word? }, `message` the id of the chat message in the incident's thread in which they said stop";

export const roomIncidentSettleSchema = z.strictObject({
	reason: z
		.string()
		.trim()
		.min(1)
		.max(ROOM_INCIDENT_WORD_MAX)
		.describe(
			"why the incident is not about the agent, as read from the thread: e.g. the quotes are people talking to each other and the agent posted nothing there",
		),
});
export type RoomIncidentSettle = z.infer<typeof roomIncidentSettleSchema>;
export const ROOM_INCIDENT_SETTLE_SHAPE =
	"{ reason }, `reason` why the incident is not about the agent, as read from its thread";

export const ROOM_INCIDENT_RECORD_MESSAGES_MAX = 6;
export const roomIncidentRecordSchema = z.strictObject({
	rid: z.string().trim().min(1).max(200),
	signal: z
		.enum(ROOM_INCIDENT_SIGNALS)
		.describe(
			"what the agent judged: complaint and answer_already_given name one message of a person; question_repeated names the agent's own posts that ask the same thing",
		),
	messages: z
		.array(z.string().trim().min(1).max(200))
		.min(1)
		.max(ROOM_INCIDENT_RECORD_MESSAGES_MAX)
		.describe(
			"chat message ids of this room: one of a person's for complaint and answer_already_given; the agent's first ask then each repeat of it, oldest first, for question_repeated",
		),
});
export type RoomIncidentRecord = z.infer<typeof roomIncidentRecordSchema>;
export const ROOM_INCIDENT_RECORD_SHAPE =
	"{ rid, signal, messages[] }, `messages` chat message ids: one of a person's for complaint and answer_already_given, the agent's first ask and each repeat of it for question_repeated";

export const roomIncidentReplaySchema = z.strictObject({
	rid: z.string().trim().min(1).max(200),
	from: z.iso.datetime({ offset: true }),
	to: z.iso.datetime({ offset: true }),
});

export const ROOM_INCIDENT_REPLAY_DAYS = 14;

export interface RoomIncidentReplayHit {
	signal: RoomIncidentSignal;
	at: string;
	thread: string;
	quotes: RoomIncidentLine[];
}

export interface RoomIncidentReplay {
	rid: string;
	from: string;
	to: string;
	read: { members: number; agent: number };
	hits: RoomIncidentReplayHit[];
	lines: RoomIncidentReplayLine[];
}

export interface RoomIncidentReplayLine extends RoomIncidentLine {
	who: "member" | "agent";
}

export const ROOM_INCIDENT_REFUSAL_CODES = [
	"ROOM_INCIDENT_UNKNOWN",
	"ROOM_INCIDENT_RESUMED",
	"ROOM_INCIDENT_WORD_NOT_OWNERS",
	"ROOM_INCIDENT_WORD_UNCITED",
	"ROOM_INCIDENT_STOP_WRONG_THREAD",
	"ROOM_INCIDENT_ROOM_UNKNOWN",
	"ROOM_INCIDENT_REPLAY_WINDOW",
	"ROOM_INCIDENT_MESSAGE_UNKNOWN",
	"ROOM_INCIDENT_MESSAGE_WRONG_WRITER",
	"ROOM_INCIDENT_REPEAT_NEEDS_TWO",
	"ROOM_INCIDENT_SETTLED",
	"ROOM_INCIDENT_STOPPED",
] as const;
export type RoomIncidentRefusalCode =
	(typeof ROOM_INCIDENT_REFUSAL_CODES)[number];

export const ROOM_INCIDENT_REFUSAL_STATUSES = {
	ROOM_INCIDENT_UNKNOWN: 404,
	ROOM_INCIDENT_RESUMED: 409,
	ROOM_INCIDENT_WORD_NOT_OWNERS: 403,
	ROOM_INCIDENT_STOP_WRONG_THREAD: 409,
	ROOM_INCIDENT_ROOM_UNKNOWN: 404,
	ROOM_INCIDENT_MESSAGE_UNKNOWN: 404,
	ROOM_INCIDENT_SETTLED: 409,
	ROOM_INCIDENT_STOPPED: 409,
} as const satisfies RefusalStatuses<RoomIncidentRefusalCode>;
