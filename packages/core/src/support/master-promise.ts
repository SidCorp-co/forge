// What a master promised a room, kept as data (ISS-1885): a post naming `promise` stores one owed item of its thread
// before the words go out, and only a later delivered post naming it in `closes` settles it.

import {
  PROMISE_DUE_MAX_HOURS,
  type SupportMasterPostRequest,
  type SupportMasterPromiseMoveRequest,
} from '@forge/contracts/support-channel';
import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { activeIssuePrefix, heldIssuePrefixes, issueIdOfKey } from '../issues/index.js';
import { eventsNamed, PROMISE_WAIT_FORMS, promiseWaitReadable } from '../masters/index.js';
import { orgSiblingProjects } from '../projects/index.js';
import { no, type Outcome } from './outcome.js';
import { insertAction, type RoomRow } from './store.js';

/** The tool an owed promise is recorded under. */
export const PROMISE_TOOL = 'master_promise';
const POST_TOOL = 'master_post';
const DEFAULT_DUE_HOURS = 24;

/** A promise's open item as a master's pass reads it. */
export interface PromiseOwed {
  id: string;
  rid: string;
  thread: string;
  what: string;
  /** Milliseconds past its time. */
  sinceMs: number;
  waitsOn: string | null;
  deferred: boolean;
}

export const promiseWaitRefusal = (
  waitsOn: string | undefined,
  path: string,
): Outcome<never> | null =>
  waitsOn === undefined || promiseWaitReadable(waitsOn)
    ? null
    : no(
        'SUPPORT_PROMISE_WAIT_UNREAD',
        path,
        `Forge reads nothing to wait on in "${waitsOn}": name ${PROMISE_WAIT_FORMS}. Nothing was changed.`,
      );

export async function promiseWaitIssueRefusal(
  projectId: string,
  waitsOn: string | undefined,
  path: string,
): Promise<Outcome<never> | null> {
  const unread = promiseWaitRefusal(waitsOn, path);
  if (unread || waitsOn === undefined) return unread;
  for (const ref of eventsNamed(waitsOn).issue) {
    const key = ref.split(' ')[0] ?? ref;
    if (await issueIdOfKey(key, projectId)) continue;
    return no(
      'SUPPORT_PROMISE_WAIT_ISSUE_UNKNOWN',
      path,
      `${key} is no issue of this project, so Forge cannot tell when it is closed or live: name an issue of this project (\`issue <key> closed\` or \`issue <key> live\`), or another form: ${PROMISE_WAIT_FORMS}. Nothing was changed.`,
    );
  }
  return null;
}

export interface PromiseWarning {
  code: 'SUPPORT_PROMISE_WAITS_ON_NOTHING' | 'SUPPORT_PROMISE_WAIT_PART_UNREAD';
  path: '/promise/waitsOn' | '/waitsOn';
  detail: string;
}

const unreadWaitParts = (condition: string): string[] =>
  condition
    .split(/\s+or\s+/i)
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !promiseWaitReadable(part));

export function unreadPartWarning(
  waitsOn: string | undefined,
  path: PromiseWarning['path'],
): PromiseWarning | null {
  const parts = waitsOn ? unreadWaitParts(waitsOn) : [];
  if (parts.length === 0) return null;
  return {
    code: 'SUPPORT_PROMISE_WAIT_PART_UNREAD',
    path,
    detail: `Forge reads nothing in ${parts.map((p) => `"${p}"`).join(', ')}, so that part never makes the promise due: only the other parts of the wait and its time do. To have it count, name it as ${PROMISE_WAIT_FORMS}.`,
  };
}

const KEY_IN_TEXT = /(?<![A-Za-z0-9-])([A-Za-z][A-Za-z0-9]{1,5})-(\d{1,10})(?![0-9])/g;

export async function heldPrefixesOf(projectId: string): Promise<Set<string>> {
  return new Set(
    [
      'ISS',
      (await activeIssuePrefix(projectId)) ?? 'ISS',
      ...(await heldIssuePrefixes(projectId)),
    ].map((p) => p.toUpperCase()),
  );
}

