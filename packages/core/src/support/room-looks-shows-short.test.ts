// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/support/dated-reads.ts
// @direct-test-of packages/core/src/support/look-cards.ts
// @direct-test-of packages/core/src/support/reply-card.ts
// @direct-test-of packages/core/src/support/room-cards.ts
// @direct-test-of packages/core/src/support/room-conduct.ts
// @direct-test-of packages/core/src/support/reply-audit/code-lines.ts
// @direct-test-of packages/core/src/support/reply-audit/judge.ts
//
// ISS-1522 (owner 2026-12-02, AdminHub-Support, PGPrints mapping): the room agent answered in long
// paragraphs from code, read neither screenshot of the thread, and could not look at production. It
// is taught, in the text it reads as it acts, to look first, show the spot marked in a screenshot,
// read every picture the thread holds, say in one line what stops it looking, and be short. Each
// sentence is held here, so deleting one turns a test red; none of it blocks a reply.

import { describe, expect, it } from 'vitest';
import { ROOM_AGENT_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { actCard } from './act-cards.js';
import { earlierReadLine } from './dated-reads.js';
import { type AuditedReply, codeFindings } from './reply-audit/judge.js';
import { SHOW_HOW } from './room-conduct.js';

const flat = (s: string): string => s.split(/\s+/).join(' ');
const guide = flat(ROOM_AGENT_GUIDE.body);
const practice = (act: Parameters<typeof actCard>[0]) => actCard(act).practice.join(' ');
const situations = (act: Parameters<typeof actCard>[0]) =>
  actCard(act)
    .situations.map((s) => `${s.when} ${s.do} ${s.watch ?? ''}`)
    .join(' ');

describe('the room agent looks first, shows the marked spot and reads every picture (ISS-1522)', () => {
  it('the guide has it read every picture of the thread, a person’s screenshot first, from a list a tool hands it', () => {
    expect(guide).toContain(
      'read every picture the thread holds, not only the ones on the message in front of you',
    );
    expect(guide).toContain('support.image { thread } lists them all');
    expect(guide).toContain(
      "A person's screenshot is evidence and comes first, before anything you read in code",
    );
    expect(guide).toContain('One you cannot read, say so in one line');
  });

  it('the guide has it mark the spot, post the marked picture, and keep other people’s data out of it', () => {
    expect(guide).toContain(
      'mark the exact spot with support.look { thread, box, mark: { selector, kind: box | arrow | highlight, label? } }',
    );
    expect(guide).toContain(
      'post that picture with support.reply { thread, text, shots: [<its picture>] }',
    );
    expect(guide).toContain('The mark hides a password field and any element you name in blur');
    expect(guide).toContain('a picture showing one is never posted');
    expect(guide).toContain(
      'once that record landed say plainly that you have not seen the screen and that an illustrated guide follows in this thread',
    );
  });

  it('the guide has it say in one line what is missing where it cannot look, and never answer from code as if it saw', () => {
    expect(guide).toContain('Where you cannot look (no testing profile for that environment');
    expect(guide).toContain('say so in one line naming what is missing');
    expect(guide).toContain('code you read is never told as if you had seen the screen');
  });

  it('the guide, the cards and the brief line say a reply holds only what the person needs, and count no length', () => {
    expect(guide).toContain(
      'Say only what the person needs: a confirmation is one line, an explanation is bullets, a process or a screen is a picture or a small A → B → C flow with numbered steps',
    );
    expect(guide).toContain('No length is counted');
    expect(situations('reply')).toContain(
      'outcome first, only what they need in plain words (a line, bullets or numbered steps, a picture for a screen)',
    );
    expect(practice('audit')).toContain('short fails a reply with more than the person needs');
    expect(practice('audit')).toContain('never for its length');
    expect(SHOW_HOW).toContain(
      'look first (support.look), post the marked picture, then numbered steps',
    );
  });

  it('the look card teaches the mark and the one-line “cannot look”; the image card the thread’s list', () => {
    expect(practice('look')).toContain(
      'look again with mark { selector | at, kind: box | arrow | highlight, label?, blur? }',
    );
    expect(practice('look')).toContain('blur names every other customer’s data and token on it');
    expect(situations('look')).toContain(
      'say so in one line naming what is missing, never the thing anyway and never code read as if seen',
    );
    expect(situations('image')).toContain(
      'list every picture the thread holds with support.image { thread } and read each before you answer',
    );
    expect(situations('image')).toContain(
      'a person’s screenshot is evidence and comes before code',
    );
  });

  it('the turn note names the look and the thread’s pictures, not only a dated read', () => {
    const line = earlierReadLine(
      new Date('2026-12-01T10:00:00Z'),
      new Date('2026-12-02T10:00:00Z'),
    );
    expect(line).toContain(
      'never what a screen shows: for that, look at the screen first (support.look), and read every picture of the thread (support.image { thread }) before you answer',
    );
  });
});

describe('a reply’s length is no finding of the audit (owner 2026-12-04)', () => {
  const para =
    'The supplier flag was switched off, which hides the tab, so the mapping cannot be created until it is on again and that needs the admin to change it in the supplier settings page after which the tab comes back and the button with it for everyone. '.repeat(
      4,
    );

  // red before the fix: a paragraph past 3 lines was a `short` finding found by code
  it('a long paragraph that is compliant yields no short finding, in the audit or the replay', () => {
    const reply: AuditedReply = {
      text: para,
      roomKind: 'support',
      apiHosts: [],
    } as unknown as AuditedReply;
    expect(codeFindings(reply).filter((f) => f.line === 'short')).toEqual([]);
    expect(codeFindings({ ...reply, text: 'a\nb\nc\nd\ne\nf' })).toEqual([]);
  });
});
