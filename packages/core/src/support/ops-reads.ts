// An operations room's reads (REQ-75 BC-20), and a channel agent's over the projects it follows
// (ISS-844, ISS-874): each runs as the room, over the projects its scope reaches (`ops-scope.ts`),
// and reads only what the room's members may already see there. A parked issue carries what it
// waits on and from whom (`ops-waiting.ts`, ISS-877). A release not yet shipped carries what holds
// it (`ops-release-holds.ts`, ISS-1009).

import type { IssueStatus } from '@forge/contracts/issue-machine';
import { requirementKey } from '@forge/contracts/requirements';
import { recentIssueNotes } from '../comments/index.js';
import { projectHasLiveMaster, projectRunnerBuilds } from '../devices/index.js';
import { findIssueById, listIssues, readIssueAttachments } from '../issues/index.js';
import { getIssueContexts } from '../pipeline/index.js';
import { holdsAnAct, listReleases } from '../release-batch/index.js';
import { listRowsOf } from '../requirements/index.js';
import { listStoreTracks } from '../store-tracks/index.js';
import { readersOf } from './grants.js';
import { assigneesOf } from './ops-assignees.js';
import {
  askedRecord,
  type RecordAsked,
  UNRECORDED_SAY,
  USERS_UNRECORDED_SAY,
} from './release-record-asked.js';
import { releaseHoldOf, UNSEEN, USERS_UNSEEN, withoutVersions } from './ops-release-holds.js';
import {
  projectInScope,
  projectsInScope,
  readableProject,
  type ScopedProject,
} from './ops-scope.js';
import type { OpsOutcome } from './ops-types.js';
import { waitingOf } from './ops-waiting.js';
import { no } from './outcome.js';
import { INTERNAL_RECORD, titleWords, withoutReferences } from './room-read-words.js';
import type { RoomRow } from './store.js';
import { scrubbedForRoom } from './thread.js';

/** How many of one issue's latest notes and step handoffs its read carries, and how much of each. */
const ISSUE_NOTES = 5;
const NOTE_CHARS = 1500;
/** How much of one issue's description its one-issue read carries: the requirement a person wrote (ISS-1749). */
const DESCRIPTION_CHARS = 4000;
/** How much of one textual attachment an issue's read carries (ISS-1481). */
const ATTACHMENT_CHARS = 6000;

