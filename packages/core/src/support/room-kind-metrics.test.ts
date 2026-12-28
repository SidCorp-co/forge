import { describe, expect, it } from 'vitest';
import {
  assistantRowsByDoor,
  DELIVERED_REPLY,
  type RecordedMessage,
  roomKindMetricsOf,
} from './room-kind-metrics.js';

const T0 = Date.parse('2026-12-20T08:00:00Z');
const at = (s: number) => new Date(T0 + s * 1000);

function person(
  room: string,
  place: string,
  s: number,
  text: string,
  key = 'MEM',
  label = 'member',
) {
  return {
    place,
    room,
    thread: place,
    role: 'user',
    door: null,
    authorKey: key,
    authorLabel: label,
    at: at(s),
    text,
  } satisfies RecordedMessage;
}
function reply(
  room: string,
  place: string,
  s: number,
  door: string | null,
  text = 'Done, the page shows it now.',
) {
  return {
    place,
    room,
    thread: place,
    role: 'assistant',
    door,
    authorKey: null,
    authorLabel: null,
    at: at(s),
    text,
  } satisfies RecordedMessage;
}

const of = (rows: RecordedMessage[], owners = new Map<string, string | null>()) =>
  roomKindMetricsOf(rows, owners);
const one = (
  rows: RecordedMessage[],
  room: string,
  kind: string,
  owners?: Map<string, string | null>,
) => of(rows, owners).find((r) => r.room === room && r.kind === kind);

