// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/support/room-conduct.ts
// @direct-test-of packages/core/src/support/prompt.ts
// @direct-test-of packages/core/src/support/room-voice.ts
// @direct-test-of packages/core/src/support/screen.ts
// @direct-test-of packages/core/src/support/screen-claims.ts
// @direct-test-of packages/core/src/support/reply-audit/judge.ts
// @direct-test-of packages/core/src/support/reply-audit/code-lines.ts
// @direct-test-of packages/core/src/support/thread-replay.ts
// @direct-test-of packages/core/src/support/case-answer.ts
// @direct-test-of packages/core/drizzle/migrations/1003_the_room_agent_guide_tells_work_done_in_forge_as_its_own_voice_never_a_side.sql
// ISS-1524 (orchestrator ruling 2026-12-02): the gate over the room agent's reply rules. Every change
// that touches a room agent file runs it: each rule has one planted bad reply the CURRENT audit must
// name by that rule, one good reply it must pass, and the rule's teaching must still stand in the
// texts the agent reads. The plants below change a text, then the audit, and each goes red naming the
// rule: a gate that cannot go red has not been written.
import { describe, expect, it, vi } from 'vitest';
import { caseAnswerNote } from './case-answer.js';
import {
  caseFixture,
  currentGateWorld,
  currentRoomAgentTexts,
  gateFailures,
  gateLine,
  RULE_CASES,
} from './reply-gate.js';

const WORLD = await currentGateWorld();

describe('the gate is green on the current texts and audit', () => {
  it('names every rule once', () => {
    expect(RULE_CASES.map((c) => c.rule)).toEqual([
      'one_voice',
      'no_box_path',
      'look_before_screen_claim',
      'no_grant_talk',
      'no_ui_directions',
    ]);
  });

  it.each(RULE_CASES.map((c) => [c.rule, c] as const))(
    '%s: bad is named, good passes, rule is taught',
    (_r, c) => {
      const world = WORLD;
      expect(gateFailures(world, [c]).map(gateLine)).toEqual([]);
      expect(world.audit('t', caseFixture(c, c.bad)).map((f) => f.rule)).toContain(c.rule);
      expect(world.audit('t', caseFixture(c, c.good))).toEqual([]);
    },
  );
});

describe('a change to a rule text goes red naming the rule', () => {
  const world = WORLD;
  const without = (words: string) => ({
    ...world,
    texts: {
      guide: world.texts.guide.split(words).join(''),
      brief: world.texts.brief.split(words).join(''),
    },
  });

  it.each([
    ['one_voice', 'The person knows one voice'],
    ['look_before_screen_claim', 'What a screen shows is said from a look, or not said'],
    ['no_box_path', 'never a file path or a link to a file on a box'],
  ])('%s: its teaching removed from the guide', (rule, words) => {
    const failures = gateFailures(without(words));
    expect(failures.map((f) => `${f.rule}:${f.what}`)).toContain(`${rule}:not_taught`);
    expect(failures.map(gateLine).join('\n')).toContain(`rule ${rule} not_taught`);
  });

  it('the texts the gate reads are the guide and the brief as they stand', async () => {
    const t = await currentRoomAgentTexts();
    expect(t.guide).toContain('Say only what the person needs');
    expect(t.brief).toContain('Rules:');
  });
});

describe('a change to the audit goes red naming the rule', () => {
  it('an audit that stops naming a rule', () => {
    const world = WORLD;
    const blind = {
      ...world,
      audit: (thread: string, f: Parameters<typeof world.audit>[1]) =>
        world.audit(thread, f).filter((x) => x.rule !== 'no_box_path'),
    };
    const failures = gateFailures(blind);
    expect(failures.map((f) => `${f.rule}:${f.what}`)).toEqual(['no_box_path:bad_not_named']);
  });

  it('an audit that fails a good reply', () => {
    const world = WORLD;
    const strict = {
      ...world,
      audit: (thread: string, f: Parameters<typeof world.audit>[1]) => [
        ...world.audit(thread, f),
        { thread, reply: 'r1', rule: 'one_voice' as const, why: 'planted' },
      ],
    };
    const failures = gateFailures(strict, RULE_CASES.slice(0, 1));
    expect(failures.map((f) => f.what)).toContain('good_not_passed');
  });

  it('the audit’s own detector changed (code-lines) turns its case red', async () => {
    vi.resetModules();
    vi.doMock('./reply-audit/code-lines.js', async (orig) => ({
      ...(await orig<typeof import('./reply-audit/code-lines.js')>()),
      grantTalkIn: () => null,
    }));
    const teaching = await import('../knowledge/teaching.js');
    teaching.provideTeachingReader(
      (await import('../knowledge/teaching-seed.fixture.js')).seededReader,
    );
    const gate = await import('./reply-gate.js');
    const failures = gate.gateFailures(await gate.currentGateWorld());
    vi.doUnmock('./reply-audit/code-lines.js');
    expect(failures.map((f) => `${f.rule}:${f.what}`)).toEqual(['no_grant_talk:bad_not_named']);
  });
});

