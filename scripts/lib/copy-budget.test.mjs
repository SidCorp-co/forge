// @direct-test-of scripts/check-copy-budget.mjs
// @direct-test-of .forge/conformance.json
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  everyCopyOf,
  faults,
  fieldSentencesOf,
  inlineCopyOf,
  inlineFaults,
  keyEndsWith,
  keyedMapsOf,
  kindOf,
  overBudget,
  returnedCopyOf,
  sentencesOf,
  wordsOf,
} from './copy-budget.mjs';

const CFG = {
  budget: 12,
  refusalBudget: 20,
  emptyBudget: 2,
  refusalKeys: new Set(['x.refusal.moved', 'x.deleteMessage', 'masters.refusal.slots']),
  emptySegments: /^(empty|empty[A-Z]\w*|none|no[A-Z]\w*)$/,
  explainSegments: /^(hint|\w*Hint|intro|\w*Effect|emptyMessage)$/,
};
const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
const entry = (key, text, file = 'a/copy.json') => ({ file, key, text });
const refusedKeys = (...e) => [...overBudget(e, CFG).keys()].sort();

describe('an empty state in a source file or behind a placeholder (REQ-43 BC-6, ISS-496 round 3)', () => {
  // What check-copy-budget.mjs reads a source file with: length only, but the empty lead on.
  const SOURCE = { ...LIVE, emptySegments: /(?!)/, explainSegments: /(?!)/, explainShapes: [] };
  const refusedIn = (src) => [...overBudget(everyCopyOf(src, 'a/x.ts'), SOURCE).values()];
  it('refuses a planted lowercase "no …" constant in a source file, which passed at ten words', () => {
    const [o] = refusedIn('export const A = "no verdict has been recorded on this criterion yet";');
    expect(o).toMatchObject({ kind: 'empty', budget: 2, words: 9 });
    expect(refusedIn('export const B = "not yet recorded";')).toHaveLength(1);
    expect(
      refusedIn('export const C = "no live master session on any box serves this";'),
    ).toHaveLength(1);
  });
  it('lets a source empty state of two words through', () => {
    expect(refusedIn('export const A = "No verdict";\nexport const B = "Unrecorded";')).toEqual([]);
  });
  it('counts a placeholder in an empty state as two words, so "No {picture}" is a template refused', () => {
    expect(wordsOf('No {picture}', 2)).toBe(3);
    expect(liveRefused(entry('requirements.picture.empty', 'No {picture}'))).toEqual([
      'requirements.picture.empty:empty',
    ]);
    expect(liveRefused(entry('requirements.picture.none.flow', 'No flow'))).toEqual([]);
  });
  it('leaves the hover line of a state its twelve words, whatever it starts on', () => {
    expect(
      liveRefused(
        entry('label.hintBcVerdict.gap', 'no issue criterion traces to it and no verdict'),
      ),
    ).toEqual([]);
  });
});

describe('wordsOf', () => {
  it('counts each placeholder as one word, however it expands', () => {
    expect(wordsOf('Moved {count} issues to {status}')).toBe(5);
    expect(wordsOf('{{current}} / {{total}}')).toBe(3);
  });
  it('is not fooled by runs of whitespace or a blank string', () => {
    expect(wordsOf('  a   b\n c ')).toBe(3);
    expect(wordsOf('')).toBe(0);
  });
});

describe('kindOf', () => {
  const kind = (key, text = 'Runs') => kindOf(key, text, CFG).kind;
  it('reads an explanation and an empty state from the last segment only', () => {
    expect(kind('x.views.hint')).toBe('explain');
    expect(kind('x.hint.title')).toBe('copy');
    expect(kind('x.list.none')).toBe('empty');
    expect(kind('x.none.title')).toBe('copy');
  });
  it('reads a refusal from the listed keys alone, never from a name (REQ-43 BC-1)', () => {
    expect(kind('x.refusal.moved')).toBe('refusal');
    expect(kind('label.hintThreadStatus.failed')).toBe('copy');
    expect(kind('x.deviceRefused')).toBe('copy');
    expect(kind('x.revoked')).toBe('copy');
    expect(keyEndsWith('x.emptyHint', CFG.explainSegments)).toBe(true);
  });
  it('lets an explanation win, so an empty state that explains is refused, not budgeted', () => {
    expect(kind('x.emptyMessage')).toBe('explain');
    expect(kind('x.refusal.hint')).toBe('explain');
  });
});

