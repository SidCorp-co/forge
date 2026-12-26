// Filing what needs code as Feedback for the team once its asker agreed (REQ-75 BC-14), then telling
// the session its result once it is final (r6 BC-15, `result.ts`). Core posts nothing: the session
// is handed the key and tells the person in its own words (ISS-845).

import { createHash } from 'node:crypto';
import { FEEDBACK_LIMITS } from '@forge/contracts/feedback';
import type { SupportRecordKind } from '@forge/contracts/support';
import { addOccurrenceIn, type ExternalReporter, fileExternalFeedback } from '../feedback/index.js';
import { buildMessagePermalink } from '../integrations/rocketchat/index.js';
import { namedProject } from './ops-scope.js';
import { knownThread, type Outcome, threadUnknown } from './outcome.js';
import { attachNamedPictures, type FiledPictures, type NamedPicture } from './record-pictures.js';
import { refusalOf } from './refusals.js';
import { FEEDBACK_KIND_OF, visitorIdOf } from './rules.js';
import { insertAction, insertLink, type RoomRow } from './store.js';
import { roomAuth, scrubbedForRoom } from './thread.js';

/** What the session asks to file: the route (kind), a title, and the need in plain words. */
export interface RecordRequest {
  thread: string;
  kind: SupportRecordKind;
  title: string;
  summary: string;
  whereSeen?: string | undefined;
  /** The project whose master it is for: one the channel agent follows; the home project when omitted (ISS-874). */
  project?: string | undefined;
  /** New work the owner asks for beside an open item of the thread, approving none (ISS-1243). */
  separate?: true | undefined;
  /** The pictures that are evidence, each by its message and place (ISS-1327); none named, none go. */
  pictures?: NamedPicture[] | undefined;
}

/** The thread's link in Rocket.Chat, or the room and thread ids where the server gives none. */
export async function threadLink(room: RoomRow, thread: string): Promise<string> {
  const { auth } = await roomAuth(room);
  const permalink = await buildMessagePermalink(auth, room.rid, thread).catch(() => null);
  return permalink ?? `${room.rid} / ${thread}`;
}

/**
 * File what needs code as Feedback for the team (BC-14), once the asker agreed
 * (`fixes.ts:agreeTo`): filed as the room's own account through the external filing door, the asker
 * as its reporter, the thread's link in its body. The key goes back to the session, which tells the
 * thread; its result follows once it is final (r6 BC-15). The external filing door hands a group
 * member no status link: in a group anyone could open it.
 */
export async function fileRecord(
  room: RoomRow,
  input: RecordRequest & { reporter: { key: string; label: string | null } },
): Promise<
  Outcome<{ feedbackKey: string; created: boolean; project: string; pictures?: FiledPictures }>
> {
  const conversationId = await knownThread(room, input.thread);
  if (!conversationId) return threadUnknown(input.thread);
  // the project it names is read again at filing: one dropped from the set since is refused, never
  // filed to the home project instead (ISS-874)
  const target = await namedProject(room, input.project);
  if (!target.ok) return target;
  const projectId = target.value.id;
  const { reporter } = input;
  const { auth, namespace } = await roomAuth(room);
  const permalink = await buildMessagePermalink(auth, room.rid, input.thread).catch(() => null);
  const external: ExternalReporter = {
    channel: 'rocketchat',
    bindingId: room.bindingId,
    visitorId: visitorIdOf(namespace, reporter.key),
    email: null,
    name: reporter.label,
    signedUserId: reporter.key,
    pageContext: { thread: input.thread, ...(permalink ? { threadUrl: permalink } : {}) },
    statusTokenHash: null,
  };
  const body = await scrubbedForRoom(
    room,
    [
      input.summary,
      '',
      `Reported in the Rocket.Chat support group by ${reporter.label ?? reporter.key}.`,
      `Thread: ${permalink ?? `${room.rid} / ${input.thread}`}`,
    ].join('\n'),
  );
  const screen = (input.whereSeen ?? 'Rocket.Chat support group')
    .slice(0, FEEDBACK_LIMITS.whereSeen)
    .trim();
  const titleDigest = createHash('sha256')
    .update(input.title.trim().toLowerCase())
    .digest('hex')
    .slice(0, 16);
  const filed = await fileExternalFeedback({
    projectId,
    filedAs: room.principalUserId,
    request: {
      kind: FEEDBACK_KIND_OF[input.kind],
      title: input.title,
      body,
      screen,
    },
    reporter: external,
    dedupKey: `support:${room.id}:${input.thread}:${titleDigest}`,
    within: {
      after: async (tx, item) => {
        if (!item.created) {
          await addOccurrenceIn(
            tx,
            item.id,
            { userId: room.principalUserId, agency: 'agent' },
            { projectId, issueId: null, runId: null, clientVersion: null },
            { said: body },
          );
          return;
        }
        await insertLink(
          {
            feedbackId: item.id,
            roomId: room.id,
            // the item's project, whose phases the result follow-up reads (`result.ts`)
            projectId,
            thread: input.thread,
            lastPhase: 'new',
          },
          tx,
        );
      },
    },
  });
  if (!filed.ok) {
    return {
      ok: false,
      refusals: filed.refusals.map((r) =>
        refusalOf('SUPPORT_REFUSED', r.path, `${r.code}: ${r.detail}`),
      ),
    };
  }
  // the pictures named as evidence go with what was filed, readable with uploads.read (ISS-1010),
  // and no other picture of the thread (ISS-1327)
  const pictures = filed.created
    ? await attachNamedPictures(room, projectId, input.thread, filed.id, input.pictures ?? [])
    : null;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId,
    thread: input.thread,
    kind: 'feedback_recorded',
    actorKind: 'session',
    input: { kind: input.kind, title: input.title, project: target.value.slug },
    output: {
      feedbackKey: filed.key,
      ...(filed.created ? {} : { repeat: true }),
      ...(pictures ? { pictures } : {}),
    },
    feedbackId: filed.id,
  });
  return {
    ok: true,
    value: {
      feedbackKey: filed.key,
      created: filed.created,
      project: target.value.slug,
      ...(pictures ? { pictures } : {}),
    },
  };
}
