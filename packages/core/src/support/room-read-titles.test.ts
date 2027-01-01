// @direct-test-of packages/core/src/support/ops-reads.ts
// @direct-test-of packages/core/src/support/agent-threads.ts
// @direct-test-of packages/core/src/support/ops-release-holds.ts
// @direct-test-of packages/core/src/support/ops-feedback-read.ts
// @direct-test-of packages/core/src/support/promise-watch.ts
// ISS-1483 (dev.864): a title or a name a room read hands over is an agent's free text and can name the
// master; it goes through `titleWords`. The database-backed reads are poisoned end to end in
// tests/integration/support-agent-reads-e2e.test.ts; this file holds the word rule and a source guard
// for the reads that need a deeper world (in flight, a release hold).
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { actCard } from './act-cards.js';
import { KIND_LABEL, titleWords } from './room-read-words.js';
import { INTERNAL_WORDS, NAMES_THE_HAND } from './room-voice.js';

const HERE = dirname(fileURLToPath(import.meta.url));

describe('a title a room reads (ISS-1483)', () => {
  it('keeps a plain title, and reads the kind where the title names an internal hand', () => {
    expect(titleWords('Sign-in page', 'issue')).toBe('Sign-in page');
    for (const poison of [
      'A room agent and its master trade one-shot facts',
      'the orchestrator retries ISS-9999',
      'judge fails 9e174d4534ab',
      'the steward holds PAT_PROJECT_OUTSIDE_FENCE',
      'a qa run on the box',
    ]) {
      const said = titleWords(poison, 'issue');
      expect(said, poison).toBe('an issue');
      expect(NAMES_THE_HAND.test(said) || INTERNAL_WORDS.test(said)).toBe(false);
    }
    // a handle is taken out of a title that is otherwise plain
    expect(titleWords('Fix sign-in ISS-9999', 'issue')).not.toContain('ISS-9999');
  });

  it('labels no kind with a word the room rule itself would withhold', () => {
    for (const kind of Object.keys(KIND_LABEL) as (keyof typeof KIND_LABEL)[]) {
      const label = titleWords('the master, a judge and the runner', kind);
      expect(label, kind).toBe(KIND_LABEL[kind]);
      expect(NAMES_THE_HAND.test(label) || INTERNAL_WORDS.test(label), `${kind} label`).toBe(false);
    }
  });

  it('reads the Vietnamese words for a hand in a title as a hand', () => {
    for (const poison of [
      'Chuyển bên AdminHub xử lý', // i18n-allow: the Vietnamese title under test
      'Nhờ đội kỹ thuật xem lại', // i18n-allow: the Vietnamese title under test
      'master gửi lại job', // i18n-allow: the Vietnamese title under test
      'Trợ lý nội bộ trả lời sai', // i18n-allow: the Vietnamese title under test
      'Báo bên kỹ thuật', // i18n-allow: the Vietnamese title under test
      'Đội ngũ phát triển sửa', // i18n-allow: the Vietnamese title under test
    ]) {
      expect(titleWords(poison, 'issue'), poison).toBe('an issue');
    }
    // a plain Vietnamese title stays
    for (const plain of [
      'Đơn hàng hiện ngày giao', // i18n-allow: the Vietnamese title under test
      'Xuất báo cáo theo tuần', // i18n-allow: the Vietnamese title under test
      'Bên trái trang chủ', // i18n-allow: the Vietnamese title under test
    ]) {
      expect(titleWords(plain, 'issue'), plain).toBe(plain);
    }
  });
});

// The guard is DERIVED: it reads every non-test source file under support/ (the one directory every
// room act and room read lives in) and fails on a `.title`, `.name` or `.displayName` read that is
// neither routed through `titleWords`/`plainWords` on its line nor named in RAW_READS with the reason
// it is safe. A new file with a raw read goes red naming its file and line; an entry that no longer
// matches a line goes red too, so the list cannot rot into a blanket pass.
type Raw = { file: string; line: number; text: string };

/**
 * What a read is a read OF: the word before `.title`/`.name` (looking through `.value` of an outcome). A
 * `.title` is flagged on any receiver but a caller's own input; a `.name` or `.displayName` only on a
 * receiver that is a record a room reads (an issue, requirement, release, feedback, project, runner, box
 * or attachment), (a one-letter row is not seen: see the report on this guard).
 */
const READ = /([A-Za-z_$][\w$]*)(?:\??\.value)?\??\.(title|name|displayName)\b/g;
const RECORD_NAMED =
  /^(?:issues?|requirements?|req|releases?|feedback|fb|projects?|proj|runners?|box|boxes|device|devices|attachments?|att|files?|found|rows?|behind|carrying|connections?|binding)$/;
