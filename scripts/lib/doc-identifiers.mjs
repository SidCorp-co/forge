// The bare names a document gives, judged against what the tree holds: scripts/README.md, *check-doc-citations.mjs*.
const SPAN = /`([^`\n]+)`/g;
const IDENTIFIER = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:\(\))?$/;
const MADE_NAME = /[a-z][A-Z]|_/;
const WORD = /[A-Za-z_]\w*/g;

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

export function identifiersIn(rel, source) {
  const out = [];
  for (const hit of source.matchAll(SPAN)) {
    const token = hit[1].trim();
    if (!IDENTIFIER.test(token)) continue;
    for (const part of token.replace(/\(\)$/, '').split('.')) {
      const name = part.replace(/\$/g, '');
      if (MADE_NAME.test(name)) out.push({ rel, line: lineOf(source, hit.index), token, name });
    }
  }
  return out;
}

const MADE = /\bCREATE(?:\s+OR\s+REPLACE)?(?:\s+CONSTRAINT)?\s+(?:FUNCTION|TRIGGER)\s+"?(\w+)"?/gi;
const UNMADE =
  /\bDROP\s+(?:FUNCTION|TRIGGER)\s+(?:IF\s+EXISTS\s+)?"?(\w+)"?|\bALTER\s+(?:FUNCTION|TRIGGER)\s+"?(\w+)"?[^;]*?\bRENAME\s+TO\s+"?(\w+)"?/gi;
const RAISED = /\bRAISE\s+EXCEPTION\s+'([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)/g;

export function namesMigrationsHold(migrations) {
  const held = new Set();
  for (const sql of migrations) {
    const code = sql.replace(/^\s*--.*$/gm, '');
    const acts = [
      ...[...code.matchAll(MADE)].map((m) => ({ at: m.index, add: m[1] })),
      ...[...code.matchAll(UNMADE)].map((m) => ({ at: m.index, drop: m[1] ?? m[2], add: m[3] })),
    ].sort((a, b) => a.at - b.at);
    for (const { drop, add } of acts) {
      if (drop) held.delete(drop);
      if (add) held.add(add);
    }
    for (const m of code.matchAll(RAISED)) held.add(m[1]);
  }
  return held;
}

const NO_CODE = /\.(md|html|png|svg|ico|woff2?|lock)$|\.test\.[cm]?[jt]sx?$/;

export const holdsNames = (path) => !NO_CODE.test(path);

export function wordsOf(texts) {
  const words = new Set();
  for (const text of texts) for (const m of text.matchAll(WORD)) words.add(m[0]);
  return words;
}

export function judgeIdentifiers(identifiers, holds, excused = () => false) {
  return identifiers.filter((i) => !holds(i.name) && !excused(i.rel, i.token));
}
