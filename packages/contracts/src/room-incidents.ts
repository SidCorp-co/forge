// A room incident (REQ-138): read off a room's record by a script, told to its owners, ended by the owner's word.

import { z } from "zod";
import type { RefusalStatuses } from "./refusal.js";

export const ROOM_INCIDENT_SIGNALS = [
	"answer_already_given",
	"complaint",
	"question_repeated",
] as const;
export type RoomIncidentSignal = (typeof ROOM_INCIDENT_SIGNALS)[number];

export const ROOM_INCIDENT_PAUSES: RoomIncidentSignal = "complaint";

export const ROOM_INCIDENT_STATES = ["standing", "resumed"] as const;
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
	quotes: RoomIncidentLine[];
	agentPosts: RoomIncidentLine[];
	postsAnyway: RoomIncidentLine[];
	threadLink: string | null;
	ownersTold: string[];
	toldInChatAt: string | null;
	word: {
		text: string;
		by: string;
		messageId: string | null;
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
	'{ word, message? }, `word` the owner\'s own words and `message` the id of the chat message he said them in';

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
}

export const ROOM_INCIDENT_REFUSAL_CODES = [
	"ROOM_INCIDENT_UNKNOWN",
	"ROOM_INCIDENT_RESUMED",
	"ROOM_INCIDENT_WORD_NOT_OWNERS",
	"ROOM_INCIDENT_WORD_UNCITED",
	"ROOM_INCIDENT_ROOM_UNKNOWN",
	"ROOM_INCIDENT_REPLAY_WINDOW",
] as const;
export type RoomIncidentRefusalCode =
	(typeof ROOM_INCIDENT_REFUSAL_CODES)[number];

export const ROOM_INCIDENT_REFUSAL_STATUSES = {
	ROOM_INCIDENT_UNKNOWN: 404,
	ROOM_INCIDENT_RESUMED: 409,
	ROOM_INCIDENT_WORD_NOT_OWNERS: 403,
	ROOM_INCIDENT_ROOM_UNKNOWN: 404,
} as const satisfies RefusalStatuses<RoomIncidentRefusalCode>;