// The shapes and the empty lead the repository declares, read from .forge/conformance.json, so a
// pattern weakened there turns these red rather than a copy of it kept here.
const DECLARED = JSON.parse(
  readFileSync(new URL('../../.forge/conformance.json', import.meta.url), 'utf8'),
).checkers['copy-budget'];
const LIVE = {
  ...CFG,
  refusalKeys: new Set([...DECLARED.refusalKeys, 'x.refusal.access']),
  emptySegments: new RegExp(DECLARED.emptySegments),
  explainSegments: new RegExp(DECLARED.explainSegments),
  emptyLead: new RegExp(DECLARED.emptyLead),
  explainShapes: DECLARED.explainShapes.map(({ name, pattern }) => ({
    name,
    pattern: new RegExp(pattern),
  })),
  glossShapes: DECLARED.glossShapes.map(({ name, pattern }) => ({
    name,
    pattern: new RegExp(pattern),
  })),
  emptyShapes: DECLARED.emptyShapes.map(({ name, pattern }) => ({
    name,
    pattern: new RegExp(pattern),
  })),
};
const liveRefused = (...e) => [...overBudget(e, LIVE).values()].map((o) => `${o.key}:${o.kind}`);

describe('kindOf by text — a sentence explains whatever key it sits under (REQ-43 BC-4, BC-6)', () => {
  // Each string a release judge read on forge-dev 0.4.0-dev.268, under the key it was served from:
  // on 840ffd104 the gate read all of them as plain copy and passed them.
  const served = [
    [
      'settings.project.testing.summary',
      'Who a run signs in as, per environment. Values are never shown.',
    ],
    [
      'settings.project.raw.documentsSummary',
      'What every tab reads its fields from. Edit with care.',
    ],
    ['settings.project.env.liveOutside', 'Not tracked: it goes live outside Forge'],
    ['feedback.progress.state.drafted', 'Not started: its issues are drafts'],
    ['runners.master.toStop', 'To stop one, run'],
  ];
  it('refuses each explaining line the judge saw, as an explanation', () => {
    expect(liveRefused(...served.map(([k, t]) => entry(k, t)))).toEqual(
      served.map(([k]) => `${k}:explain`),
    );
  });
  it('holds each empty state the judge saw to two words', () => {
    expect(
      liveRefused(
        entry('releases.bannerNothingOwed', 'Nothing is owed on it.'),
        entry('settings.project.testing.usedNowhere', 'No environment uses it'),
      ),
    ).toEqual(['releases.bannerNothingOwed:empty', 'settings.project.testing.usedNowhere:empty']);
  });
  it('reads a lowercase "no … yet" and a "Not … yet" as an empty state, a word or two (REQ-43 BC-6)', () => {
    expect(
      liveRefused(
        entry('a.unused', "no project uses another's contract yet"),
        entry('a.pass', 'no pass recorded yet'),
        entry('a.note', 'no note yet'),
        entry('a.channel', 'Not recorded yet'),
      ),
    ).toEqual(['a.unused:empty', 'a.pass:empty', 'a.note:empty', 'a.channel:empty']);
    expect(liveRefused(entry('a.channel', 'Not recorded'), entry('a.note', 'No note'))).toEqual([]);
  });
  it('refuses the same sentence under a plain key as under an explaining one', () => {
    const line = 'Who a run signs in as, per environment. Values are never shown.';
    expect(liveRefused(entry('x.summaryHint', line), entry('x.summary', line))).toEqual([
      'x.summaryHint:explain',
      'x.summary:explain',
    ]);
  });
  it('lets a state through: a value after a colon, one sentence, a CODE, an abbreviation, a short empty', () => {
    expect(
      liveRefused(
        entry('a.running', 'Running: {n} of {total} issues in progress'),
        entry('a.checks', 'Checks: {passed} met, {open} open'),
        entry('a.merged', 'Merged into {into} as {sha}.'),
        entry('a.placeholder', 'e.g. CI deploy token'),
        entry('a.notJudged', 'Not judged'),
        entry('a.rule', 'CONTRACT_WAIT_UNSETTLED: waits on a contract version not yet approved'),
        entry('a.nothing', 'Nothing'),
        entry('a.runs', 'No runs'),
        entry('a.choose', 'Why it goes back'),
      ),
    ).toEqual([]);
  });
  it('keeps a refusal its second sentence, since it says what was wrong and then what to do', () => {
    expect(
      liveRefused(entry('x.refusal.access', 'No access to this project. Ask an admin.')),
    ).toEqual([]);
  });
  it('names the shape an explanation took and what to do', () => {
    expect(
      faults(
        overBudget(
          [
            entry(
              'releases.trainNonePlanned',
              'No release planned. Issues queue at Awaiting release.',
            ),
          ],
          LIVE,
        ),
      ),
    ).toEqual([
      'a/copy.json · releases.trainNonePlanned: "No release planned. Issues queue at Awaiting release." explains (a second sentence); keep the state, delete the explanation',
    ]);
  });
});