export function issueKeyNamed(what: string, held: ReadonlySet<string>): string | null {
  const m = [...what.matchAll(KEY_IN_TEXT)].find((k) => held.has((k[1] ?? '').toUpperCase()));
  return m ? `${(m[1] ?? '').toUpperCase()}-${m[2]}` : null;
}

// a version standing alone: never a part of an address or a longer dotted number
const VERSION_IN_TEXT = /(?<![\w.])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?)(?!\.?\d)/;

/** What a promise's words name that it could wait on: an issue of the project, else a release by its version (ISS-2288 c135). */
export type WaitNamed = { issue: string } | { release: string };

export function waitNamed(what: string, held: ReadonlySet<string>): WaitNamed | null {
  const issue = issueKeyNamed(what, held);
  if (issue) return { issue };
  const release = what.match(VERSION_IN_TEXT)?.[1];
  return release ? { release } : null;
}

export function waitsOnNothingSaid(projectId: string, promiseId: string, named: WaitNamed): string {
  const door = `\`POST /api/projects/${projectId}/support/master-promises/${promiseId}\``;
  if ('issue' in named) {
    const key = named.issue;
    return `promise ${promiseId} names ${key} but waits on nothing, so only its stated time brings it back, even after ${key} ships. To have it due the moment ${key} ships, make it wait: ${door} with \`{"waitsOn":"issue ${key} live","reason":"…"}\` (or \`issue ${key} closed\`).`;
  }
  const v = named.release;
  return `promise ${promiseId} names release ${v} but waits on nothing, so only its stated time brings it back, never release ${v} shipping. To have it due the moment ${v} ships (at once, where it already has), make it wait: ${door} with \`{"waitsOn":"release ${v}","reason":"…"}\`.`;
}

export async function promiseWaitWarning(
  projectId: string,
  promiseId: string,
  promise: SupportMasterPostRequest['promise'],
): Promise<PromiseWarning | null> {
  if (!promise) return null;
  if (promise.waitsOn) return unreadPartWarning(promise.waitsOn, '/promise/waitsOn');
  const named = waitNamed(promise.what, await heldPrefixesOf(projectId));
  if (!named) return null;
  return {
    code: 'SUPPORT_PROMISE_WAITS_ON_NOTHING',
    path: '/promise/waitsOn',
    detail: `It is recorded as sent. ${waitsOnNothingSaid(projectId, promiseId, named)} Give \`waitsOn\` on the next such promise.`,
  };
}

type Names = Pick<SupportMasterPostRequest, 'promise' | 'closes'>;

/** The refusal of a promise named where no master voices the room: nothing is recorded, nothing is posted. */
export const promiseNotVoicedRefusal = (input: Names): Outcome<never> | null =>
  input.promise || input.closes
    ? no(
        'SUPPORT_PROMISE_NOT_VOICED',
        input.promise ? '/promise' : '/closes',
        'a promise is recorded only in a thread of a room its project master voices (binding `masterVoice`); in any other room the post says what it says and owes nothing. Nothing was posted.',
      )
    : null;

export const askNotInVoicedThreadRefusal = (
  input: Pick<SupportMasterPostRequest, 'ask'>,
): Outcome<never> | null =>
  input.ask
    ? no(
        'SUPPORT_ASK_NOT_VOICED',
        '/ask',
        'an ask reserves its slot in a thread of a voiced room (binding `masterVoice`): name that `thread`, or post without `ask`. Nothing was posted.',
      )
    : null;

export const chargedTo = (projectId: string) =>
  sql`COALESCE(${supportActions.input}->>'for', ${supportActions.projectId}::text) = ${projectId}`;

