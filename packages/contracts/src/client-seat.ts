// A client seat (REQ-123) is its own membership, never a role: only its doors admit the holder.

import { z } from "zod";
import { REASON_NOTE_MAX } from "./comments.js";
import type { RefusalStatuses } from "./refusal.js";

export const CLIENT_REQUEST_STATUSES = [
	"received",
	"in_progress",
	"testing",
	"live",
	"answered",
	"declined",
] as const;
export type ClientRequestStatus = (typeof CLIENT_REQUEST_STATUSES)[number];

export interface ClientRequest {
	id: string;
	title: string;
	status: ClientRequestStatus;
	expectedAt: string | null;
	latestAt: string | null;
	liveAt: string | null;
	answer: string | null;
}

export interface ClientQuestion {
	id: string;
	round: number;
	prompt: string;
	request: string;
}

export interface ClientTest {
	id: string;
	title: string;
}

export interface ClientNews {
	name: string | null;
	releasedAt: string | null;
	lines: string[];
}

export interface ClientSeatProject {
	slug: string;
	name: string;
}

export interface ClientSeatProjects {
	projects: ClientSeatProject[];
}

export interface ClientHome {
	project: ClientSeatProject;
	waiting: { questions: ClientQuestion[]; tests: ClientTest[] };
	requests: ClientRequest[];
	news: ClientNews[];
}

export const clientSettleRequestSchema = z.discriminatedUnion("verdict", [
	z.strictObject({ verdict: z.literal("works") }),
	z.strictObject({
		verdict: z.literal("not_yet"),
		note: z.string().trim().min(1).max(REASON_NOTE_MAX),
	}),
]);
export type ClientSettleRequest = z.infer<typeof clientSettleRequestSchema>;

export const clientAnswerRequestSchema = z.strictObject({
	round: z.number().int().min(1),
	text: z.string().trim().min(1).max(4000),
});
export type ClientAnswerRequest = z.infer<typeof clientAnswerRequestSchema>;

export const clientSeatGrantSchema = z.strictObject({
	email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
});

export interface ClientSeatHolder {
	userId: string;
	email: string;
	createdAt: string;
}

export interface ClientSeatHolders {
	seats: ClientSeatHolder[];
}

const CLIENT_SEAT_REFUSAL_CODES = [
	"CLIENT_SEAT_REQUIRED",
	"CLIENT_SEAT_ACCOUNT_UNKNOWN",
	"CLIENT_SEAT_IS_MEMBER",
	"CLIENT_SEAT_NOT_FOUND",
	"CLIENT_SEAT_ITEM_UNKNOWN",
	"CLIENT_SEAT_REFUSED",
] as const;
export type ClientSeatRefusalCode = (typeof CLIENT_SEAT_REFUSAL_CODES)[number];
export const CLIENT_SEAT_REFUSAL_STATUSES = {
	CLIENT_SEAT_REQUIRED: 403,
	CLIENT_SEAT_ACCOUNT_UNKNOWN: 404,
	CLIENT_SEAT_IS_MEMBER: 409,
	CLIENT_SEAT_NOT_FOUND: 404,
	CLIENT_SEAT_ITEM_UNKNOWN: 404,
} as const satisfies RefusalStatuses<ClientSeatRefusalCode>;