describe('overBudget', () => {
  it('passes 12 words and refuses 13', () => {
    const over = overBudget([entry('a.ok', words(12)), entry('a.long', words(13))], CFG);
    expect([...over.keys()]).toEqual(['a/copy.json::a.long']);
    expect(over.get('a/copy.json::a.long')).toMatchObject({
      kind: 'copy',
      words: 13,
      budget: 12,
    });
  });
  it('allows a refusal or confirmation 20 and no more, by its key path', () => {
    expect(
      refusedKeys(
        entry('x.refusal.moved', words(20)),
        entry('x.parkRefused', words(21)),
        entry('x.deleteMessage', words(20)),
        entry('x.label', words(20)),
      ),
    ).toEqual(['a/copy.json::x.label', 'a/copy.json::x.parkRefused']);
  });
  it('holds an empty state to two words', () => {
    expect(
      refusedKeys(
        entry('x.empty', 'No runs'),
        entry('x.noMatch', 'No issues match'),
        entry('x.none', 'None'),
      ),
    ).toEqual(['a/copy.json::x.noMatch']);
  });
  it('refuses an explaining string at any length, and a blank one at none', () => {
    expect(
      refusedKeys(
        entry('x.views.hint', 'Short'),
        entry('x.intro', words(30)),
        entry('x.blankHint', ''),
      ),
    ).toEqual(['a/copy.json::x.intro', 'a/copy.json::x.views.hint']);
  });
  it('refuses a line saying what a setting does, however short', () => {
    expect(refusedKeys(entry('x.nameEffect', 'Shown everywhere'))).toEqual([
      'a/copy.json::x.nameEffect',
    ]);
  });
});

describe('faults', () => {
  const linesOf = (...e) => faults(overBudget(e, CFG));
  it('is silent when every string holds its budget', () => {
    expect(linesOf(entry('k', words(12)), entry('k.empty', 'Nothing'))).toEqual([]);
  });
  it('names file, key, count and budget for a long string', () => {
    const [f] = linesOf(entry('k.new', words(13), 'f/copy.json'));
    expect(f).toBe('f/copy.json · k.new: 13 words, budget 12 for a copy string');
  });
  it('names the empty-state budget for a long empty state', () => {
    expect(linesOf(entry('k.none', 'No runs yet'))[0]).toContain(
      '3 words, budget 2 for an empty state',
    );
  });
  it('tells an explaining string to go, not to shrink', () => {
    expect(linesOf(entry('k.hint', 'Who can read this'))[0]).toContain(
      'refused at any length; delete it, or change the control',
    );
  });
  it('lists refusals sorted by file and key, so a run reads the same order twice', () => {
    const lines = linesOf(
      entry('b', words(13), 'z/copy.json'),
      entry('a', words(13), 'a/copy.json'),
    );
    expect(lines.map((l) => l.split(' · ')[0])).toEqual(['a/copy.json', 'z/copy.json']);
  });
});

