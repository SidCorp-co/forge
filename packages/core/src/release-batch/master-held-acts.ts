import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { innermostAct, waitNamesMaster } from '../lib/master-wait.js';
import { releaseRunsByVersion } from '../pipeline/index.js';
import { readDraftHold } from './draft-hold.js';
import type { ReleaseActOwed } from './master-owed-acts.js';
import { listReleasesInPlay } from './release-list-read.js';
import { readReleaseStanding } from './release-standing.js';

const HELD_RULE = 'releases.rule.heldByDecision';

export interface ReleaseActHeld extends ReleaseActOwed {
  condition: string;
}

async function anyConditionHold(projectId: string): Promise<boolean> {
  const [row] = (await db.execute(sql`
    SELECT EXISTS (SELECT 1 FROM pipeline_runs WHERE project_id = ${projectId}
                     AND metadata #>> '{standing,hold,condition}' IS NOT NULL)
        OR EXISTS (SELECT 1 FROM release_draft_holds WHERE project_id = ${projectId}
                     AND lifted_at IS NULL AND condition IS NOT NULL) AS held
  `)) as unknown as Array<{ held: boolean }>;
  return row?.held === true;
}

/** FB-1661: each release act the master's hold keeps off its line while a condition stands, so its read can lapse it. */
export async function releaseActsHeld(projectId: string): Promise<ReleaseActHeld[]> {
  if (!(await anyConditionHold(projectId))) return [];
  const { releases } = await listReleasesInPlay(projectId, null);
  const held = releases.filter(
    (r) => waitNamesMaster(r.waitingOn) && r.waitingOn.says.rule.key === HELD_RULE,
  );
  const read = await Promise.all(
    held.map(async (r): Promise<ReleaseActHeld[]> => {
      const hold =
        r.state === 'draft'
          ? (await readDraftHold(projectId, []))?.hold
          : readReleaseStanding((await releaseRunsByVersion(projectId, r.version))[0]?.metadata)
              .hold;
      if (!hold?.condition || hold.until) return [];
      const key = innermostAct(r.waitingOn.says.act).key;
      return [{ version: r.version, key, act: r.waitingOn.act, condition: hold.condition }];
    }),
  );
  return read.flat();
}
