import { guideRef } from '../../guides/index.js';
import { taughtBody } from '../../knowledge/index.js';
import { issueDoorsText } from './issue-doors.js';

/** The rules a drive run is handed, taught (REQ-140 BC-1): the project's own text first, else the platform's. */
export const driveRulesText = (projectId?: string): Promise<string> =>
  taughtBody(
    'prompt-drive-rules',
    { issueDoors: issueDoorsText({ besideTable: false }), issueFlowGuide: guideRef('issue-flow') },
    projectId,
  );

/**
 * How a run reaches Forge (ISS-1251): reads are no doors and carry no card, so the shared head, reads
 * and MCP tail are named here, and every act is a door whose card the run's map names by situation.
 */
async function toolReferenceText(slug: string, projectId?: string): Promise<string> {
  const [reachingForge, readsAndCards, mcpTail] = await Promise.all([
    taughtBody('prompt-reaching-forge', {}, projectId),
    taughtBody('prompt-reads-and-cards', {}, projectId),
    taughtBody('prompt-mcp-tail', {}, projectId),
  ]);
  return taughtBody(slug, { reachingForge, readsAndCards, mcpTail }, projectId);
}

export const driveToolReferenceText = (projectId?: string): Promise<string> =>
  toolReferenceText('prompt-tool-reference-drive', projectId);

export const stepToolReferenceText = (projectId?: string): Promise<string> =>
  toolReferenceText('prompt-tool-reference-step', projectId);