describe('sentencesOf — the sentences core writes for pages (REQ-43 BC-11)', () => {
  const FILE = 'packages/contracts/src/said-keys.ts';
  const registry = (body) =>
    `import type { SaidEntry } from "./said.js";\n\nexport const SAID = {\n${body}\n} as const satisfies Record<string, SaidEntry>;\n`;

  it('reads each English template of the registry, keyed as core says it', () => {
    const read = sentencesOf(
      registry(
        '\t"runs.holder.queued": { en: "no holder yet: the run is queued" },\n\t"standing.who.named": { en: "{name}", vars: { name: "name" } },',
      ),
      FILE,
      'SAID',
    );
    expect(read).toEqual([
      {
        file: FILE,
        key: 'runs.holder.queued',
        text: 'no holder yet: the run is queued',
        said: new Set(),
      },
      { file: FILE, key: 'standing.who.named', text: '{name}', said: new Set() },
    ]);
  });

  it('refuses a planted over-budget sentence and an explaining one by file and key', () => {
    const read = sentencesOf(
      registry(
        `\t"runs.rule.long": { en: "${words(13)}" },\n\t"masters.refusal.slots": { en: "${words(20)}" },\n\t"integrations.health.autoflow.mintHint": { en: "sign in" },`,
      ),
      FILE,
      'SAID',
    );
    expect(faults(overBudget(read, CFG))).toEqual([
      `${FILE} · integrations.health.autoflow.mintHint: a string that explains a section, a button or who can see something is refused at any length; delete it, or change the control`,
      `${FILE} · runs.rule.long: 13 words, budget 12 for a copy string`,
    ]);
  });

  it('refuses by name a registry it cannot read whole, since a skipped sentence is never held', () => {
    expect(() => sentencesOf(registry('\t"a.b": { en: `${x}` },'), FILE, 'SAID')).toThrow(
      /a\.b: its `en` must be a string literal/,
    );
    expect(() => sentencesOf(registry('\t"a.b": shared,'), FILE, 'SAID')).toThrow(
      /a\.b: an entry of SAID must be/,
    );
    expect(() => sentencesOf(registry(''), FILE, 'OTHER')).toThrow(/declares no `const OTHER/);
    expect(() => sentencesOf(registry(''), FILE, 'SAID')).toThrow(/declares no sentence/);
  });
});

describe('fieldSentencesOf — sentences held as fields of records (REQ-43 BC-11)', () => {
  const FILE = 'packages/contracts/src/checklist-registry.ts';
  const FIELDS = new RegExp(DECLARED.sentences.find((r) => r.file === FILE).fields);
  const checklist = (question) =>
    `export const C = defineChecklist({\n\tid: "feedback_triage",\n\ttitle: "Feedback triage",\n\tquestions: [\n\t\t${question},\n\t],\n});\n`;

  it('reads each sentence a record holds, keyed by the ids around it', () => {
    const read = fieldSentencesOf(
      checklist(
        '{ id: "kind", prompt: "What kind is it?", fix: `Answer "${NONE}".`, answer: { kind: "text" } }',
      ),
      FILE,
      FIELDS,
    );
    expect(read).toEqual([
      { file: FILE, key: 'feedback_triage.title', text: 'Feedback triage' },
      {
        file: FILE,
        key: 'feedback_triage.kind.prompt',
        text: 'What kind is it?',
      },
      { file: FILE, key: 'feedback_triage.kind.fix', text: 'Answer "{x}".' },
    ]);
  });
  it('refuses a planted 40-word fix by its record, which the gate read as nothing on 840ffd104', () => {
    const read = fieldSentencesOf(
      checklist(`{ id: "kind", prompt: "What kind is it?", fix: "${words(40)}" }`),
      FILE,
      FIELDS,
    );
    expect(faults(overBudget(read, LIVE))).toEqual([
      `${FILE} · feedback_triage.kind.fix: 40 words, budget 12 for a copy string`,
    ]);
  });
  it('leaves a label named from another declaration, and refuses one it cannot read', () => {
    expect(
      fieldSentencesOf(
        checklist('{ id: "k", label: LABELS[value], prompt: "Which?" }'),
        FILE,
        FIELDS,
      ),
    ).toEqual([
      { file: FILE, key: 'feedback_triage.title', text: 'Feedback triage' },
      { file: FILE, key: 'feedback_triage.k.prompt', text: 'Which?' },
    ]);
    expect(() =>
      fieldSentencesOf(checklist('{ id: "k", fix: "Pick " + one }'), FILE, FIELDS),
    ).toThrow(/feedback_triage\.k\.fix: a `fix` must be a string written here/);
    expect(() => fieldSentencesOf('export const C = {};', FILE, FIELDS)).toThrow(
      /the scan read nothing/,
    );
  });
});

describe('inlineCopyOf — copy a component writes inline (REQ-43 BC-1, BC-2)', () => {
  const FILE = 'packages/web-v2/src/features/a/b.tsx';
  const ATTRS = /^(title|label|placeholder|aria-label|\w+Label)$/;
  const read = (source) => inlineCopyOf(source, FILE, ATTRS).map((w) => [w.line, w.where, w.text]);

  it('reads JSX text between tags, whitespace folded, at the line its words start', () => {
    expect(read('export const A = () => (\n  <p>\n    Why   we ask\n  </p>\n);')).toEqual([
      [3, 'text', 'Why we ask'],
    ]);
  });
  it('reads a copy attribute, and leaves an attribute that is not copy', () => {
    expect(
      read(
        'const A = () => <input placeholder="Your answer" type="text" className="flex gap" confirmLabel="Reap job" />;',
      ),
    ).toEqual([
      [1, 'placeholder', 'Your answer'],
      [1, 'confirmLabel', 'Reap job'],
    ]);
  });
  it('reads a literal a JSX expression renders: the || fallback, both arms of ?:, and &&', () => {
    expect(
      read(
        'const A = ({ r, x }) => <Page title={r || "Document"}>{x ? "Collapse" : "Expand"}{x && "Shown"}</Page>;',
      ),
    ).toEqual([
      [1, 'title', 'Document'],
      [1, 'text', 'Collapse'],
      [1, 'text', 'Expand'],
      [1, 'text', 'Shown'],
    ]);
  });
  it('leaves a literal passed to a call, since t("…") and cn("…") are arguments, not copy', () => {
    expect(
      read(
        'const A = ({ t }) => <p title={t("issues.title")}>{t("issues.open")}{cn("text sm")}</p>;',
      ),
    ).toEqual([]);
  });
  it('leaves data and punctuation: a URL, an address, a key, a format, an entity, a dot', () => {
    expect(
      read(
        'const A = () => <div><input placeholder="https://chat.example.com" /><input placeholder="you@studio.com" /><input placeholder="sat_…" /><code>is:stuck</code><span>&times;</span>{" · "}<b>x</b></div>;',
      ),
    ).toEqual([]);
  });
  it('reads a copy-named object property in a .ts table a component renders later, not a key it names', () => {
    const TS = 'packages/web-v2/src/features/a/nav-model.ts';
    const found = inlineCopyOf(
      'export const NAV = [\n  { id: "runs", label: "Runs", href: "/runs" },\n  { id: "x", label: "nav.x", title: "hintIssueStatus" },\n];',
      TS,
      ATTRS,
    );
    expect(found.map((w) => [w.line, w.where, w.text])).toEqual([[2, 'label:', 'Runs']]);
    expect(inlineFaults(found)[0]).toContain('property label: "Runs"');
  });
  it('names each by file and line, and says to move or delete it', () => {
    expect(inlineFaults(inlineCopyOf('const A = () => <p>Skip for now</p>;', FILE, ATTRS))).toEqual(
      [
        `${FILE}:1 · JSX text "Skip for now": copy written inline; move it to its feature's copy file, or delete it`,
      ],
    );
  });
});