describe('room-kind metrics (ISS-1717 c29, ISS-1679)', () => {
  it('splits replies by kind from the door and times each from the earliest waiting message of its place', () => {
    const rows = [
      person('A', 'a1', 0, 'the export is empty'),
      person('A', 'a1', 30, 'still empty'),
      reply('A', 'a1', 90, 'support-reply'),
      person('B', 'b1', 0, '@babo what changed'),
      reply('B', 'b1', 300, 'chat-sync'),
      person('B', 'b2', 1000, 'and now?'),
      reply('B', 'b2', 1100, 'agent-chat-completion'),
    ];
    expect(one(rows, 'A', 'room_session')).toMatchObject({
      replies: 1,
      timedReplies: 1,
      medianReplySeconds: 90,
    });
    expect(one(rows, 'B', 'old_babo')).toMatchObject({
      replies: 2,
      medianReplySeconds: 200,
      p90ReplySeconds: 300,
    });
    expect(one(rows, 'A', 'old_babo')).toBeUndefined();
  });

  it('counts no reply of either kind for a code-authored post, which still ends the wait', () => {
    const rows = [
      person('A', 'a1', 0, 'any news'),
      reply('A', 'a1', 60, 'code-authored'),
      reply('A', 'a1', 600, 'operations-reply'),
    ];
    expect(one(rows, 'A', 'room_session')).toMatchObject({
      replies: 1,
      timedReplies: 0,
      wrongPlaceReplies: 0,
    });
  });

  it('starts no wait on a message naming somebody who writes in the room as a person, and does on one naming the bot', () => {
    const rows = [
      person('A', 'a1', 0, '@chuongld worker25 is online', 'R', 'roto'),
      person('A', 'a1', 10, '@roto check the workers', 'OWN', 'chuongld'),
      reply('A', 'a1', 100, 'support-reply'),
      person('A', 'a2', 200, '@babo is it live', 'OWN', 'chuongld'),
      reply('A', 'a2', 260, 'support-reply'),
    ];
    expect(one(rows, 'A', 'room_session')).toMatchObject({
      replies: 2,
      timedReplies: 1,
      medianReplySeconds: 60,
    });
  });

  it('names a reply posted where nobody waits while another place of the room waits, inside the window only', () => {
    const rows = [
      person('A', 'a1', 0, 'the invoice is wrong'),
      reply('A', 'a2', 120, 'support-reply'),
      reply('A', 'check:idle-master:1', 130, 'operations-reply'),
      reply('A', 'a3', 15 * 60 + 1, 'support-reply'),
      reply('A', 'a1', 16 * 60, 'support-reply'),
    ];
    expect(one(rows, 'A', 'room_session')).toMatchObject({
      replies: 4,
      wrongPlaceReplies: 1,
      timedReplies: 1,
    });
  });

  it('counts a guess corrected later in its place, by a person or the agent itself, and not one never corrected', () => {
    const rows = [
      person('A', 'a1', 0, 'why is it slow'),
      reply('A', 'a1', 60, 'support-reply', 'C\u00f3 l\u1ebd do cache.'),
      person('A', 'a1', 120, 'Kh\u00f4ng ph\u1ea3i, cache was cleared'),
      person('A', 'a2', 0, 'is the job done'),
      reply('A', 'a2', 60, 'support-reply', 'It is probably done.'),
      reply('A', 'a2', 300, 'support-reply', 'Correction: the job failed at step 2.'),
      person('A', 'a3', 0, 'and the report'),
      reply('A', 'a3', 60, 'support-reply', 'I think it went out.'),
      person('A', 'a3', 100, 'thanks'),
    ];
    expect(one(rows, 'A', 'room_session')).toMatchObject({ guesses: 3, guessesCorrected: 2 });
  });

  it('lets no later message reach back past the next one to correct a guess (the judge saw 127 of 127 corrected)', () => {
    const rows = [
      person('A', 'a1', 0, 'why is it slow'),
      reply('A', 'a1', 60, 'support-reply', 'It is probably the cache.'),
      person('A', 'a1', 120, 'ok, and the export?'),
      reply('A', 'a1', 180, 'support-reply', 'The export ran at 09:00.'),
      person('A', 'a1', 900, 'Kh\u00f4ng ph\u1ea3i, the export is empty'),
      person('A', 'a2', 0, 'is the job done'),
      reply('A', 'a2', 60, 'support-reply', 'It is probably done.'),
      reply('A', 'a2', 120, 'support-reply', 'The log shows step 2.'),
      reply('A', 'a2', 300, 'support-reply', 'Correction: the job failed at step 2.'),
    ];
    expect(one(rows, 'A', 'room_session')).toMatchObject({ guesses: 2, guessesCorrected: 0 });
  });

  it('reads no reply time where no reply of the kind ended a wait, never zero seconds', () => {
    const rows = [reply('A', 'a1', 60, 'support-reply'), person('A', 'a2', 0, 'hello')];
    expect(one(rows, 'A', 'room_session')).toMatchObject({
      replies: 1,
      timedReplies: 0,
      medianReplySeconds: null,
      p90ReplySeconds: null,
    });
  });

  it('counts a reply the transcript door recorded with no door of its own as old Babo', () => {
    const rows = [person('C', 'c1', 0, 'the label is gone'), reply('C', 'c1', 40, DELIVERED_REPLY)];
    expect(one(rows, 'C', 'old_babo')).toMatchObject({ replies: 1, medianReplySeconds: 40 });
  });

  it("counts the named owner's correction after a reply, to the kind of the last reply there", () => {
    const owners = new Map([['B', 'OWN']]);
    const rows = [
      person('B', 'b1', 0, 'deploy status'),
      reply('B', 'b1', 30, 'chat-sync', 'It is deployed.'),
      person('B', 'b1', 60, 'Sai roi, ban do chua len', 'OWN', 'chuongld'),
      person('B', 'b2', 0, 'wrong number on the page', 'OWN', 'chuongld'),
      reply('B', 'b2', 30, 'support-reply', 'Fixed.'),
      person('B', 'b2', 60, 'That is wrong, it still shows 3', 'MEM', 'member'),
      person('B', 'b2', 70, 'ok, looks right now', 'OWN', 'chuongld'),
    ];
    expect(one(rows, 'B', 'old_babo', owners)).toMatchObject({ ownerCorrections: 1, owner: 'OWN' });
    expect(one(rows, 'B', 'room_session', owners)).toMatchObject({ ownerCorrections: 0 });
    expect(one(rows, 'B', 'old_babo')).toMatchObject({ ownerCorrections: 0, owner: null });
  });

  it('counts every assistant row per room by the door it was read with, a kind-less one included', () => {
    const rows = [
      person('A', 'a1', 0, 'where is my order'),
      reply('A', 'a1', 10, 'support-reply'),
      reply('A', 'a1', 20, 'code-authored'),
      reply('A', 'a2', 30, null),
      reply('B', 'b1', 40, 'chat-sync'),
      reply('B', 'b1', 50, 'chat-sync'),
    ];
    expect(assistantRowsByDoor(rows)).toEqual([
      { room: 'A', door: 'code-authored', rows: 1 },
      { room: 'A', door: 'none', rows: 1 },
      { room: 'A', door: 'support-reply', rows: 1 },
      { room: 'B', door: 'chat-sync', rows: 2 },
    ]);
    expect(of(rows).map((r) => [r.room, r.kind, r.replies])).toEqual([
      ['A', 'room_session', 1],
      ['B', 'old_babo', 2],
    ]);
  });
});
