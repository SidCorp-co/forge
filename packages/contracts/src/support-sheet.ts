// A Google Sheet a person links in a room, read by the room's agent (ISS-1575; owner 2026-12-04: "Babo
// must be able to read Google Sheets; we have a service account"). On 2026-12-04 in SidCRM's room a
// member linked the Feedback CRM sheet and asked to have it read; the agent answered that it could not
// open it and asked her to paste each row into the chat, because dev had deleted the Sheets integration
// (ISS-211). Read-only: the act holds no write, and the service account's own scope cannot write.

import { z } from "zod";
import { GOOGLE_SHEET_ROWS } from "./integrations.js";
import { supportThreadIdSchema } from "./support.js";

/** `sheet`: the rows of one tab and range of a Google Sheet a person linked, read through the project's Google binding. */
export const supportSheetRequestSchema = z.strictObject({
	thread: supportThreadIdSchema.describe(
		"the thread the sheet was linked in, as you were handed it",
	),
	link: z
		.string()
		.min(1)
		.max(2000)
		.optional()
		.describe(
			"the Sheets link exactly as it was posted: it names the spreadsheet and, with a #gid, the tab; omit it for the project's default sheet",
		),
	spreadsheetId: z
		.string()
		.min(1)
		.max(200)
		.optional()
		.describe(
			"the spreadsheet id (the segment between /d/ and /edit), where you hold it without the link",
		),
	tab: z
		.string()
		.min(1)
		.max(200)
		.optional()
		.describe("one tab by its name; the link's own tab when omitted"),
	range: z
		.string()
		.min(1)
		.max(500)
		.optional()
		.describe("A1 notation, e.g. Sheet1!A1:D50, instead of a whole tab"),
	rows: z
		.number()
		.int()
		.min(1)
		.max(GOOGLE_SHEET_ROWS.max)
		.optional()
		.describe(
			`how many rows to read, ${GOOGLE_SHEET_ROWS.default} when omitted and at most ${GOOGLE_SHEET_ROWS.max}`,
		),
});
export type SupportSheetRequest = z.infer<typeof supportSheetRequestSchema>;

export const SUPPORT_SHEET_SHAPE =
	"{ thread, link?, spreadsheetId?, tab?, range?, rows? }";