const OWN_WORDS = /^(?:input|args|err|error)$/;
const WORDED = /titleWords|plainWords|askWords/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = resolve(dir, e.name);
    if (e.isDirectory()) return sourceFiles(path);
    return /\.ts$/.test(e.name) && !/\.(?:test|fixture)\.ts$/.test(e.name) ? [path] : [];
  });
}

/** The lines of `source` that read a title or name raw: not a comment, not worded, not a non-record receiver. */
function rawReads(file: string, source: string): Raw[] {
  const out: Raw[] = [];
  let block = false;
  source.split('\n').forEach((line, i) => {
    const t = line.trim();
    if (block) {
      block = !t.includes('*/');
      return;
    }
    if (t.startsWith('/*')) {
      block = !t.includes('*/');
      return;
    }
    if (t.startsWith('//') || t.startsWith('*')) return;
    const code = line.replace(/\s\/\/ .*$/, '').replace(/'[^'\n]*'/g, "''");
    if (WORDED.test(code)) return;
    const flagged = [...code.matchAll(READ)].some(
      ([, receiver = '', prop]) =>
        !OWN_WORDS.test(receiver) && (prop === 'title' || RECORD_NAMED.test(receiver)),
    );
    if (!flagged) return;
    out.push({ file, line: i + 1, text: t });
  });
  return out;
}

const PRODUCT_DEBT_SCREEN =
  "the product-debt list (ISS-2336) served to the project's product screen and product door (project-status/routes.ts, product-door/project-tool.ts), a title a person reads there and never one a room is handed";

