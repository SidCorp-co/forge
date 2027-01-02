// What a cleanup run left when it ended without its report, said to the master's next pass as the
// next cleanup brief says it (ISS-2284 c70, FB-1480), until a report covers it: its own, late, or a
// later run's, whose brief named it.

import { readCleanupWindow, unreportedRunBefore } from '../schedules/index.js';
import { unreportedWords } from './rules.js';

export async function cleanupLeftOwed(
  projectId: string,
): Promise<Array<{ runId: string; said: string }>> {
  const run = await unreportedRunBefore(projectId, '');
  if (!run) return [];
  const last = (await readCleanupWindow(projectId))?.lastRun;
  if (last && last.id !== run.id && last.reported) return [];
  return [{ runId: run.id, said: unreportedWords(projectId, run) }];
}
