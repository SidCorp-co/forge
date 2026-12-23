// A room agent's typed read of its project's own production store (ISS-1847; owner ruling 2026-12-23): the
// AdminHub room's agent read a site's status through a shell that went off on 12-21, and on 12-23 told
// a member the project has no production read path. The act orders one read of the closed list
// (`server-data-reads.ts`) through Forge servers, never SQL and never a write.

import { z } from "zod";
import {
	SERVER_DATA_READS,
	serverDataReadFields,
} from "./server-data-reads.js";
import { supportProjectSlugSchema, supportThreadIdSchema } from "./support.js";

export const supportDataReadRequestSchema = z.strictObject({
	thread: supportThreadIdSchema,
	...serverDataReadFields,
	project: supportProjectSlugSchema
		.optional()
		.describe(
			"the project to read, by slug, one whose room you answer; your home project when omitted",
		),
});
export type SupportDataReadRequest = z.infer<
	typeof supportDataReadRequestSchema
>;

export const SUPPORT_DATA_READ_SHAPE = `{ thread, read: ${SERVER_DATA_READS.join(" | ")}, site?, state?: open | all, limit?, service?, project? }`;