/** Reads reviewed as safe: `at` is a fragment of the line, `why` is what makes it not an agent's words about a record. */
const RAW_READS: { file: string; at: string; why: string }[] = [
  { file: 'product-debt-list.ts', at: 'title: t.title', why: PRODUCT_DEBT_SCREEN },
  { file: 'product-debt-list.ts', at: 'title: feedback.title', why: PRODUCT_DEBT_SCREEN },
  { file: 'product-debt-list.ts', at: 'title: issues.title', why: PRODUCT_DEBT_SCREEN },
  { file: 'product-debt-list.ts', at: 'title: requirements.title', why: PRODUCT_DEBT_SCREEN },
  { file: 'product-debt-list.ts', at: 'i.title, r.req_seq', why: PRODUCT_DEBT_SCREEN },
  { file: 'product-debt-list.ts', at: 'title: d.title', why: PRODUCT_DEBT_SCREEN },
  { file: 'product-debt-list.ts', at: 'title: r.title', why: PRODUCT_DEBT_SCREEN },

  {
    file: 'room-alarm.ts',
    at: 'title: alarm.title',
    why: "the alarm's own title, composed by core from a room id (room-unanswered.ts, room-unread.ts), never a record's title; it goes to an owner's bell, not into a room",
  },
  {
    file: 'master-draft-answered.ts',
    at: 'title: issues.title',
    why: 'a matching read: the issue title only feeds the word overlap that picks which owner ruling answers a draft; the line handed back is the ruling, never the title',
  },
  {
    file: 'master-draft-answered.ts',
    at: 'const held = wordsOf(',
    why: 'the same matching read: the title joins the ruling text as words to match, and is never shown',
  },
  {
    file: 'master-voice-push.ts',
    at: 'title: l.title,',
    why: "the master's own context read (ISS-1885): the title is data the master reasons from and answers in its own words, never a line a room reads (the pushed owed context, ISS-1885)",
  },
  {
    file: 'health.ts',
    at: '.selectDistinct({ id: projects.id, name: projects.name })',
    why: "the room's health read (roomHealth, MASTER_WAIT, ISS-2288 c178): a project's own display name says whose master owes a waiting message, on the health an admin or a master reads, never a line posted into a room",
  },
  {
    file: 'master-voice-reach.ts',
    at: 'name: projects.name,',
    why: 'the project name the master reach reads to decide whose master a note is owed to (ISS-1885, ISS-1965): matching data, never a line a room reads',
  },
  {
    file: 'master-voice-owed.ts',
    at: 'name: projects.name',
    why: "the master's owed cases (ISS-2207): the name of the project whose master already answered a message, data the master reads to leave the wait alone, never a line a room reads",
  },
  {
    file: 'master-context-linked.ts',
    at: 'title: feedback.title,',
    why: "the master's own context read (ISS-1885): the title is data the master reasons from and answers in its own words, never a line a room reads, and a title worded to 'an issue' would take from it what it came to read",
  },
  {
    file: 'master-context-linked.ts',
    at: 'title: l.title,',
    why: "the master's own context read (ISS-1885): the title is data the master reasons from and answers in its own words, never a line a room reads, and a title worded to 'an issue' would take from it what it came to read",
  },
  {
    file: 'master-context-linked.ts',
    at: 'title: n.title,',
    why: "the master's own context read (ISS-1885): the title is data the master reasons from and answers in its own words, never a line a room reads, and a title worded to 'an issue' would take from it what it came to read",
  },
  {
    file: 'master-context.ts',
    at: 'title: r.title,',
    why: "the master's own context read (ISS-1885): the title is data the master reasons from and answers in its own words, never a line a room reads, and a title worded to 'an issue' would take from it what it came to read",
  },
  {
    file: 'owed-named.ts',
    at: 'isKeepMovingTitle(c.title)',
    why: 'only matches the case title against the keep-moving title to mark the nudge; the title is never shown to a room',
  },
  {
    file: 'case-untold.ts',
    at: 'title: cases.title',
    why: "selects a resolved case's title only for the master's brief (masters/owed-cases.ts:casesUntoldLine, ISS-2391), which names the case to its master; it never reaches a room",
  },
  {
    file: 'case-answer.ts',
    at: 'title: cases.title',
    why: "selects the case's title only to hand it to caseAnswerNote, which words it through titleWords before the agent reads it",
  },
  {
    file: 'file-read.ts',
    at: 'file.name.slice(0, 80)',
    why: "the name a member gave the file they uploaded to this room (ISS-2288), quoted back to that room's agent to say which file it could not read; a person's own words, never an agent's title",
  },
  {
    file: 'file-read.ts',
    at: 'name: file.name,',
    why: "the uploaded file's own name a member gave it in this room (ISS-2288), handed to the agent reading that file; a person's own words, never an agent's title",
  },
  {
    file: 'case-answer.ts',
    at: 'title: msg.title',
    why: 'passes the selected title straight to caseAnswerNote, which words it through titleWords before the agent reads it',
  },
  {
    file: 'room-search.ts',
    at: 'SELECT c.id, c.title',
    why: 'selects the case title in SQL; the hit built from it words the title through titleWords before the agent reads it',
  },
  {
    file: 'room-search.ts',
    at: 'sql`c.title`',
    why: 'matches the search words against the case title in SQL; the title itself is never handed on from the match',
  },
  {
    file: 'stall.ts',
    at: 'isKeepMovingTitle(c.title)',
    why: "tells the project's keep-moving case from another by its title, to leave it out of the stalls: never said to anyone",
  },
  {
    file: 'keep-moving.ts',
    at: 'c.title === title',
    why: "compared with the title this file itself gave the project's keep-moving case, to find that case: never said to anyone",
  },
  {
    file: 'reply-attachments.ts',
    at: 'card.title',
    why: "the agent's own card title or field, shown as the attachment the agent chose: no record's title, scrubbed for the room before it gets here",
  },
  {
    file: 'reply-attachments.ts',
    at: 'f.title',
    why: "the agent's own card title or field, shown as the attachment the agent chose: no record's title, scrubbed for the room before it gets here",
  },
  {
    file: 'reply-card-screen.ts',
    at: 'card.title',
    why: 'the card the room agent itself wrote for its reply (ISS-1562): its own words, screened for the room by scrubbedForRoom before it is drawn',
  },
  {
    file: 'reply-card-screen.ts',
    at: 'f.title',
    why: 'the card the room agent itself wrote for its reply (ISS-1562): its own words, screened for the room by scrubbedForRoom before it is drawn',
  },
  {
    file: 'file-text.ts',
    at: 'file.name',
    why: "an uploaded file's name, read by its own room agent as data inside the untrusted frame",
  },
  {
    file: 'files.ts',
    at: 'file.name',
    why: "an uploaded file's name, written onto the issue or feedback item it is attached to, never said to a room",
  },
  {
    file: 'ability-acts.ts',
    at: 'bound.binding.label',
    why: 'the argument of a titleWords call that opens on the line above',
  },
  {
    file: 'master-post-images.ts',
    at: 'att.name',
    why: "an attachment's file name handed to the project's master, never to a room",
  },
  {
    file: 'owner-credential.ts',
    at: 'found.name',
    why: "a support-api binding's name, written by the project admin as config; not a title an agent wrote",
  },
  {
    file: 'owner-rule-act.ts',
    at: 'rule.title',
    why: "the owner's own ruling input echoed back to the owner, not a record read for a room",
  },
  {
    file: 'promise-rules.ts',
    at: 'f.title',
    why: "arrives already worded: promise-watch.ts passes the issue's title through titleWords",
  },
  {
    file: 'promise-watch.ts',
    at: 'issues.title',
    why: 'the column select; its read below goes through titleWords',
  },
  {
    file: 'promise.ts',
    at: 'title: issues.title',
    why: 'the column select; every use below goes through titleWords',
  },
  {
    file: 'reply-audit/audit.ts',
    at: 'conversations.title',
    why: "the reply audit reads threads for the project's own review, and nothing it reads is said to a room",
  },
  {
    file: 'reply-audit/audit.ts',
    at: 'thread?.title',
    why: "the reply audit reads threads for the project's own review, and nothing it reads is said to a room",
  },
  {
    file: 'reply-audit/self-audit.ts',
    at: 'issue.title',
    why: "the reply audit reads issues for the project's own review, and nothing it reads is said to a room",
  },
  {
    file: 'wait-reminder.ts',
    at: ': reminder not sent',
    why: "the title of the sweep's own job record for the project, read in Forge and never said to a room",
  },
  {
    file: 'wait-reminder.ts',
    at: 'name: projects.name',
    why: "the column select; its one use in the room's brief goes through titleWords",
  },
  {
    file: 'owner-notice.ts',
    at: 'name: projects.name',
    why: "the column select; its one use in the owner notice's note goes through titleWords",
  },
  {
    file: 'reply-replay-store.ts',
    at: 'title: knowledgeEntries.title',
    why: 'the glossary titles read to mask names in a fixture export; they reach no room',
  },
  {
    file: 'reply-replay-store.ts',
    at: 'return [r.title',
    why: 'the glossary titles handed to the fixture name-mask; they reach no room',
  },
];