describe('returnedCopyOf — a returned string and a code-keyed map (ISS-1477)', () => {
  const FILE = 'packages/web-v2/src/lib/api/said.ts';
  const sentence = (n) =>
    `${Array.from({ length: n }, (_, i) => `word${i}`.replace(/\d/g, (d) => 'abcdefghij'[d])).join(' ')}.`.replace(
      /^./,
      (c) => c.toUpperCase(),
    );
  const lengthOnly = {
    ...CFG,
    emptySegments: /(?!)/,
    explainSegments: /(?!)/,
    explainShapes: [],
    emptyLead: null,
  };
  const over = (source) => [...overBudget(returnedCopyOf(source, FILE), lengthOnly).values()];
  const fn = (text) => `export function said(code: string) {\n  return ${JSON.stringify(text)};\n}`;

  it('passes a clean returned string and a clean map entry', () => {
    expect(over(fn('Nothing shows this shipped.'))).toEqual([]);
    expect(over('export const M: Record<string, string> = { A_CODE: "Not found." };')).toEqual([]);
  });
  it('refuses a returned 26-word sentence and a 27-word Record entry, naming file and text', () => {
    const [returned] = over(fn(sentence(26)));
    expect([returned.file, returned.line, returned.key, returned.words]).toEqual([
      FILE,
      2,
      'said',
      26,
    ]);
    expect(returned.text).toBe(sentence(26));
    const [entry27] = over(
      `export const M: Record<string, string> = {\n  SOME_CODE: ${JSON.stringify(sentence(27))},\n};`,
    );
    expect([entry27.file, entry27.line, entry27.key, entry27.words]).toEqual([
      FILE,
      2,
      'M.SOME_CODE',
      27,
    ]);
    expect(faults(overBudget(returnedCopyOf(fn(sentence(26)), FILE), lengthOnly))[0]).toContain(
      `${FILE}:2 · said: 26 words, budget 12`,
    );
  });
  it('holds exactly 12 and refuses 13, a key named refusal getting no more (REQ-43 BC-1)', () => {
    expect(over(fn(sentence(12)))).toEqual([]);
    expect(over(fn(sentence(13))).map((o) => o.words)).toEqual([13]);
    const refusal = (n) =>
      `export const REFUSED: Record<string, string> = { A_CODE: ${JSON.stringify(sentence(n))} };`.replace(
        'REFUSED',
        'refusal',
      );
    expect(over(refusal(12))).toEqual([]);
    expect(over(refusal(13)).map((o) => [o.key, o.words, o.budget])).toEqual([
      ['refusal.A_CODE', 13, 12],
    ]);
  });
  it('reads a template literal with an interpolation (one word) and a ternary of two strings', () => {
    const t = `${sentence(11)}`.slice(0, -1);
    expect(over(`const a = (n: number) => \`${t} \${n}.\`;`)).toEqual([]);
    expect(
      over(`const a = (n: number) => \`${t} \${n} \${n} more.\`;`).map((o) => o.words),
    ).toEqual([14]);
    const found = returnedCopyOf(
      `function f(x: boolean) {\n  return x ? ${JSON.stringify(sentence(13))} : ${JSON.stringify(sentence(14))};\n}`,
      FILE,
    );
    expect(found.map((w) => w.key)).toEqual(['f', 'f']);
    expect(
      over(`function f(x: boolean) { return x ? ${JSON.stringify(sentence(13))} : "Short."; }`),
    ).toHaveLength(1);
  });
  it('refuses a lowercase 24-word sentence and a 22-word one full of hyphenated words', () => {
    const lower = `the ${Array.from({ length: 21 }, () => 'cell').join(' ')} ends here`;
    expect(wordsOf(lower)).toBe(24);
    expect(over(fn(lower)).map((o) => o.words)).toEqual([24]);
    const dashed = `A well-known, long-running, read-only ${Array.from({ length: 17 }, () => 'self-made').join(' ')} case.`;
    expect(wordsOf(dashed)).toBe(22);
    expect(over(fn(dashed)).map((o) => o.words)).toEqual([22]);
  });
  it('quotes the text of a returned string and of a map entry in its refusal line', () => {
    const text = sentence(26);
    const line = faults(overBudget(returnedCopyOf(fn(text), FILE), lengthOnly))[0];
    expect(line).toContain(`: "${text.slice(0, 57)}…"`);
    const map = `export const M: Record<string, string> = { A_CODE: ${JSON.stringify(text)} };`;
    expect(faults(overBudget(returnedCopyOf(map, FILE), lengthOnly))[0]).toContain(
      `"${text.slice(0, 57)}…"`,
    );
  });
  it('reads a lowercase-keyed map typed by `satisfies Record<…>`, with and without `as const`', () => {
    const text = sentence(24);
    const long = (wrap) =>
      `export const p = { not_found: ${JSON.stringify(text)}, unread: 'Fine.' }${wrap};`;
    for (const wrap of [
      ' as const satisfies Record<Outcome, string>',
      ' satisfies Record<Outcome, string>',
    ]) {
      const found = returnedCopyOf(long(wrap), FILE);
      expect(found.map((w) => [w.line, w.key])).toContainEqual([1, 'p.not_found']);
      expect(over(long(wrap)).map((o) => o.key)).toEqual(['p.not_found']);
      expect(faults(overBudget(found, lengthOnly))[0]).toContain(`"${text.slice(0, 57)}…"`);
      expect(over(long(wrap).replace(JSON.stringify(text), '"Not found."'))).toEqual([]);
    }
  });
  it('reads a sentence held in any object literal, whatever its wrapper, type or key style', () => {
    const text = sentence(24);
    const q = JSON.stringify(text);
    const cases = {
      'Partial<Record>': [
        `export const p: Partial<Record<Outcome, string>> = { not_found: ${q} };`,
        'p.not_found',
      ],
      'a type alias': [
        `type R = Record<Outcome, string>;\nexport const p: R = { not_found: ${q} };`,
        'p.not_found',
      ],
      'Readonly satisfies': [
        `export const p = { not_found: ${q} } as const satisfies Readonly<Record<Outcome, string>>;`,
        'p.not_found',
      ],
      'a nested map': [`export const p = { a: { b: { c: ${q} } } };`, 'p.a.b.c'],
      'camelCase keys, untyped': [
        `export const p = { notFound: ${q}, hintText: 'Fine.' };`,
        'p.notFound',
      ],
      'a returned object': [`export function f() {\n  return { title: ${q} };\n}`, 'f.title'],
      'an export default map': [`export default { missing: ${q} };`, 'default.missing'],
      'a class getter': [
        `class C {\n  get said() {\n    return { reason: ${q} };\n  }\n}`,
        'said.reason',
      ],
      'an object given to a call': [`toast({ description: ${q} });`, 'object.description'],
    };
    for (const [name, [source, key]] of Object.entries(cases)) {
      const [hit, ...rest] = over(source);
      expect(hit, name).toBeDefined();
      expect(rest, name).toEqual([]);
      expect([hit.file, hit.key, hit.words], name).toEqual([FILE, key, 24]);
      expect(hit.line, name).toBeGreaterThan(0);
      expect(faults(overBudget(returnedCopyOf(source, FILE), lengthOnly))[0], name).toContain(
        `${FILE}:${hit.line} · ${key}: 24 words, budget 12 for a copy string: "${text.slice(0, 57)}…"`,
      );
      expect(over(source.replace(q, '"Not found."')), `${name}, short`).toEqual([]);
    }
  });
  it('leaves what is not copy: a class list, a path, an import, a key, a call argument, a plain object', () => {
    expect(
      over(
        [
          'import x from "./a very long import path with many words in it that is not copy at all really.js";',
          'export const cls = () => "flex items-center justify-between gap-2 rounded border px-2 py-1 text-sm font-medium";',
          'export const url = () => "/api/projects/x/issues/y/transition/and/then/some/more/path/parts/here/today";',
          `console.log(${JSON.stringify(sentence(30))});`,
          'export const opts = { method: "POST", mode: "cors" };',
        ].join('\n'),
      ),
    ).toEqual([]);
  });
});

