// What a room reaches (REQ-75 BC-20, ISS-1243 item 11): every room agent, a support group's, a channel
// agent's and an operations room's of either scope, reaches every project of its home project's
// organization, its home first, routing by the turn's signals rather than by a list wired per room.
// A channel agent's `agent.projects` (ISS-874) is a hint read next after its home, never a fence: it
// still says which checkouts the agent's box mounts and where a product's other halves post. A
// project outside the organization, or an issue under no prefix of it, is refused by name, never
// searched for.

import { visiblePeerProjects } from '../ecosystem/index.js';
import { findBindingWithConnectionById } from '../integrations/index.js';
import type { RocketChatBindingConfig } from '../integrations/rocketchat/index.js';
import { listIssues } from '../issues/index.js';
import { orgSiblingProjects } from '../projects/index.js';
import { readersOf } from './grants.js';
import { homeOnly } from './master-voice.js';
import { no, type Outcome } from './outcome.js';
import type { RoomRow } from './store.js';

export interface ScopedProject {
  id: string;
  slug: string;
  name: string;
  issuePrefix: string | null;
}

/** What a room reaches, and the slugs its binding names that no project of the organization holds now. */
interface Reach {
  projects: ScopedProject[];
  unknown: string[];
}

/** The sibling slugs a voiced binding names in `masterVoice.projects`, as it holds them now; none in a room kept to its home. */
export async function agentProjectSlugs(
  room: Pick<RoomRow, 'bindingId'> & Partial<Pick<RoomRow, 'kind' | 'scope'>>,
) {
  if (homeOnly(room)) return [];
  const pair = await findBindingWithConnectionById(room.bindingId);
  return (
    ((pair?.binding.config ?? null) as RocketChatBindingConfig | null)?.masterVoice?.projects ?? []
  );
}

async function reachOf(room: RoomRow): Promise<Reach> {
  const siblings = await orgSiblingProjects(room.projectId);
  const home = siblings.find((p) => p.id === room.projectId);
  if (!home) throw new Error(`support: room ${room.id}'s home project is gone`);
  // the projects a channel agent's binding names come right after its home, as hints (ISS-1243)
  const named = await agentProjectSlugs(room);
  const hinted = named.flatMap((slug) =>
    siblings.filter((p) => p.slug === slug && p.id !== home.id),
  );
  const rest = siblings.filter((p) => p.id !== home.id && !hinted.includes(p));
  return {
    projects: [home, ...hinted, ...rest],
    unknown: named.filter((slug) => !siblings.some((p) => p.slug === slug)),
  };
}

/** The projects the room reaches, its home first. Throws when the home project is gone. */
export async function projectsInScope(room: RoomRow): Promise<ScopedProject[]> {
  return (await reachOf(room)).projects;
}

const scopeLine = (reach: Reach) => {
  const slugs = reach.projects.map((p) => p.slug).join(', ');
  const gone = reach.unknown.length
    ? `; its binding also names ${reach.unknown.join(', ')}, which no project of this organization is now`
    : '';
  return `this room reaches every project of its organization (${slugs})${gone}`;
};

/** The project `slug` names, when the room reaches it. */
export async function projectInScope(
  room: RoomRow,
  slug: string,
  path = '/project',
): Promise<Outcome<ScopedProject>> {
  const reach = await reachOf(room);
  const project = reach.projects.find(
    (p) => p.slug === slug.trim().toLowerCase() || p.slug === slug,
  );
  if (project) return { ok: true, value: project };
  return no(
    'OPS_OUT_OF_SCOPE',
    path,
    `project ${slug} is no project of this room's organization: ${scopeLine(reach)}. Name one of them.`,
  );
}

/** The project a session's act names, its home project where it names none (ISS-874). */
export async function namedProject(
  room: RoomRow,
  slug: string | undefined,
  path = '/project',
): Promise<Outcome<ScopedProject>> {
  if (slug !== undefined) return projectInScope(room, slug, path);
  const home = (await reachOf(room)).projects[0];
  if (!home) throw new Error(`support: room ${room.id}'s home project is gone`);
  return { ok: true, value: home };
}

