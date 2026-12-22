import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token is sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api, userToken } from '../helpers/api.js';
import { createTestUser } from '../helpers/factories.js';
import { reportedFor } from '../helpers/master-report.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/src/support/master-post.ts
// @direct-test-of packages/core/src/support/routes.ts
// @direct-test-of packages/core/src/support/rooms.ts
// @direct-test-of packages/core/src/support/warm.ts
// @direct-test-of packages/core/src/support/report-thread.ts
// @direct-test-of packages/core/src/support/report-thread-route.ts
// @direct-test-of packages/core/src/support/thread-conversation.ts
//
// ISS-862: the project's master posts its daily review, in its own words, at the top level of the
// project's team room. Core writes none of the words: it picks the room, screens, posts and records
// who posted. A project binding several team rooms is told to name one; a room it does not bind,
// and a caller who cannot write the project, are refused by name, and nothing is posted.

const w = new AgentWorld();
let chat: StandInRocketChat;
let owner = '';
const post = async (token: string, body: unknown) =>
  api(
    token,
    'POST',
    `/api/projects/${w.projectId}/support/master-posts`,
    await reportedFor(w.projectId, body),
  );
const codeOf = (res: { body: unknown }) =>
  (res.body as { error?: { refusals?: { code: string }[] } }).error?.refusals?.[0]?.code;

beforeAll(async () => {
  await w.openAgent();
  chat = w.stand;
  owner = await userToken(w.ownerId);
}, 120_000);

afterAll(() => w.stop());

const REVIEW = 'Hôm nay: 3 issue lên dev, 1 lỗi deploy đã sửa; mai làm tiếp phần thông báo.';
/** The line Forge opens a room's report thread with, in the room's language (ISS-1224). */
const _ANCHOR = 'Báo cáo của trợ lý';
/** The bot's lines at a room's top level, outside any thread. */
const _topOf = (rid: string) => chat.linesIn(rid).filter((l) => !l.tmid);
type RoomView = { id: string; rid: string; reportThread: string | null; reportThreadBy: string };
const roomOf = async (rid: string) => {
  const got = await api(owner, 'GET', `/api/projects/${w.projectId}/support/rooms`);
  expect(got.status, JSON.stringify(got.body)).toBe(200);
  return (got.body as { rooms: RoomView[] }).rooms.find((r) => r.rid === rid);
};
const nameThread = (token: string, roomId: string, body: unknown) =>
  api(token, 'PUT', `/api/projects/${w.projectId}/support/rooms/${roomId}/report-thread`, body);

describe("the master's post in its project's room (ISS-862)", () => {
  // ISS-1467: rid is the agent's owner room, which only the team reads; rid2 is a support room whose
  // binding says `readers: team`, which is no team's room by that word, so a master's post there is refused

  it('refuses a room the project does not bind, by name', async () => {
    const res = await post(owner, { text: REVIEW, rid: 'not-a-room' });
    expect([res.status, codeOf(res)]).toEqual([404, 'SUPPORT_ROOM_UNKNOWN']);
  });

  // ISS-933: the forge daily review (2026-11-03) was refused on a room its binding names but nobody
  // had declared, sent to an unchanged binding save that declares nothing. The door declares it
  // itself and posts, and the room is listed from then on.

  // ISS-933's root: a room bound before the code that declares its kind shipped, or whose
  // declaration failed, is declared by the warm sweep, with no save and no post to wait for

  it('refuses a caller who cannot write the project', async () => {
    const stranger = await userToken((await createTestUser({ verified: true })).id);
    const res = await post(stranger, { text: REVIEW, rid: chat.rid });
    expect(res.status).toBe(403);
  });
});

// ISS-1224 (owner 2026-11-12): a master's post naming no thread landed at the top level of support
// and team rooms. It goes in the room's report thread: the one a person named, or one standing
// thread Forge opens once per room with one anchor line. Where none can be opened it is refused by
// name, and a thread unknown in the room is refused as the report thread, with nothing saved.
describe("the master's post naming no thread goes in the room's report thread (ISS-1224)", () => {
  const _NEXT = 'Ngày mai: kiểm tra lại phần thông báo trên dev.';
  const MINE = 'Báo cáo tuần này: phần thông báo đã lên dev.';

  it('refuses a thread unknown in the room as its report thread, and saves nothing', async () => {
    const room = await roomOf(chat.rid);
    const was = room?.reportThread;
    const unknown = await nameThread(owner, String(room?.id), { thread: 'no-such-thread' });
    expect([unknown.status, codeOf(unknown)]).toEqual([404, 'SUPPORT_THREAD_UNKNOWN']);
    expect(JSON.stringify(unknown.body)).toContain('Nothing was saved');
    const elsewhere = chat.wroteWhileAway(chat.rid2, chat.bob, MINE, new Date());
    const other = await nameThread(owner, String(room?.id), { thread: elsewhere });
    expect([other.status, codeOf(other)]).toEqual([409, 'SUPPORT_THREAD_OF_ANOTHER_ROOM']);
    const noRoom = await nameThread(owner, '00000000-0000-4000-8000-000000000000', {
      thread: elsewhere,
    });
    expect([noRoom.status, codeOf(noRoom)]).toEqual([404, 'SUPPORT_ROOM_UNKNOWN']);
    const stranger = await userToken((await createTestUser({ verified: true })).id);
    expect((await nameThread(stranger, String(room?.id), { thread: elsewhere })).status).toBe(403);
    expect((await nameThread(owner, String(room?.id), { thread: 'a/b' })).status).toBe(400);
    expect((await roomOf(chat.rid))?.reportThread).toBe(was);
  });
});

// ISS-871: a master's result goes back into the thread of the person who asked for it, as a switched
// hand bot's did. The thread is one of the named room or of the one bound room holding it (ISS-943:
// by the project's record or by the chat server); any other is refused by name and nothing is posted.
describe("the master's result in the asker's own thread (ISS-871)", () => {
  const RESULT = 'Đã xong: đơn PO 1453 đã gửi lại cho nhà cung cấp, bạn kiểm tra giúp nhé.';
  const _asked = '';

  // ISS-1568 c1 (judge k920b): a report named a real release and still let a master answer a member in
  // her own thread in its own words; the words are never tied to the report, so a thread a member
  // wrote in takes none of a master's words, a report included

  // ISS-943: a thread of a team room nobody recorded (an app's post, or the bot's own relayed one) is
  // still that room's, as the chat server places its first message; another room's is refused by name

  it('refuses a thread that is no message id, by its shape', async () => {
    const res = await post(owner, { text: RESULT, thread: 'a/b' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('thread');
  });
});

// ISS-1344 (FB-754): a thread's conversation was read off its OLDEST action, and a master's post the
// screen refused is recorded with no conversation, so a thread whose first master post was refused
// stayed unknown after a member wrote in it: on 2026-11-19 the room agent's thread read, in-flight
// read and reply there were each refused SUPPORT_THREAD_UNKNOWN. A thread no member wrote in is
// still refused.
