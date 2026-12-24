/**
 * ISS-1741: a room session reads the sender's chat display name and the record's form of address, and
 * its brief says to use them as written, so thanhnh is never given a tone mark that is not theirs.
 *
 * @direct-test-of packages/core/src/support/prompt.ts
 * @direct-test-of packages/core/src/support/room-conduct.ts
 * @direct-test-of packages/core/src/integrations/rocketchat/ddp-client.ts
 */
import { describe, expect, it } from 'vitest';
import { parseStreamMessage } from '../integrations/rocketchat/ddp-client.js';
import { CALL_THEM_LINE, callThemOf, turnMessages } from './prompt.js';
import { roomConductLines } from './room-conduct.js';
import type { ActionRow } from './store.js';

const raw = (name?: string) => ({
  _id: 'm1',
  rid: 'r1',
  msg: 'hi',
  ts: { $date: 1 },
  u: { _id: 'u1', username: 'thanhnh', ...(name ? { name } : {}) },
});

const rowOf = (displayName?: string) =>
  ({
    id: 'a1',
    thread: 't1',
    externalId: 'm1',
    actorKind: 'member',
    actorKey: 'u1',
    actorLabel: 'thanhnh',
    input: { text: 'hi', ...(displayName ? { displayName } : {}) },
    output: null,
    createdAt: new Date(),
  }) as unknown as ActionRow;

const headOf = (text: string) =>
  JSON.parse(text.split('\n')[0] ?? '{}') as {
    from: { name: string; displayName?: string; address?: string; callThem: string };
  };

describe('the sender is read as the chat server wrote them', () => {
  it('reads u.name from the chat server as the display name, untouched', () => {
    expect(parseStreamMessage(raw('Nguyễn Hữu Thanh'))?.displayName).toBe('Nguyễn Hữu Thanh'); // i18n-allow: a Vietnamese name under test
    expect(parseStreamMessage(raw())?.displayName).toBeUndefined();
  });

  it('hands the session the display name beside the username', () => {
    const head = headOf(turnMessages([rowOf('Nguyễn Hữu Thanh')])); // i18n-allow: a Vietnamese name under test
    expect(head.from.name).toBe('thanhnh');
    expect(head.from.displayName).toBe('Nguyễn Hữu Thanh'); // i18n-allow: a Vietnamese name under test
    expect(head.from.displayName).not.toMatch(/Thành/); // i18n-allow: a Vietnamese name under test
  });

  it('hands none where the server gave none, so only @thanhnh is left to address', () => {
    const head = headOf(turnMessages([rowOf()]));
    expect(head.from).not.toHaveProperty('displayName');
    expect(head.from).not.toHaveProperty('address');
    expect(head.from.name).toBe('thanhnh');
  });

  it('hands the form of address the record holds', () => {
    const head = headOf(
      turnMessages(
        [rowOf('Nguyễn Hữu Thanh')], // i18n-allow: a Vietnamese name under test
        new Map(),
        null,
        new Map(),
        new Map([['thanhnh', 'anh Thanh']]),
      ),
    );
    expect(head.from.address).toBe('anh Thanh');
  });
});

describe('the one name to call them by (ISS-1741 c2: address empty, display name has no mark the agent added)', () => {
  const dn = 'Thanh Nguyen'; // i18n-allow: a name under test
  it('is the display name as written when no address is set', () => {
    expect(headOf(turnMessages([rowOf(dn)])).from.callThem).toBe(dn);
  });
  it('is the record address when one is set, over the display name', () => {
    const head = headOf(
      turnMessages([rowOf(dn)], new Map(), null, new Map(), new Map([['thanhnh', 'anh Thanh']])),
    );
    expect(head.from.callThem).toBe('anh Thanh');
  });
  it('is @username only when neither exists, and a blank address does not count', () => {
    expect(headOf(turnMessages([rowOf()])).from.callThem).toBe('@thanhnh');
    expect(callThemOf('  ', undefined, 'thanhnh')).toBe('@thanhnh');
  });
  it('is told at the top of the turn text and in the brief, with the marks left alone', () => {
    expect(CALL_THEM_LINE).toContain('from.callThem');
    expect(CALL_THEM_LINE).toContain('every mark as it is written');
    const line = roomConductLines('http://w').find((l) => l.includes('from.callThem')) ?? '';
    expect(line).toContain('`displayName` exactly as written');
    expect(line).toContain('@username');
    expect(line).toContain('never add or change a mark');
  });
});
