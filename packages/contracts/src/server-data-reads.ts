// The closed list of typed reads of a project's own production store, never a shell or SQL (ISS-1847).

import { z } from "zod";

export const SERVER_DATA_READS = [
	"site_status",
	"site_orders",
	"system_alerts",
] as const;
export type ServerDataRead = (typeof SERVER_DATA_READS)[number];

export const SERVER_DATA_READ_LIMITS = {
	rows: 20,
	defaultRows: 10,
	site: 100,
} as const;

export const SERVER_DATA_READ_TAKES: Record<ServerDataRead, string> = {
	site_status:
		"site: the site's id, or part of its name; answers each match's id, name, platform, Live or Suspended, active or not, last change",
	site_orders:
		"site: the site's id (site_status answers it); answers its newest orders' ids, reference, status and dates, no customer and no amount",
	system_alerts:
		"state?: open (default) or all, site?: a site's id; answers each alert's code, title, severity, subject, count, first and last seen, resolved",
};

export const serverDataReadFields = {
	read: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.describe(
			SERVER_DATA_READS.map((r) => `${r} (${SERVER_DATA_READ_TAKES[r]})`).join(
				"; ",
			),
		),
	site: z.string().trim().min(1).max(SERVER_DATA_READ_LIMITS.site).optional(),
	state: z.enum(["open", "all"]).optional(),
	limit: z
		.number()
		.int()
		.min(1)
		.max(SERVER_DATA_READ_LIMITS.rows)
		.optional()
		.describe(`rows, ${SERVER_DATA_READ_LIMITS.defaultRows} when left out`),
	service: z
		.string()
		.trim()
		.min(1)
		.max(60)
		.optional()
		.describe(
			"which of the project's services to read, needed when it has several; a refusal lists them",
		),
};

export const serverDataReadRequestSchema = z.strictObject({
	...serverDataReadFields,
	server: z.string().trim().min(1).max(60).optional(),
});
export type ServerDataReadRequest = z.infer<typeof serverDataReadRequestSchema>;
export const SERVER_DATA_READ_SHAPE = `{ read: ${SERVER_DATA_READS.join(" | ")}, site? (site_status: id or part of the name; site_orders: id; system_alerts: id), state?: open | all (system_alerts), limit?: 1 to ${SERVER_DATA_READ_LIMITS.rows}, service?: needed when the project has several, server? }; no SQL and no other field`;

export type ServerDataReadView = {
	commandId: string;
	read: ServerDataRead;
	server: string;
	service: string;
	state:
		| "waiting_approval"
		| "approved"
		| "rejected"
		| "running"
		| "succeeded"
		| "failed";
	result: string | null;
	finishedAt: string | null;
};
export type ServerDataReadResponse = { data: ServerDataReadView };
