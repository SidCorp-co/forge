import { inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects } from '../db/schema-projects.js';
import { loadGraph } from './graph.js';
import { activeEcosystemIdsOf } from './membership-store.js';
import { visibleMembers } from './party.js';

export interface PeerProject {
  id: string;
  slug: string;
  name: string;
  issuePrefix: string | null;
}

// the projects `projectId` shares an active ecosystem with and the ecosystem's visibility shows it (never more than `peer-read.ts:ecosystemPeers` shows): what a room agent may READ of a peer (ISS-1786)
export async function visiblePeerProjects(projectId: string): Promise<PeerProject[]> {
  const ecosystemIds = (await activeEcosystemIdsOf(db, [projectId])).map((m) => m.ecosystemId);
  if (ecosystemIds.length === 0) return [];
  const graph = await loadGraph(ecosystemIds);
  const ids = new Set<string>();
  for (const e of ecosystemIds) {
    for (const id of visibleMembers(graph, new Set([projectId]), e))
      if (id !== projectId) ids.add(id);
  }
  if (ids.size === 0) return [];
  return db
    .select({
      id: projects.id,
      slug: projects.slug,
      name: projects.name,
      issuePrefix: projects.issuePrefix,
    })
    .from(projects)
    .where(inArray(projects.id, [...ids]));
}