const clippedTo = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit)}… (cut at ${limit} characters)` : text;
const clipped = (text: string) => clippedTo(text, NOTE_CHARS);

/** What one step's handoff says, as a line: its summary where it wrote one, else its payload. */
function handoffText(payload: unknown): string {
  const p = payload as { summary?: unknown; notes?: unknown } | null;
  if (typeof p?.summary === 'string') return p.summary;
  if (typeof p?.notes === 'string') return p.notes;
  return JSON.stringify(payload);
}

/**
 * One issue's latest comments and step handoffs, newest first, bounded and scrubbed of the room's
 * secrets (ISS-999): what a channel agent reads before it tells a person how the issue is going.
 */
async function progressOf(room: RoomRow, projectId: string, issueId: string) {
  const [notes, handoffs, row] = await Promise.all([
    recentIssueNotes(issueId, ISSUE_NOTES),
    getIssueContexts({ projectId, issueId, kind: 'handoff', limit: ISSUE_NOTES, orderDir: 'desc' }),
    findIssueById(issueId),
  ]);
  // the description is where an item's requirement lives: the one-issue read carries it, clipped and
  // scrubbed like a note, so a room can read what a person asked for before it asks anything (ISS-1749)
  const description = row?.description
    ? clippedTo(withoutReferences(await scrubbedForRoom(room, row.description)), DESCRIPTION_CHARS)
    : null;
  const attachments = await Promise.all(
    (await readIssueAttachments(issueId, ATTACHMENT_CHARS)).map(async (a) =>
      'text' in a
        ? {
            ...a,
            name: titleWords(a.name, 'file'),
            text: withoutReferences(await scrubbedForRoom(room, a.text)),
          }
        : { ...a, name: titleWords(a.name, 'file') },
    ),
  );
  return {
    description,
    attachments,
    internal: INTERNAL_RECORD,
    notes: await Promise.all(
      notes.map(async (n) => ({
        at: n.at.toISOString(),
        text: clipped(withoutReferences(await scrubbedForRoom(room, n.body))),
      })),
    ),
    handoffs: await Promise.all(
      handoffs.map(async (h) => ({
        step: h.step ? titleWords(h.step, 'step') : h.step,
        at: h.createdAt.toISOString(),
        text: clipped(withoutReferences(await scrubbedForRoom(room, handoffText(h.payload)))),
      })),
    ),
  };
}

/** Every project of the room's reach: its runners online, whether a master is resident. */
export async function projectsRead(room: RoomRow) {
  const reach = await projectsInScope(room);
  return Promise.all(
    reach.map(async (p) => ({
      slug: p.slug,
      name: titleWords(p.name, 'project'),
      issuePrefix: p.issuePrefix,
      runnersOnline: (await projectRunnerBuilds(p.id)).map((r) => titleWords(r.name, 'runner')),
      masterResident: await projectHasLiveMaster(p.id),
    })),
  );
}

export async function issuesRead(
  room: RoomRow,
  input: { project: string; status?: IssueStatus | undefined; key?: string | undefined },
): Promise<OpsOutcome<unknown>> {
  // an ecosystem peer's issues are read in a team-only room, as the list alone: no notes, handoffs,
  // description or wait, which are its own team's internals (ISS-1786)
  const project = await readableProject(room, input.project);
  if (!project.ok) return project;
  const peer = project.value.peer;
  const listed = await listIssues(
    project.value.id,
    {
      ...(input.status ? { status: [input.status] } : {}),
      ...(input.key ? { key: input.key } : {}),
    },
    { sort: 'updatedAt:desc', limit: 30, offset: 0 },
  );
  if (!listed.ok) return no('OPS_ISSUE_UNKNOWN', `/${listed.field}`, listed.message);
  // a parked issue says what it waits on and from whom, so the agent can tell a person what they
  // owe instead of sending them to look it up (ISS-877)
  const waits = peer ? new Map<string, never>() : await waitingOf(project.value.id, listed.rows);
  // who holds each issue, so an agent reads the holder before it takes, assigns or reports one (ISS-1733)
  const holders = peer ? new Map<string, string>() : await assigneesOf(listed.rows);
  // one issue asked for by its key carries its latest notes and handoffs (ISS-999) and its attachments (ISS-1481)
  const one = !peer && input.key && listed.rows.length === 1 ? listed.rows[0] : undefined;
  const progress = one ? await progressOf(room, project.value.id, one.id) : null;
  return {
    ok: true,
    value: {
      project: project.value.slug,
      total: listed.total,
      issues: listed.rows.map((r) => {
        const waiting = waits.get(r.id);
        return {
          key: keyOf(project.value, r.issSeq),
          title: titleWords(r.title, 'issue'),
          status: r.status,
          priority: r.priority,
          ...(peer ? {} : { assignee: holders.get(r.id) ?? null }),
          ...(waiting ? { waiting } : {}),
          ...(progress && r.id === one?.id ? progress : {}),
        };
      }),
    },
  };
}

/** What a releases answer tells the agent of a users' room: it has no number to give and no record to cite. */
export const USERS_ROOM_RELEASES =
  'say what changed for the person and whether it is live now; never a version number, "release ledger", record or date you read it by';

export const STORE_TRACKS_SAY =
  'a mobile build on a public store track (play production, app_store release) is out to the users its rollout reaches: never call it unreleased or ask for its promotion';

export async function releasesRead(
  room: RoomRow,
  slug: string,
  asked?: RecordAsked,
): Promise<OpsOutcome<unknown>> {
  const project = await projectInScope(room, slug);
  if (!project.ok) return project;
  const list = await listReleases(project.value.id, null);
  const shown = list.releases.slice(0, 10);
  // a person in a users' room reads what changed for them, never a version number or the release record
  // (ISS-1534): there each release carries its place in the order and no number, its name only where it names no version
  const forUsers = (await readersOf(room)) === 'users';
  const releases = await Promise.all(
    shown.map(async (r, place) => ({
      ...(forUsers
        ? { order: place === 0 ? 'latest' : `${place} before the latest` }
        : { version: r.version }),
      state: r.state,
      current: r.current,
      name: r.name
        ? forUsers
          ? withoutVersions(titleWords(r.name, 'release'))
          : titleWords(r.name, 'release')
        : r.name,
      // a count of issues is the team's fact: a users' room reads whether it is live, never how many
      ...(forUsers ? {} : { issueCount: r.issueCount }),
      // a release not yet shipped says what holds it, so a room is told whose act it waits on; a users' room
      // reads it in a person's terms, with no wait time, count or version (ISS-1534)
      ...(holdsAnAct(r)
        ? { holds: await releaseHoldOf(project.value.id, r.version, new Date(), forUsers) }
        : {}),
    })),
  );
  const tracks = await listStoreTracks(project.value.id);
  const storeTracks = forUsers
    ? tracks.map(({ app, store, track, public: out, since }) => ({
        app,
        store,
        track,
        public: out,
        since,
      }))
    : tracks;
  const record = askedRecord(asked, list.releases, tracks, forUsers);
  return {
    ok: true,
    value: {
      project: project.value.slug,
      releases,
      ...(storeTracks.length > 0 ? { storeTracks, storeSay: STORE_TRACKS_SAY } : {}),
      ...(record ? { asked: record } : {}),
      unrecorded: forUsers ? USERS_UNRECORDED_SAY : UNRECORDED_SAY,
      ...(forUsers ? { say: USERS_ROOM_RELEASES } : {}),
      ...(releases.some((r) => 'holds' in r) ? { unseen: forUsers ? USERS_UNSEEN : UNSEEN } : {}),
    },
  };
}

/** The project's requirements, newest first: key, title and status, as the Requirements list reads them. */
export async function requirementsRead(room: RoomRow, slug: string): Promise<OpsOutcome<unknown>> {
  const project = await projectInScope(room, slug);
  if (!project.ok) return project;
  const { rows } = await listRowsOf(project.value.id);
  return {
    ok: true,
    value: {
      project: project.value.slug,
      total: rows.length,
      requirements: rows.slice(0, 30).map((r) => ({
        key: requirementKey(r.reqSeq),
        title: titleWords(r.title, 'requirement'),
        status: r.status,
      })),
    },
  };
}

export const keyOf = (project: ScopedProject, seq: number) =>
  `${project.issuePrefix ?? 'ISS'}-${seq}`;
