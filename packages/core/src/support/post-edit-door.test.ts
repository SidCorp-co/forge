// Who may edit a bot message in place, read from the message's own record (ISS-1417): agenfold's
// 0.310.0 release-check report rewrote the room agent's answer, which no report may take.
// @direct-test-of packages/core/src/support/post-edit-door.ts

import { describe, expect, it } from 'vitest';
import { editAddsAsk } from './edit-tool.js';
import { type Editor, editRefusal } from './post-edit-door.js';
import type { ActionRow } from './store.js';

const PROJECT = 'p-agenfold';
const at = (n: number) => new Date(Date.UTC(2026, 10, 22, 9, n));

const row = (over: Partial<ActionRow>): ActionRow =>
  ({
    projectId: PROJECT,
    kind: 'reply',
    actorKind: 'session',
    tool: null,
    input: {},
    createdAt: at(38),
    ...over,
  }) as ActionRow;

const agentReply = row({});
const post = (input: Record<string, unknown>, n = 40) =>
  row({
    kind: 'routed',
    tool: 'master_post',
    input: { by: 'u-master', ...input },
    createdAt: at(n),
  });

const report: Editor = { kind: 'report', projectId: PROJECT, report: 'release 0.310.0' };
const oneVoice: Editor = { kind: 'one-voice' };
const own: Editor = { kind: 'own-post', projectId: PROJECT, by: 'u-master' };

const code = (refused: ReturnType<typeof editRefusal>) =>
  refused && !refused.ok ? refused.refusals[0]?.code : null;

describe('editRefusal', () => {
  it("refuses a report's edit of the room agent's reply, naming whose it is", () => {
    const refused = editRefusal([agentReply], 'JaLT7Xvfaf7BYQKMf', report);
    expect(code(refused)).toBe('SUPPORT_EDIT_NOT_ITS_OWN');
    expect(refused && !refused.ok ? refused.refusals[0]?.detail : '').toContain(
      "the room agent's reply",
    );
  });

  it("refuses a report's edit of a master's answer and of another report", () => {
    expect(code(editRefusal([post({})], 'm1', report))).toBe('SUPPORT_EDIT_NOT_ITS_OWN');
    expect(code(editRefusal([post({ report: 'release 0.308.0' })], 'm1', report))).toBe(
      'SUPPORT_EDIT_NOT_ITS_OWN',
    );
    // the same report made for another project is not this one's
    expect(
      code(editRefusal([post({ report: 'release 0.310.0', for: 'p-other' })], 'm1', report)),
    ).toBe('SUPPORT_EDIT_NOT_ITS_OWN');
  });

  it('lets a report update its own earlier post of the same report', () => {
    expect(editRefusal([post({ report: 'release 0.310.0' })], 'm1', report)).toBeNull();
  });

  it("lets one voice replace the agent's reply or a master's answer, never a report", () => {
    expect(editRefusal([agentReply], 'm1', oneVoice)).toBeNull();
    expect(editRefusal([post({})], 'm1', oneVoice)).toBeNull();
    expect(code(editRefusal([post({ report: 'release 0.310.0' })], 'm1', oneVoice))).toBe(
      'SUPPORT_EDIT_NOT_ITS_OWN',
    );
  });

  it('lets a master edit only the post that stands as its own, not one another voice replaced', () => {
    expect(editRefusal([post({})], 'm1', own)).toBeNull();
    // a master's post replaced the agent's reply: the message is that master's now
    expect(editRefusal([agentReply, post({})], 'm1', own)).toBeNull();
    // another master's post has since replaced it
    expect(code(editRefusal([post({}), post({ by: 'u-other' }, 45)], 'm1', own))).toBe(
      'SUPPORT_EDIT_NOT_ITS_OWN',
    );
    expect(code(editRefusal([agentReply], 'm1', own))).toBe('SUPPORT_EDIT_NOT_ITS_OWN');
  });

  // ISS-1535: the room agent edits its own reply, in its own room and thread, and nothing else
  it('lets the room agent edit its own reply in its own room and thread, and nothing else', () => {
    const mine: Editor = { kind: 'own-reply', roomId: 'room-1', thread: 't-1' };
    const reply = (over: Partial<ActionRow>) => row({ roomId: 'room-1', thread: 't-1', ...over });
    expect(editRefusal([reply({})], 'm1', mine)).toBeNull();
    // planted reds: another thread, another room, a master's post, a report, a message of no record
    expect(code(editRefusal([reply({ thread: 't-2' })], 'm1', mine))).toBe(
      'SUPPORT_EDIT_NOT_ITS_OWN',
    );
    expect(code(editRefusal([reply({ roomId: 'room-2' })], 'm1', mine))).toBe(
      'SUPPORT_EDIT_NOT_ITS_OWN',
    );
    expect(code(editRefusal([post({})], 'm1', mine))).toBe('SUPPORT_EDIT_NOT_ITS_OWN');
    expect(code(editRefusal([post({ report: 'release 0.310.0' })], 'm1', mine))).toBe(
      'SUPPORT_EDIT_NOT_ITS_OWN',
    );
    expect(code(editRefusal([], 'unknown', mine))).toBe('SUPPORT_EDIT_NOT_ITS_OWN');
    // a master's post replaced the reply: the message is the master's now, not the agent's
    expect(code(editRefusal([reply({}), post({})], 'm1', mine))).toBe('SUPPORT_EDIT_NOT_ITS_OWN');
    const refused = editRefusal([post({})], 'm1', mine);
    expect(refused && !refused.ok ? refused.refusals[0]?.detail : '').toContain(
      'the room agent, which edits only its own reply in thread t-1',
    );
  });

  it('refuses any edit of a message core holds no record of', () => {
    for (const editor of [report, oneVoice, own]) {
      expect(code(editRefusal([], 'unknown', editor))).toBe('SUPPORT_EDIT_NOT_ITS_OWN');
    }
  });
});

// @direct-test-of packages/core/src/support/edit-tool.ts
describe('an edit that adds a question or a choice (ISS-1709)', () => {
  it('is told apart from a typo fix', () => {
    expect(editAddsAsk('Export keeps the column.', 'Export keeps the column. Keep sizes?')).toBe(
      true,
    );
    expect(editAddsAsk('Choose.', 'Choose: (a) one (b) two')).toBe(true);
    expect(editAddsAsk('Export keeps the colum.', 'Export keeps the column.')).toBe(false);
    expect(editAddsAsk('Which one?', 'Which one, please?')).toBe(false);
    expect(editAddsAsk(null, 'Done.')).toBe(false);
  });
});