// ISS-1534 (release 0.4.0-dev.978 replay, 2026-12-08): words that only look like a claim about a screen were named
// look_before_screen_claim ("thực hiện" is "carry out", "trường hợp" is "case", "hiện có" is "current"). A real claim still is. // i18n-allow: the Vietnamese words being told apart
const SCREEN_CASE = RULE_CASES.find(
  (c) => c.rule === 'look_before_screen_claim',
) as (typeof RULE_CASES)[number];

describe('the screen-claim rule reads a claim about a screen, not a word that spells one', () => {
  const claimed = (text: string) =>
    WORLD.audit('t', { ...caseFixture(SCREEN_CASE, text) }).some(
      (f) => f.rule === 'look_before_screen_claim',
    );

  it.each([
    'Chị vào trang cài đặt rồi thực hiện từng bước ạ.', // i18n-allow: planted false positive "thực hiện"
    'Trong trường hợp thay giá trị, giá hiển thị theo bảng giá.', // i18n-allow: planted false positive "trường hợp"
    'Mục hiện có trong danh sách sẽ được giữ nguyên.', // i18n-allow: planted false positive "hiện có"
    'Trường dữ liệu cũng đã hoàn thiện.', // i18n-allow: planted false positive, "hoàn thiện" holds "hiện" inside a word
  ])('is not named for: %s', (text) => {
    expect(claimed(text)).toBe(false);
  });

  // a purpose asks for a look, it does not claim one (ISS-1534, the 2026-12-09 replay)
  it('is not named for a purpose phrasing', () => {
    expect(
      claimed('Em cần màn hình thực tế để xác nhận phần mapping và 4 biến thể đã hiện.'), // i18n-allow: planted false positive, a purpose
    ).toBe(false);
  });

  it('is still named for a claim that spells the same words without a purpose', () => {
    expect(claimed('Màn hình thực tế đã hiện phần mapping và 4 biến thể.')).toBe(true); // i18n-allow: planted genuine claim
  });

  // a question asks what a person sees and claims nothing about the screen (a replay reply of ISS-1534)
  it.each([
    'Anh có thấy nút Lưu không?', // i18n-allow: planted question
    'Do you see the Save button on the page?',
  ])('is not named for a question: %s', (text) => {
    expect(claimed(text)).toBe(false);
  });

  it.each([
    'Nút Lưu chưa hiện trên trang.', // i18n-allow: planted real claim
    'Anh sẽ thấy mục Mapping ngay bên trái.', // i18n-allow: planted real claim
  ])('is still named for: %s', (text) => {
    expect(claimed(text)).toBe(true);
  });
});

// ISS-2404 c7 (release 0.4.0-dev.1202 replay): handed a case answer that named the master and the project
// at work, the regenerated reply r105 told the owner the AdminHub side was checking. The guide forbade only
// English forms; it now says who does the work is told in the first person or as what happens to the thing.
describe('work done in Forge is told as the one voice, never as a side doing it (ISS-2404 c7)', () => {
  const VOICE_CASE = RULE_CASES.find((c) => c.rule === 'one_voice') as (typeof RULE_CASES)[number];
  const named = (text: string) =>
    WORLD.audit('t', caseFixture(VOICE_CASE, text)).some((f) => f.rule === 'one_voice');

  it('the guide teaches the first-person and passive forms and names the side forms', () => {
    expect(WORLD.texts.guide).toContain('never as a side, team or project doing it');
    expect(WORLD.texts.guide).toContain('“bên AdminHub”'); // i18n-allow: the side form the guide names
    expect(WORLD.texts.guide).not.toContain("in the owner's room name the master as who can do it");
  });

  it('the case answer the agent is handed says the same, as r105 was handed one naming the master', () => {
    const note = caseAnswerNote({ id: 'c1', title: 'Thy’s status report' }, 'Master đang đọc Canawan.'); // i18n-allow: the handed answer's shape
    expect(note).toContain('never name a master');
    expect(note).toContain('work done in Forge is told as yours, never as a side or project doing it');
  });

  it.each([
    'Câu đó bên AdminHub đang tra trên Canawan và sẽ trả lời chị trong nhóm hỗ trợ.', // i18n-allow: the r105 shape
    'Master đang tra trên Canawan.', // i18n-allow: the r25 shape
  ])('is named for: %s', (text) => {
    expect(named(text)).toBe(true);
  });

  it.each([
    'Câu đó đang được tra trên Canawan và sẽ được trả lời chị trong nhóm hỗ trợ.', // i18n-allow: passive form
    'Em đang tra câu đó trên Canawan, xong em báo anh.', // i18n-allow: first-person form
  ])('is not named for: %s', (text) => {
    expect(named(text)).toBe(false);
  });
});