describe('returnedCopyOf — a sentence written into a variable position (ISS-1477)', () => {
  const FILE = 'packages/web-v2/src/lib/forms/said.ts';
  const words = (n) => `${Array.from({ length: n }, () => 'cell').join(' ')}`.replace(/^./, 'C');
  const long = JSON.stringify(words(24));
  const lengthOnly = {
    ...CFG,
    emptySegments: /(?!)/,
    explainSegments: /(?!)/,
    explainShapes: [],
    emptyLead: null,
  };
  const over = (source) => [...overBudget(returnedCopyOf(source, FILE), lengthOnly).values()];
  const cases = {
    'a property assigned with =': [
      `const e: Record<string, string> = {};\ne.email = ${long};`,
      'e.email',
    ],
    'an element assigned with ??=': [
      `const e: Record<string, string> = {};\ne['password'] ??= ${long};`,
      'e.password',
    ],
    'a property assigned with ||=': [
      `const e: Record<string, string> = {};\ne.name ||= ${long};`,
      'e.name',
    ],
    'a property assigned with &&=': [
      `const e: Record<string, string> = {};\ne.name &&= ${long};`,
      'e.name',
    ],
    'a ternary branch assigned': [
      `const e: Record<string, string> = {};\ne.name = ok ? "Fine." : ${long};`,
      'e.name',
    ],
    'a string enum member': [`enum Reason {\n  Gone = ${long},\n}`, 'Reason.Gone'],
    'a class property': [`class C {\n  message = ${long};\n}`, 'C.message'],
    'a parameter default': [`function f(note = ${long}) {\n  return note;\n}`, 'f.note'],
  };
  for (const [name, [source, key]] of Object.entries(cases)) {
    it(`refuses ${name}, naming file, line, key and the text, and passes a short one`, () => {
      const [hit, ...rest] = over(source);
      expect(hit).toBeDefined();
      expect(rest).toEqual([]);
      expect([hit.file, hit.key, hit.words]).toEqual([FILE, key, 24]);
      expect(faults(overBudget(returnedCopyOf(source, FILE), lengthOnly))[0]).toContain(
        `${FILE}:${hit.line} · ${key}: 24 words, budget 12 for a copy string: "${words(24).slice(0, 57)}…"`,
      );
      expect(over(source.replace(long, '"Not found."'))).toEqual([]);
    });
  }
  it('leaves an assignment of a non-sentence, a variable and a call alone', () => {
    expect(
      over('e.mode = "dark"; e.cls = "flex items-center gap-2 px-2"; e.x = msg; e.y = t("a.b");'),
    ).toEqual([]);
  });
});