describe('every title and name a support file reads is worded for a room (ISS-1483)', () => {
  const files = sourceFiles(HERE);

  it('finds the support files it guards', () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((f) => f.endsWith('/promise.ts'))).toBe(true);
  });

  it('has no raw read outside the reviewed list, and no reviewed entry that matches nothing', () => {
    const rel = (f: string) => relative(HERE, f);
    const hits = files.flatMap((f) => rawReads(rel(f), readFileSync(f, 'utf8')));
    const unreviewed = hits.filter(
      (h) => !RAW_READS.some((r) => r.file === h.file && h.text.includes(r.at)),
    );
    expect(
      unreviewed.map((h) => `${h.file}:${h.line} ${h.text.slice(0, 100)}`),
      'a title or name read raw: pass it through titleWords/plainWords, or review it into RAW_READS with why',
    ).toEqual([]);
    const stale = RAW_READS.filter(
      (r) => !hits.some((h) => h.file === r.file && h.text.includes(r.at)),
    );
    expect(stale, 'a reviewed read that no line matches any more').toEqual([]);
    for (const r of RAW_READS) expect(r.why.length, `${r.file} ${r.at}`).toBeGreaterThan(15);
  });

  it('goes red on a planted raw title read, naming its file and line', () => {
    const planted = rawReads(
      'planted.ts',
      ['const a = 1;', 'export const say = (issue: I) => issue.title;', ''].join('\n'),
    );
    expect(planted).toEqual([
      { file: 'planted.ts', line: 2, text: expect.stringContaining('issue.title') },
    ]);
    expect(
      rawReads('planted.ts', "export const say = (i: I) => titleWords(i.title, 'issue');\n"),
    ).toEqual([]);
    expect(rawReads('planted.ts', '// the issue.title is said\n/* issue.name */\n')).toEqual([]);
  });
});

// ISS-1534: AdminHub-Support told its owner it "read the site read-only" and that "a technical-debt item
// was recorded": both are internal steps the brief and the cards taught in those words.
describe('the room brief and its read cards teach no internal step to say (ISS-1534)', () => {
  it('planted: the read card says how you looked is not said', () => {
    const read = JSON.stringify(actCard('read'));
    expect(read, 'ROOM_INTERNAL_STEP: the read card says read-only').not.toMatch(/read-only/i);
    expect(read).toMatch(/not said to them/);
    expect(
      JSON.stringify(actCard('releases')),
      'ROOM_DECISION_NO_RECOMMENDATION: the releases card lets a decision be asked bare',
    ).toMatch(/recommend/);
  });
});
