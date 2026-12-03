// The standing read for an agent (REQ-48 BC-8): the same rows the route answers, so the chat, the
// steward and every screen read one standing.

import { z } from 'zod';
import { type ContextScopedMcpToolFactory, zodToMcpSchema } from '../lib/tool.js';
import { onArg } from '../permissions/index.js';
import { pendingConditionsOf } from './pending-conditions.js';
import { openStandings } from './read.js';

const input = z.strictObject({
  projectId: z.uuid(),
  stuckOnly: z.boolean().optional(),
});

export const forgeStandingTool: ContextScopedMcpToolFactory = () => ({
  name: 'forge_standing',
  reach: 'project',
  route: '/api/projects',
  grant: 'projects:read',
  permission: onArg('project.read'),
  description:
    'Where every open requirement, feedback item and issue of the project stands, stuck first: its group, whom it waits on for what (waitingOn), since when (since), when that falls due (dueAt), whether it is stuck and why in one sentence (stuck: code no_owner, nobody_serves, draft_carrier, blocked or overdue, with reason and the issue it came via), the issue it was carried from (carriedBy), the basis a steward note is checked against, and its current steward note; and `pendingConditions`, every decision still holding an open issue on a condition, with its record id and `since`, until its author, a project admin or the judge settles it. Pass stuckOnly for the stuck rows alone. Quote stuck.reason as written.',
  inputSchema: zodToMcpSchema(input),
  handler: async (args) => {
    const { projectId, stuckOnly } = input.parse(args);
    const standings = await openStandings(projectId);
    return {
      standings: stuckOnly ? standings.filter((s) => s.stuck !== null) : standings,
      pendingConditions: await pendingConditionsOf(standings),
    };
  },
});
