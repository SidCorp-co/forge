// @direct-test-of packages/core/src/support/reply-audit/hard-shape.ts
// @direct-test-of packages/core/src/support/reply-audit/judge.ts
// @direct-test-of packages/core/src/support/ops-prompt.ts
// @direct-test-of packages/core/src/messaging/mention-text.ts
// ISS-1955 (owner 2026-12-18, Babo's posts in the sid-growth thread): a long reply, an option menu put
// to the owner on a reversible recommended choice, and a doubled mention each fail the reply audit by
// name; the operations brief teaches the shape; core adds no second mention of a person.

import { describe, expect, it } from 'vitest';
import { addressedText, doubledMentionIn } from '../../messaging/mention-text.js';
import { operationsBrief } from '../ops-prompt.js';
import { type AuditedReply, judgeReply } from './judge.js';

const reply = (text: string, roomKind: AuditedReply['roomKind'] = 'operations'): AuditedReply => ({
  text,
  roomKind,
  apiHosts: [],
});
const failed = (text: string, roomKind?: AuditedReply['roomKind']) =>
  judgeReply(reply(text, roomKind), []).findings;

describe('the operations reply keeps its hard shape, and the audit names each break (ISS-1955)', () => {
  const long = [
    'I reread last night’s thread.',
    'Background: the slot was never assigned.',
    'Then I checked two more places.',
    'Both are fine.',
    'Last, I noted it on the record.',
  ].join('\n');

  it('fails a reply of more than 3 lines on `short`, and passes one of 3', () => {
    const found = failed(long);
    expect(found.map((f) => f.line)).toEqual(['short']);
    expect(found[0]?.why).toContain('5 lines, the bar is 3');
    expect(failed(long.split('\n').slice(0, 3).join('\n'))).toEqual([]);
  });

  it('fails one wrapped paragraph past the character bar, and a user room is left to its own rubric', () => {
    expect(failed('x'.repeat(500)).map((f) => f.line)).toEqual(['short']);
    expect(failed(long, 'support')).toEqual([]);
  });

  it('fails a menu on a reversible recommended choice on `decides_reversible`', () => {
    const menu =
      'Anh ơi, varnish cho forge-ops: 1) thêm vào job deploy, 2) để ngoài. Em đề xuất 1 vì cache đang trống.'; // i18n-allow: a quoted post
    const found = failed(menu);
    expect(found.map((f) => f.line)).toEqual(['decides_reversible']);
    expect(found[0]?.why).toContain('options 1/2 with a recommended one');
    expect(
      failed('Which one: (a) blue, (b) green. I would go with (a).').map((f) => f.line),
    ).toEqual(['decides_reversible']);
  });

  it('lets a menu stand where the act cannot be undone, or no option is recommended, or none is listed', () => {
    expect(
      failed('Drop the table in production? (1) drop it, (2) keep it. I recommend (2).'),
    ).toEqual([]);
    expect(
      failed('Two ways: (1) rename the column, (2) add a new one. Which do you want?'),
    ).toEqual([]);
    expect(
      failed('Done: the default is 1 hour. I recommend 1 hour; undo with the setting.'),
    ).toEqual([]);
  });

  it('fails a doubled mention on `one_mention` in any room, and one mention passes', () => {
    for (const kind of ['operations', 'support'] as const) {
      const found = failed('@roto @roto the import is done.', kind);
      expect(found.map((f) => f.line)).toEqual(['one_mention']);
      expect(found[0]?.why).toContain('@roto more than once');
    }
    expect(failed('@roto the import is done, @thanhnh has the file.')).toEqual([]);
    expect(failed('mail me at a@roto.dev or a@roto.dev')).toEqual([]);
  });
});

describe('core adds no second mention (ISS-1955)', () => {
  it('addresses a post once, and leaves one that already mentions the person as written', () => {
    expect(addressedText('done', 'roto')).toBe('@roto done');
    expect(addressedText('@roto done', 'roto')).toBe('@roto done');
    expect(addressedText('done, @Roto', 'roto')).toBe('done, @Roto');
    expect(addressedText('@thanhnh done', 'roto')).toBe('@roto @thanhnh done');
    expect(doubledMentionIn(addressedText('@roto done', 'roto'))).toBeNull();
  });
});

describe('the operations brief teaches the shape (ISS-1955)', () => {
  const brief = operationsBrief({
    role: { name: 'Babo', persona: 'persona', grants: [] } as never,
    scope: 'forge',
    reach: [],
  });
  it('carries the first-line, 3-line, no-menu-on-a-reversible-choice and one-mention rules', () => {
    expect(brief).toContain('the outcome or the ask in the FIRST line; at most 3 lines in all');
    expect(brief).toContain('take it, do it, and report the result with how to undo it');
    expect(brief).toContain(
      'only for an act that cannot be undone, or where you have no recommendation',
    );
    expect(brief).toContain('one @ per person per post');
    expect(brief).not.toContain('be short;');
  });
});