describe('everyCopyOf — a sentence written anywhere (REQ-43 BC-2, ISS-496 round 3)', () => {
  const prose = (n) =>
    Array.from({ length: n }, (_, i) => ['the', 'page', 'reads', 'every', 'word'][i % 5]).join(' ');
  const sentence = `Page ${prose(24)}`;
  const long = (src, file = 'a/x.tsx') =>
    everyCopyOf(src, file).filter((e) => e.text.split(/\s+/).length > 12);
  const SHAPES = {
    'a constant a component renders': `const NOTE = "${sentence}";\nexport const A = () => <p>{NOTE}</p>;`,
    'an array element': `export const ROWS = ["short", "${sentence}"];`,
    'a toast.error argument': `export function f() { toast.error("${sentence}"); }`,
    'a returned concatenation': `export function f(n: string) { return "${sentence.slice(0, 50)}" + n + " ${sentence.slice(50)}"; }`,
    'a template literal in a variable': `const m = \`${sentence} \${1}\`;\nexport default m;`,
    'a property of an object given to a call': `show({ detail: "${sentence}" });`,
  };
  for (const [name, source] of Object.entries(SHAPES))
    it(`reads ${name}`, () => {
      const found = long(source);
      expect(found).toHaveLength(1);
      expect(
        overBudget(
          found.map((e) => ({ ...e })),
          CFG,
        ).size,
      ).toBe(1);
    });
  it('reads a concatenation once, as one sentence, its non-literal parts one word each', () => {
    const [e] = long(
      `export const f = (a: string) => "${sentence.slice(0, 50)}" + a + " ${sentence.slice(50)}";`,
    );
    expect(e.text).toContain('{x}');
    expect(wordsOf(e.text)).toBeGreaterThan(12);
  });
  it('lets a refusal run to its own budget by where it is thrown or toasted, never by a name', () => {
    const twenty = prose(15);
    for (const source of [
      `toast.error("${twenty}");`,
      `throw new Error("${twenty}");`,
      `export const s = z.string().regex(/a/, "${twenty}");`,
      `ctx.addIssue({ code: "custom", message: ok ? "${twenty}" : "${twenty}" });`,
    ]) {
      const found = everyCopyOf(source, 'a/x.ts');
      expect(found.length).toBeGreaterThan(0);
      expect(found.every((e) => e.kind === 'refusal')).toBe(true);
      expect(overBudget(found, CFG).size).toBe(0);
    }
    const tooLong = everyCopyOf(`toast.error("${prose(25)}");`, 'a/x.ts');
    expect(overBudget(tooLong, CFG).size).toBe(1);
    const failedKey = everyCopyOf(`export const failed = "${prose(15)}";`, 'a/x.ts');
    expect(overBudget(failedKey, CFG).size).toBe(1);
  });
  it('does not read an import path, a property name, a comparison, a schema description or a log line', () => {
    const source = [
      `import x from "${prose(20)}";`,
      `const o = { "${prose(20)}": 1 };`,
      `if (a === "${prose(20)}") {}`,
      `const z = s.describe("${prose(20)}");`,
      `console.log("${prose(20)}");`,
      `const cls = "${Array.from({ length: 20 }, (_, i) => `p-${i}`).join(' ')}";`,
    ].join('\n');
    expect(everyCopyOf(source, 'a/x.ts')).toEqual([]);
  });
  it('reads only the declarations `only` names, and refuses one the file does not hold', () => {
    const source = `export const A = "${sentence}";\nexport const B = "${sentence}";`;
    expect(everyCopyOf(source, 'a/x.ts', ['A'])).toHaveLength(1);
    expect(everyCopyOf(source, 'a/x.ts', null, ['A'])).toHaveLength(1);
    expect(() => everyCopyOf(source, 'a/x.ts', ['C'])).toThrow(/declares no top-level C/);
  });
});

