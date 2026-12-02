// @direct-test-of packages/core/src/guides/room-agent-guide.ts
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
import { ROOM_AGENT_GUIDE } from '../guides/room-agent-guide.js';
import { actCard } from './act-cards.js';
import { earlierReadLine } from './dated-reads.js';
import { longWindedIn, PARAGRAPH_MAX_CHARS } from './reply-audit/code-lines.js';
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
    expect(guide).toContain('never say a guide, a PDF or more pictures will follow');
  });

  it('the guide has it say in one line what is missing where it cannot look, and never answer from code as if it saw', () => {
    expect(guide).toContain('Where you cannot look (no testing profile for that environment');
    expect(guide).toContain('say so in one line naming what is missing');
    expect(guide).toContain('code you read is never told as if you had seen the screen');
  });

  it('the guide, the cards and the brief line say a reply is short', () => {
    expect(guide).toContain(
      'Short is the rule: a confirmation is one line, an explanation is bullets, a process is numbered steps or a small A → B → C flow, no paragraph runs past 3 lines, and a reply asks at most one question, as options with your recommendation',
    );
    expect(situations('reply')).toContain(
      'short (a line, bullets or numbered steps; one question)',
    );
    expect(practice('audit')).toContain(
      'short fails a paragraph past 3 lines or a second question',
    );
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

describe('a reply that is not short is named by the audit, never blocked (ISS-1522)', () => {
  const para =
    'The supplier flag was switched off, which hides the tab, so the mapping cannot be created until it is on again and that needs the admin to change it in the supplier settings page after which the tab comes back and the button with it for everyone. '.repeat(
      2,
    );

  it('names a paragraph past 3 lines, in prose or on four lines', () => {
    expect(para.length).toBeGreaterThan(PARAGRAPH_MAX_CHARS);
    expect(longWindedIn(para)).toMatch(/^a paragraph runs \d+ characters/);
    expect(longWindedIn('a\nb\nc\nd')).toMatch(/over 4 line\(s\)/);
  });

  it('passes one line, bullets, numbered steps and a short paragraph beside a list', () => {
    expect(longWindedIn('Done: the flag is on again.')).toBeNull();
    expect(
      longWindedIn(
        `The tab is gone because:\n\n- the flag is off\n- the profile is old\n- ${'x'.repeat(400)}`,
      ),
    ).toBeNull();
    expect(longWindedIn('1. Open Suppliers\n2. Switch the flag on\n3. Save')).toBeNull();
  });

  it('names a second question, but not the query string of a link', () => {
    expect(longWindedIn('Is it staging? Or production?')).toBe(
      'it asks 2 questions: ask one, as options with your recommendation',
    );
    expect(longWindedIn('Is it staging or production?')).toBeNull();
    expect(
      longWindedIn('See https://a.example/x?tab=2 and https://a.example/y?z=1 for it.'),
    ).toBeNull();
  });

  it('records it as the rubric’s short line, found by code, with why', () => {
    const reply: AuditedReply = {
      text: para,
      roomKind: 'support',
      apiHosts: [],
    } as unknown as AuditedReply;
    expect(codeFindings(reply).filter((f) => f.line === 'short')).toEqual([
      { line: 'short', why: expect.stringContaining('a paragraph runs'), by: 'code' },
    ]);
    expect(codeFindings({ ...reply, text: 'Done.' }).filter((f) => f.line === 'short')).toEqual([]);
  });
});