export const stillOpen = () => sql`${supportActions.output}->'released' IS NULL
  AND NOT EXISTS (SELECT 1 FROM support_actions c WHERE c.tool = ${POST_TOOL}
    AND c.external_id IS NOT NULL AND c.input->>'closes' = ${supportActions.id}::text)`;

/** Whether a delivered post already closed the promise `id`, or its master released it (`releasePromise`). */
async function closedBy(id: string): Promise<boolean> {
  const [released] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(and(eq(supportActions.id, id), sql`${supportActions.output}->'released' IS NOT NULL`))
    .limit(1);
  if (released) return true;
  const [row] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.tool, POST_TOOL),
        isNotNull(supportActions.externalId),
        sql`${supportActions.input}->>'closes' = ${id}`,
      ),
    )
    .limit(1);
  return Boolean(row);
}

// never the thread's project: a master may promise in another project's thread (ISS-2288 c27)
export const promiseOwnerOf = (row: { projectId: string; input: unknown }): string => {
  const charged = (row.input as { for?: unknown } | null)?.for;
  return typeof charged === 'string' ? charged : row.projectId;
};

/** The refusal for a `closes` that names no open promise of this thread of this project, else null. */
export async function closesRefusal(
  room: RoomRow,
  thread: string,
  closes: string | undefined,
  projectId: string = room.projectId,
): Promise<Outcome<never> | null> {
  if (!closes) return null;
  const [row] = await db
    .select({
      roomId: supportActions.roomId,
      thread: supportActions.thread,
      projectId: supportActions.projectId,
      input: supportActions.input,
    })
    .from(supportActions)
    .where(and(eq(supportActions.id, closes), eq(supportActions.tool, PROMISE_TOOL)))
    .limit(1);
  if (
    !row ||
    row.roomId !== room.id ||
    row.thread !== thread ||
    promiseOwnerOf(row) !== projectId
  ) {
    return no(
      'SUPPORT_PROMISE_UNKNOWN',
      '/closes',
      `${closes} is no promise recorded in thread ${thread} of room ${room.rid}: name the id the post that made it answered, or the owed line listed. Nothing was posted.`,
    );
  }
  if (await closedBy(closes)) {
    return no(
      'SUPPORT_PROMISE_CLOSED',
      '/closes',
      `promise ${closes} was already closed by a delivered post. Nothing was posted.`,
    );
  }
  return null;
}

/** Records the promise before the words go out; the id is what a later post names in `closes`. */
export async function recordPromise(
  room: RoomRow,
  thread: string,
  by: string,
  promise: NonNullable<SupportMasterPostRequest['promise']>,
  now: Date = new Date(),
  projectId: string = room.projectId,
): Promise<string> {
  const dueAt = new Date(now.getTime() + (promise.dueInHours ?? DEFAULT_DUE_HOURS) * 3_600_000);
  const row = await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread,
    kind: 'routed',
    actorKind: 'session',
    tool: PROMISE_TOOL,
    input: {
      what: promise.what,
      by,
      voice: 'master',
      dueAt: dueAt.toISOString(),
      for: projectId,
      ...(promise.waitsOn ? { waitsOn: promise.waitsOn } : {}),
    },
  });
  if (!row) throw new Error(`the promise in thread ${thread} of room ${room.rid} was not recorded`);
  return row.id;
}

/** Takes back a promise whose post failed: nothing was said, so nothing is owed. */
export async function forgetPromise(id: string): Promise<void> {
  await db
    .delete(supportActions)
    .where(and(eq(supportActions.id, id), eq(supportActions.tool, PROMISE_TOOL)));
}

