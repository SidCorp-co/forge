import { readConfigChangeRows } from './store.js';

/** A reasoned change of the project document, as the history reads it. */
export interface ConfigChangeView {
  at: string;
  configRevision: number;
  actorUserId: string | null;
  paths: string[];
  reason: string;
}

/** The project document's reasoned changes, newest first: who, which settings and the words they rested on. */
export async function readConfigChanges(
  projectId: string,
  limit = 50,
): Promise<ConfigChangeView[]> {
  const rows = await readConfigChangeRows(projectId, limit);
  return rows.map((r) => ({
    at: r.createdAt.toISOString(),
    configRevision: r.configRevision,
    actorUserId: r.actorUserId,
    paths: r.paths,
    reason: r.reason,
  }));
}

/** The reason a document write rests on and the places of the settings it changes. */
export interface ConfigChangeRecord {
  reason: string;
  paths: readonly string[];
}