/** The one project of the room's reach whose issue prefix `key` carries, or why there is none. */
export async function projectOfKey(
  room: RoomRow,
  key: string,
  slug: string | undefined,
  prefer: readonly string[] = [],
): Promise<Outcome<ScopedProject>> {
  if (slug) return projectInScope(room, slug);
  const prefix = key.split('-')[0]?.toUpperCase() ?? '';
  const reach = await reachOf(room);
  // a project with no prefix of its own numbers its issues ISS-n, as every read names them (`keyOf`)
  const matching = reach.projects.filter((p) => (p.issuePrefix ?? 'ISS').toUpperCase() === prefix);
  if (matching.length === 1 && matching[0]) return { ok: true, value: matching[0] };
  if (matching.length > 1) {
    // a prefix several projects share is told apart by which of them holds this number (ISS-2016)
    const holding: ScopedProject[] = [];
    for (const p of matching) {
      const listed = await listIssues(
        p.id,
        { key },
        { sort: 'updatedAt:desc', limit: 1, offset: 0 },
      );
      if (listed.ok && listed.rows.length > 0) holding.push(p);
    }
    if (holding.length === 1 && holding[0]) return { ok: true, value: holding[0] };
    const ofThread = holding.filter((p) => prefer.includes(p.id));
    if (ofThread.length === 1 && ofThread[0]) return { ok: true, value: ofThread[0] };
    const candidates = (holding.length > 1 ? holding : matching).map((p) => p.slug).join(', ');
    return no(
      'OPS_OUT_OF_SCOPE',
      '/project',
      holding.length > 1
        ? `${key} is held by ${candidates}; send \`project\` with one of those slugs`
        : `${key}'s prefix ${prefix} is shared by ${candidates} and none of them holds ${key}; check the number, or send \`project\` with the slug you mean`,
    );
  }
  return no(
    'OPS_OUT_OF_SCOPE',
    '/issue',
    `no project in this room's reach numbers its issues ${prefix}-n: ${scopeLine(reach)}`,
  );
}

/** A project a room READS: one of its organization's, or an ecosystem peer of its home (`peer`), never one it may write. */
export interface ReadableProject extends ScopedProject {
  peer: boolean;
}

/** The ecosystem peers of the room's home project that no organization sibling already is (ISS-1786). */
export async function peerProjectsOf(room: RoomRow): Promise<ScopedProject[]> {
  const siblings = new Set((await orgSiblingProjects(room.projectId)).map((p) => p.id));
  return (await visiblePeerProjects(room.projectId)).filter((p) => !siblings.has(p.id));
}

/** A peer's read is refused in a room outsiders read: an outsider's message must not steer the agent into relaying a peer's internals. */
export async function peerReadRoomRefusal(
  room: RoomRow,
  what: string,
): Promise<Outcome<never> | null> {
  if ((await readersOf(room)) === 'team') return null;
  return no(
    'SUPPORT_PEER_READ_ROOM_HAS_OUTSIDERS',
    '/project',
    `${what} belongs to another project of this room's ecosystem, which only a team-only room reads, and this room is read by outsiders, so nothing was read. Ask in the team's own room.`,
  );
}

/**
 * The project `slug` names for a READ: an organization project as `projectInScope` has it, else an
 * ecosystem peer of the room's home, read in a team-only room alone (ISS-1786). A project of neither is
 * refused by name, as it is everywhere else.
 */
export async function readableProject(
  room: RoomRow,
  slug: string,
  path = '/project',
): Promise<Outcome<ReadableProject>> {
  const own = await projectInScope(room, slug, path);
  if (own.ok) return { ok: true, value: { ...own.value, peer: false } };
  const peer = (await peerProjectsOf(room)).find(
    (p) => p.slug === slug.trim().toLowerCase() || p.slug === slug,
  );
  if (!peer) {
    const [refusal] = own.ok ? [] : own.refusals;
    return no(
      'OPS_OUT_OF_SCOPE',
      path,
      `${refusal?.detail ?? `project ${slug} is out of scope`} It is no ecosystem peer of this room's home project either, so it is not read.`,
    );
  }
  const closed = await peerReadRoomRefusal(room, `project ${peer.slug}`);
  if (closed) return closed;
  return { ok: true, value: { ...peer, peer: true } };
}