export async function roomPromisesOwed(
  projectId: string,
  now: Date = new Date(),
): Promise<PromiseOwed[]> {
  const rows = await db
    .select({
      id: supportActions.id,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      input: supportActions.input,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        chargedTo(projectId),
        eq(supportActions.tool, PROMISE_TOOL),
        stillOpen(),
        sql`((${supportActions.input}->>'dueAt')::timestamptz <= ${now.toISOString()}::timestamptz
              OR ${supportActions.input}->>'waitsOn' IS NOT NULL)`,
      ),
    )
    .orderBy(asc(sql`${supportActions.input}->>'dueAt'`));
  return rows.map((r) => {
    const input = r.input as {
      what?: unknown;
      dueAt?: unknown;
      waitsOn?: unknown;
      deferred?: unknown;
    };
    return {
      id: r.id,
      rid: r.rid,
      thread: r.thread ?? '',
      what: String(input.what ?? ''),
      sinceMs: Math.max(0, now.getTime() - new Date(String(input.dueAt)).getTime()),
      waitsOn: typeof input.waitsOn === 'string' ? input.waitsOn : null,
      deferred: input.deferred === true,
    };
  });
}

export interface PromiseMoved {
  promise: string;
  chargedTo: { id: string; slug: string } | null;
  released: boolean;
  waitsOn?: string;
  until?: string;
  warnings?: PromiseWarning[];
}

/** Nothing is posted: the move is kept on the promise (`output.moves`, `output.released`) with who, when and why. */
export async function movePromise(
  actor: { userId: string; projectId: string },
  promiseId: string,
  input: SupportMasterPromiseMoveRequest,
  now: Date = new Date(),
): Promise<Outcome<PromiseMoved>> {
  const [row] = await db
    .select({
      id: supportActions.id,
      projectId: supportActions.projectId,
      input: supportActions.input,
    })
    .from(supportActions)
    .where(and(eq(supportActions.id, promiseId), eq(supportActions.tool, PROMISE_TOOL)))
    .limit(1);
  if (!row) {
    return no(
      'SUPPORT_PROMISE_UNKNOWN',
      '/promise',
      `${promiseId} is no promise a post recorded: name the id your owed line lists. Nothing was changed.`,
    );
  }
  const siblings = await orgSiblingProjects(actor.projectId);
  const owner = promiseOwnerOf(row);
  if (owner !== actor.projectId) {
    const slug = siblings.find((p) => p.id === owner)?.slug ?? owner;
    return no(
      'SUPPORT_PROMISE_NOT_YOURS',
      '/promise',
      `promise ${promiseId} is charged to project ${slug}, not yours: only the project it is charged to moves or releases it. Nothing was changed.`,
    );
  }
  if (await closedBy(promiseId)) {
    return no(
      'SUPPORT_PROMISE_CLOSED',
      '/promise',
      `promise ${promiseId} was already kept by a delivered post or released. Nothing was changed.`,
    );
  }
  const move = { by: actor.userId, from: owner, at: now.toISOString(), reason: input.reason };
  if (input.until !== undefined) return putLater(promiseId, owner, siblings, move, input, now);
  if (input.waitsOn !== undefined)
    return waitOn(promiseId, owner, siblings, move, { ...input, waitsOn: input.waitsOn });
  if (input.to === undefined) {
    await db
      .update(supportActions)
      .set({
        output: sql`COALESCE(${supportActions.output}, '{}'::jsonb) || jsonb_build_object('released', ${JSON.stringify(move)}::jsonb)`,
      })
      .where(eq(supportActions.id, promiseId));
    return { ok: true, value: { promise: promiseId, chargedTo: null, released: true } };
  }
  const to = siblings.find((p) => p.id === input.to || p.slug === input.to);
  if (!to || to.id === owner) {
    return no(
      'SUPPORT_PROMISE_TARGET_UNKNOWN',
      '/to',
      to
        ? `promise ${promiseId} is already charged to ${to.slug}. Nothing was changed.`
        : `${input.to} is no project of your organisation: name one by slug (${siblings
            .map((p) => p.slug)
            .slice(0, 20)
            .join(', ')}), or leave \`to\` out to release the promise. Nothing was changed.`,
    );
  }
  await db
    .update(supportActions)
    .set({
      input: sql`${supportActions.input} || jsonb_build_object('for', ${to.id}::text)`,
      output: appendMove({ ...move, to: to.id }),
    })
    .where(eq(supportActions.id, promiseId));
  return {
    ok: true,
    value: { promise: promiseId, chargedTo: { id: to.id, slug: to.slug }, released: false },
  };
}