describe('a gloss and an empty state are read from the text wherever it lives (ISS-496 round 4)', () => {
  // What check-copy-budget.mjs reads a source file with: length only, the shapes on.
  const SOURCE = { ...LIVE, emptySegments: /(?!)/, explainSegments: /(?!)/, explainShapes: [] };
  const inSource = (src) => [...overBudget(everyCopyOf(src, 'a/x.ts'), SOURCE).values()];
  // Each planted by the judge d5c505c963, which the check let through.
  const emptyStates = [
    'Reviewer not recorded for this item',
    'Nobody has said who carries this item',
    'Nobody has said what outside Forge carries {v}.',
    'Archived on {date}; the cause was not recorded',
    '{lands} · release time not known yet',
  ];
  const glosses = [
    'Only admins of this project can see this list',
    'Only a project admin can change this.',
    'Every member sees every member',
    'This shows the runs that are waiting on a person',
    'Click to open both stages in the canvas',
    'Off — content is sent as written',
    'Yolo · Agents act first, Forge records after',
    'Redact — personal data is removed before anything leaves',
    'The kernel holds in every profile',
    'The issue stays parked, as this answer said.',
    'Keeps the list short so that nobody scrolls',
  ];
  it.each(emptyStates)(
    'refuses the empty state "%s" under a copy key, in a constant and in core',
    (text) => {
      expect(liveRefused(entry('memory.header.line', text))).toEqual(['memory.header.line:empty']);
      expect(inSource(`export const A = ${JSON.stringify(text)};`)[0]).toMatchObject({
        kind: 'empty',
      });
      expect(
        overBudget(
          sentencesOf(
            `export const SAID = { "x.y": { en: ${JSON.stringify(text)} } };`,
            'a/s.ts',
            'SAID',
          ),
          LIVE,
        ).size,
      ).toBe(1);
    },
  );
  it.each(glosses)('refuses the gloss "%s" under a copy key, in a constant and in core', (text) => {
    expect(liveRefused(entry('settings.project.panel.line', text))).toEqual([
      'settings.project.panel.line:explain',
    ]);
    expect(inSource(`export const A = ${JSON.stringify(text)};`)[0]).toMatchObject({
      kind: 'explain',
    });
  });
  it('names the shape a gloss took, so the refusal says what to delete', () => {
    const [line] = faults(overBudget([entry('a.b.c', 'Off — content is sent as written')], LIVE));
    expect(line).toContain('explains (a label glossed after a dash or dot)');
  });
  it('lets a label, a two-word empty state and a state with a value stand', () => {
    expect(
      liveRefused(
        entry('a.b.one', 'Choose a project'),
        entry('a.b.two', 'Not recorded'),
        entry('a.b.three', 'Paused — waiting on {who}'),
        entry('a.b.four', 'Admin only'),
        entry('a.b.five', 'Could not set the name'),
      ),
    ).toEqual([]);
  });
  it('counts a placeholder core fills with a sentence of its own as four words, so it cannot hide one', () => {
    const source =
      'export const SAID = { "standing.stuck.overdue": { en: "{who} owed it by {date}: {act}.", vars: { who: "said", date: "date", act: "said" } } };';
    const read = sentencesOf(source, 'a/s.ts', 'SAID');
    expect(overBudget(read, { ...LIVE, budget: 10 }).size).toBe(1);
    expect(overBudget(read, LIVE).size).toBe(0);
  });
});

describe('a page line a core file writes under a property, and a keyed map of strings (ISS-1746)', () => {
  const SOURCE = { ...LIVE, emptySegments: /(?!)/, explainSegments: /(?!)/, explainShapes: [] };
  const refusedProps = (src) => [
    ...overBudget(everyCopyOf(src, 'a/x.ts', null, null, /^voidReason$/), SOURCE).values(),
  ];
  it('reads the value of the named property through a template, a ternary and a concatenation', () => {
    const src =
      'const a = { voidReason: `Nobody has said who carries this item (${x})` };\n' +
      'const b = { voidReason: ok ? "Reviewer not recorded for this item" : "fine" };\n' +
      'const c = { voidReason: "Nobody " + "has said who carries this item" };';
    expect(refusedProps(src).map((o) => o.line)).toEqual([1, 2, 3]);
  });
  it('reads nothing else in the file, so an agent sentence under another name stays unread', () => {
    expect(refusedProps('const a = { detail: "Nobody has said who carries this item" };')).toEqual(
      [],
    );
  });
  it('finds a typed Record of strings, and neither an untyped map nor one of objects', () => {
    const src =
      "export const A: Record<'a', string> = { a: 'x' };\n" +
      "const B: Readonly<Partial<Record<K, string>>> = { a: 'x' };\n" +
      "const C = { a: 'x' };\n" +
      'const D: Record<K, { a: string }> = {};\n' +
      'const E: { [k: string]: string } = {};';
    expect(keyedMapsOf(src, 'a/x.ts')).toEqual(['A', 'B', 'E']);
  });
});