const appendMove = (move: Record<string, string>) =>
  sql`jsonb_set(COALESCE(${supportActions.output}, '{}'::jsonb), '{moves}',
    COALESCE(${supportActions.output}->'moves', '[]'::jsonb) || jsonb_build_array(${JSON.stringify(move)}::jsonb))`;

const warned = (waitsOn: string | undefined) => {
  const warning = unreadPartWarning(waitsOn, '/waitsOn');
  return warning ? { warnings: [warning] } : {};
};

async function waitOn(
  promiseId: string,
  owner: string,
  siblings: readonly { id: string; slug: string }[],
  move: Record<string, string>,
  input: SupportMasterPromiseMoveRequest & { waitsOn: string },
): Promise<Outcome<PromiseMoved>> {
  if (input.to !== undefined) {
    return no(
      'SUPPORT_PROMISE_MOVE_ONE',
      '/to',
      'a move either hands the promise over (`to`) or makes it wait (`waitsOn`): send them as two moves. Nothing was changed.',
    );
  }
  const unread = await promiseWaitIssueRefusal(owner, input.waitsOn, '/waitsOn');
  if (unread) return unread;
  await db
    .update(supportActions)
    .set({
      input: sql`${supportActions.input} || jsonb_build_object('waitsOn', ${input.waitsOn}::text)`,
      output: appendMove({ ...move, waitsOn: input.waitsOn }),
    })
    .where(eq(supportActions.id, promiseId));
  const slug = siblings.find((p) => p.id === owner)?.slug ?? owner;
  return {
    ok: true,
    value: {
      promise: promiseId,
      chargedTo: { id: owner, slug },
      released: false,
      waitsOn: input.waitsOn,
      ...warned(input.waitsOn),
    },
  };
}

async function putLater(
  promiseId: string,
  owner: string,
  siblings: readonly { id: string; slug: string }[],
  move: Record<string, string>,
  input: SupportMasterPromiseMoveRequest,
  now: Date,
): Promise<Outcome<PromiseMoved>> {
  const until = new Date(String(input.until));
  const latest = new Date(now.getTime() + PROMISE_DUE_MAX_HOURS * 3_600_000);
  if (input.to !== undefined) {
    return no(
      'SUPPORT_PROMISE_MOVE_ONE',
      '/to',
      'a move either hands the promise over (`to`) or puts it later (`until`, with `waitsOn` if it waits): send them as two moves. Nothing was changed.',
    );
  }
  if (until.getTime() <= now.getTime() || until.getTime() > latest.getTime()) {
    return no(
      'SUPPORT_PROMISE_UNTIL_INVALID',
      '/until',
      `${input.until} is ${until.getTime() <= now.getTime() ? 'already past' : 'further off than a promise may be set'}: name a time after ${now.toISOString()} and no later than ${latest.toISOString()}. Nothing was changed.`,
    );
  }
  const unread = await promiseWaitIssueRefusal(owner, input.waitsOn, '/waitsOn');
  if (unread) return unread;
  const waits = input.waitsOn ? { waitsOn: input.waitsOn } : {};
  await db
    .update(supportActions)
    .set({
      input: sql`${supportActions.input} || ${JSON.stringify({ dueAt: until.toISOString(), deferred: true, ...waits })}::jsonb`,
      output: appendMove({ ...move, until: until.toISOString(), ...waits }),
    })
    .where(eq(supportActions.id, promiseId));
  const slug = siblings.find((p) => p.id === owner)?.slug ?? owner;
  return {
    ok: true,
    value: {
      promise: promiseId,
      chargedTo: { id: owner, slug },
      released: false,
      until: until.toISOString(),
      ...waits,
      ...warned(input.waitsOn),
    },
  };
}
