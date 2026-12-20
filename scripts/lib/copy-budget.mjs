// The copy budget (REQ-43 BC-1, BC-2, BC-4, BC-6, BC-11): every English string in the web copy files,
// and every English sentence core writes for a page, is short, an empty state is a word or two, and
// no string explains. Pure functions over already-read text, so a test can plant a string without a
// file.

import ts from 'typescript';

/** A `{name}` or `{{name}}` placeholder; it is one word whatever it expands to. */
const PLACEHOLDER = /\{\{[^}]*\}\}|\{[^}]*\}/g;

/** The words of one copy string: whitespace-separated tokens, each placeholder one word. */
export function wordsOf(text, placeholderWords = 1, said = null) {
  return text
    .replace(PLACEHOLDER, (found) => {
      const name = found.replace(/^\{+|\}+$/g, '').trim();
      const weight = said?.has(name) ? SAID_PLACEHOLDER_WORDS : placeholderWords;
      return Array(weight).fill('X').join(' ');
    })
    .split(/\s+/)
    .filter(Boolean).length;
}

/**
 * A placeholder core fills with a sentence of its own (a `said` var of a SAID entry) is not one word
 * but a clause: it counts as this many, so `{who} owed it by {date}: {act}.` cannot hide a 30-word
 * page line behind four placeholders (REQ-43 BC-11, ISS-496 round 4).
 */
export const SAID_PLACEHOLDER_WORDS = 4;

/** An empty state's placeholder stands for a value of two words at most ("example table"), so it counts as two (REQ-43 BC-6). */
const EMPTY_PLACEHOLDER_WORDS = 2;

/** Whether the last dot-separated segment of `key` — the one naming the string itself — matches `segments` whole. */
export function keyEndsWith(key, segments) {
  return segments.test(key.slice(key.lastIndexOf('.') + 1));
}

/**
 * What a string is: `explain` (it explains a section, a button or who can see something, refused at
 * any length), `empty` (an empty state), `refusal` (a refusal or confirmation) or `copy`. Read first
 * from the key's segments by the conventions the config declares, then from the string itself, so
 * a sentence that explains is refused whatever key it sits under (REQ-43 BC-4, BC-6).
 *
 * By key: an explanation or an empty state is named by the key's last segment, since a namespace
 * segment such as `help` in `common.help.title` names a page, not the string. A refusal is never
 * read from a key's name (`label.hintThreadStatus.failed` names a state, `x.refused` a status): it
 * is a key the config lists in `refusalKeys`, or a string whose entry says so (`entry.kind`, set
 * for a string given to `toast.error`, `new Error` or `throw`). Explaining wins over the rest, so a
 * `noneHint` is refused rather than budgeted as an empty state.
 *
 * By text, for a string its key does not name an explanation, an empty state or a refusal (a
 * refusal may say what was wrong and then what to do, so it keeps its two sentences): a string of
 * one of `explainShapes` is an explanation, and one `emptyLead` matches (it opens on "No",
 * "None", "Nothing") is an empty state. Returns `{ kind, shape }`, `shape` naming the explaining
 * shape the text took, or null.
 */
const GLOSS_MIN_WORDS = 3;

export function kindOf(key, text, cfg) {
  const { refusalKeys, emptySegments, explainSegments } = cfg;
  if (keyEndsWith(key, explainSegments)) return { kind: 'explain', shape: null };
  if (keyEndsWith(key, emptySegments)) return { kind: 'empty', shape: null };
  if (refusalKeys?.has(key)) return { kind: 'refusal', shape: null };
  // Where a string lives never changes what it is (ISS-496 round 4): a gloss on a control and an empty
  // state's wording are read from the text itself, in the copy files, the registries and every source.
  // A label of up to three words is a control's name, never a gloss on it.
  const gloss =
    wordsOf(text) > GLOSS_MIN_WORDS
      ? (cfg.glossShapes ?? []).find(({ pattern }) => pattern.test(text.trim()))
      : null;
  if (gloss) return { kind: 'explain', shape: gloss.name };
  const emptied = (cfg.emptyShapes ?? []).find(({ pattern }) => pattern.test(text.trim()));
  if (emptied) return { kind: 'empty', shape: null };
  const shape = (cfg.explainShapes ?? []).find(({ pattern }) => pattern.test(text.trim()));
  if (shape) return { kind: 'explain', shape: shape.name };
  // A `label.hint<Group>.<state>` string is the hover line of a state: it says what the state means,
  // at the copy budget, so a lead of "no" there is a clause of that meaning and not an empty state.
  const hover = key.split('.').some((segment) => /^hint[A-Z]/.test(segment));
  if (!hover && cfg.emptyLead?.test(text.trim())) return { kind: 'empty', shape: null };
  return { kind: 'copy', shape: null };
}

/** The words a key of `kind` may hold; an explaining string may hold none. */
function allowedFor(kind, { budget, refusalBudget, emptyBudget }) {
  if (kind === 'explain') return 0;
  if (kind === 'empty') return emptyBudget;
  if (kind === 'refusal') return refusalBudget;
  return budget;
}

/**
 * Every string of `entries` (`{file, key, text}`) the budget refuses, keyed `file::key`:
 * `{file, key, text, kind, shape, words, budget}`. English only: a key's other languages are translations of it.
 * A blank string is no words, so it is never refused, whatever its kind.
 */
export function overBudget(entries, cfg) {
  const over = new Map();
  for (const { file, key, text, line, kind: given, said } of entries) {
    const { kind, shape } = given ? { kind: given, shape: null } : kindOf(key, text, cfg);
    const words = wordsOf(text, kind === 'empty' ? EMPTY_PLACEHOLDER_WORDS : 1, said);
    const allowed = allowedFor(kind, cfg);
    if (words > allowed)
      over.set(`${file}${line ? `:${line}` : ''}::${key}`, {
        file,
        line,
        key,
        text,
        kind,
        shape,
        words,
        budget: allowed,
      });
  }
  return over;
}

/** A string cut to 60 characters, so a refusal line names it without carrying a paragraph. */
const clip = (text) => (text.length > 60 ? `${text.slice(0, 57)}…` : text);

/** One refusal line per string over budget, naming file, key, its words and what its kind allows. */
export function faults(over) {
  return [...over.values()]
    .sort(
      (a, b) =>
        `${a.file}::${a.key}`.localeCompare(`${b.file}::${b.key}`) || (a.line ?? 0) - (b.line ?? 0),
    )
    .map((o) => {
      const at = o.line ? `${o.file}:${o.line}` : o.file;
      if (o.kind === 'explain' && o.shape)
        return `${at} · ${o.key}: "${clip(o.text)}" explains (${o.shape}); keep the state, delete the explanation`;
      if (o.kind === 'explain')
        return `${at} · ${o.key}: a string that explains a section, a button or who can see something is refused at any length; delete it, or change the control`;
      const what =
        o.kind === 'empty'
          ? 'an empty state'
          : o.kind === 'refusal'
            ? 'a refusal or confirmation'
            : 'a copy string';
      const said = o.line ? `: "${clip(o.text)}"` : '';
      return `${at} · ${o.key}: ${o.words} words, budget ${o.budget} for ${what}${said}`;
    });
}

/**
 * The English sentences a registry of core's sentences declares (`export const <symbol> = { key: {
 * en: "…" }, … }`, as `packages/contracts/src/said-keys.ts` holds them), as `{file, key, text}`
 * entries. Read from the source's syntax, so nothing has to be built first. A registry this cannot
 * read whole throws naming the key and what is wrong, since a sentence skipped here is one the
 * budget never holds.
 */
export function sentencesOf(source, file, symbol) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  let registry = null;
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const decl of statement.declarationList.declarations)
      if (ts.isIdentifier(decl.name) && decl.name.text === symbol) registry = decl.initializer;
  }
  while (registry && (ts.isSatisfiesExpression(registry) || ts.isAsExpression(registry)))
    registry = registry.expression;
  if (!registry || !ts.isObjectLiteralExpression(registry))
    throw new Error(
      `${file} declares no \`const ${symbol} = { … }\` object literal to read sentences from`,
    );
  const text = (node) =>
    node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      ? node.text
      : null;
  const nameOf = (node) => (ts.isIdentifier(node) ? node.text : text(node));
  const entries = [];
  for (const prop of registry.properties) {
    const key = ts.isPropertyAssignment(prop)
      ? (nameOf(prop.name) ?? prop.name.getText(sf))
      : prop.getText(sf);
    if (!ts.isPropertyAssignment(prop) || !ts.isObjectLiteralExpression(prop.initializer))
      throw new Error(
        `${file} · ${key}: an entry of ${symbol} must be \`{ en: "…" }\`, so its sentence can be read`,
      );
    const en = prop.initializer.properties.find(
      (q) => ts.isPropertyAssignment(q) && nameOf(q.name) === 'en',
    );
    const sentence = en ? text(en.initializer) : null;
    if (sentence === null)
      throw new Error(
        `${file} · ${key}: its \`en\` must be a string literal, so its sentence can be read`,
      );
    const vars = prop.initializer.properties.find(
      (q) => ts.isPropertyAssignment(q) && nameOf(q.name) === 'vars',
    );
    const said = new Set();
    if (vars && ts.isObjectLiteralExpression(vars.initializer))
      for (const v of vars.initializer.properties)
        if (ts.isPropertyAssignment(v) && text(v.initializer) === 'said') said.add(nameOf(v.name));
    entries.push({ file, key, text: sentence, said });
  }
  if (entries.length === 0)
    throw new Error(
      `${file} · ${symbol} declares no sentence: the scan read nothing, which is not a pass`,
    );
  return entries;
}

/**
 * The English sentences a registry declares as fields of its records (`{ id: "kind", prompt: "…",
 * fix: "…" }`, as `packages/contracts/src/checklist-registry.ts` holds a checklist's questions), as
 * `{file, key, text}` entries: every string a property `fields` matches whole is given, wherever it
 * sits in the file. The key is the `id`s of the records around it and the field, such as
 * `feedback_triage.kind.prompt`, so a refusal names the record a reader finds it by. A template's
 * `${…}` is one word, as a `{placeholder}` is. A value naming another declaration (`labels[value]`,
 * `KIND_LABEL`) is a label held where that declaration is, not a sentence written here, so it is not
 * read: that is the reader's limit. Any other value — a call, a concatenation — throws naming it,
 * since a sentence built here is one the budget would never hold; a registry of none throws too.
 */
export function fieldSentencesOf(source, file, fields) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const entries = [];
  const idOf = (object) => {
    for (const prop of object.properties)
      if (
        ts.isPropertyAssignment(prop) &&
        prop.name.getText(sf) === 'id' &&
        ts.isStringLiteral(prop.initializer)
      )
        return prop.initializer.text;
    return null;
  };
  const visit = (node, ids) => {
    let inner = ids;
    if (ts.isObjectLiteralExpression(node)) {
      const id = idOf(node);
      if (id) inner = [...ids, id];
    }
    if (ts.isPropertyAssignment(node)) {
      const name = ts.isStringLiteral(node.name) ? node.name.text : node.name.getText(sf);
      if (fields.test(name)) {
        const init = node.initializer;
        const key = [...ids, name].join('.');
        if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init))
          entries.push({ file, key, text: init.text });
        else if (ts.isTemplateExpression(init))
          entries.push({
            file,
            key,
            text: [
              init.head.text,
              ...init.templateSpans.map((span) => `{x}${span.literal.text}`),
            ].join(''),
          });
        else if (
          !ts.isIdentifier(init) &&
          !ts.isElementAccessExpression(init) &&
          !ts.isPropertyAccessExpression(init)
        ) {
          const line = sf.getLineAndCharacterOfPosition(init.getStart(sf)).line + 1;
          throw new Error(
            `${file}:${line} · ${key}: a \`${name}\` must be a string written here, so its sentence can be read`,
          );
        }
      }
    }
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(sf, []);
  if (entries.length === 0)
    throw new Error(
      `${file} declares no field ${fields}: the scan read nothing, which is not a pass`,
    );
  return entries;
}

/**
 * A plain word: two letters or more, an apostrophe allowed inside and punctuation around it. A token
 * with `.`, `/`, `_`, `@`, `:` or `-` inside is a URL, an address, a path, a key or a
 * format (`sat_…`, `you@studio.com`, `is:stuck`): data a person types or reads verbatim, not copy.
 */
const PLAIN_WORD = /^[("'“‘[]*[A-Za-z][A-Za-z'’]*[A-Za-z][)"'”’\].,;:!?…]*$/;

/** A copy key a value names (`issues.title`, `hintIssueStatus`): a reference to copy, not copy. */
const COPY_KEY = /^[a-z][a-z0-9]*(?:[A-Z][A-Za-z0-9]*|\.[A-Za-z0-9]+)+$/;

/** Whether `text` holds a plain word, so `·`, `—`, `&times;`, a key and a lone identifier are not copy. */
const readable = (text) =>
  !COPY_KEY.test(text) && text.split(/\s+/).some((token) => PLAIN_WORD.test(token));

/**
 * The person-facing English a source file writes inline (REQ-43 BC-1, BC-2): copy the budget cannot
 * read, because it sits in a `.tsx` or `.ts` file instead of a copy file. Four places, each read from
 * the source's syntax: JSX text between tags; a string literal given to an attribute `attributes`
 * matches whole (`title`, `placeholder`, `aria-label` and their kin); a string literal a JSX
 * expression renders, through `?:`, `??`, `||`, `&&` and parentheses — the `{x || "Document"}`
 * fallback; and an object property `attributes` names (`{ label: "Runs" }`, a nav entry or a sort
 * option a component renders later). A literal passed to a call (`t("issues.title")`, `cn("text-sm")`)
 * is an argument, not rendered copy, so it is never read, and a value naming a copy key is not copy.
 * Each is `{file, line, where, text}`, `where` naming the attribute, `<name>:` for a property, or
 * `text`.
 */
export function inlineCopyOf(source, file, attributes) {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const found = [];
  const add = (node, where, raw) => {
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!readable(text)) return;
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    found.push({ file, line, where, text });
  };
  const rendered = (node, where) => {
    if (!node) return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      return add(node, where, node.text);
    if (ts.isTemplateExpression(node))
      return add(
        node,
        where,
        [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(' '),
      );
    if (ts.isParenthesizedExpression(node)) return rendered(node.expression, where);
    if (ts.isConditionalExpression(node)) {
      rendered(node.whenTrue, where);
      return rendered(node.whenFalse, where);
    }
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
        rendered(node.left, where);
        return rendered(node.right, where);
      }
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) return rendered(node.right, where);
    }
  };
  const visit = (node) => {
    if (ts.isJsxText(node)) add(node, 'text', node.text);
    else if (ts.isJsxExpression(node) && !ts.isJsxAttribute(node.parent))
      rendered(node.expression, 'text');
    else if (ts.isJsxAttribute(node)) {
      const name = node.name.getText(sf);
      if (attributes.test(name)) {
        const init = node.initializer;
        if (init && ts.isStringLiteral(init)) add(init, name, init.text);
        else if (init && ts.isJsxExpression(init)) rendered(init.expression, name);
      }
    } else if (ts.isPropertyAssignment(node)) {
      const name = ts.isStringLiteral(node.name) ? node.name.text : node.name.getText(sf);
      if (attributes.test(name)) rendered(node.initializer, `${name}:`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** One refusal line per string a component writes inline, naming file, line, where and the words. */
export function inlineFaults(written) {
  return written.map((w) => {
    const what =
      w.where === 'text' ? 'JSX text' : w.where.endsWith(':') ? `property ${w.where}` : w.where;
    return `${w.file}:${w.line} · ${what} "${clip(w.text)}": copy written inline; move it to its feature's copy file, or delete it`;
  });
}

/** The plain-word share below which a string is a class list, a path or a format, not a sentence. */
const SENTENCE_SHARE = 0.7;

/** A word of a sentence: a plain word, or hyphenated words (`well-known`), punctuation around it. */
const SENTENCE_WORD = /^[("'“‘[]*[A-Za-z][A-Za-z'’]*(?:-[A-Za-z][A-Za-z'’]*)*[)"'”’\].,;:!?…]*$/;

/** Words a sentence holds and a class list or a path never does; a lowercase string needs one to be read as a sentence. */
const FUNCTION_WORD =
  /^(?:the|a|an|is|are|was|were|be|to|of|in|on|at|for|and|or|not|no|it|its|this|that|you|your|we|our|can|cannot|could|must|may|has|have|had|with|from|by|as|but|if|than|then|so|do|does|did|will|would|should|there|they|their|them|which|who|what|when|where|why|how|all|any|only|one)$/i;

/**
 * Whether `text` reads as a sentence: most tokens are plain words, and it opens on a capital, a
 * digit or a placeholder, or (a refusal reason is often written lowercase) holds a function word, which a
 * class list, a path or a format never does.
 */
function sentenceLike(text) {
  const tokens = text.replace(PLACEHOLDER, 'X').split(/\s+/).filter(Boolean);
  const plain = tokens.filter((t) => t === 'X' || SENTENCE_WORD.test(t));
  if (plain.length / tokens.length < SENTENCE_SHARE) return false;
  if (/^[A-Z0-9{("'“‘]/.test(text)) return true;
  return tokens.some((t) => FUNCTION_WORD.test(t.replace(/^[("'“‘[]+|[)"'”’\].,;:!?…]+$/g, '')));
}

const ASSIGNMENTS = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
]);

/**
 * The person-facing English a web `.ts` or `.tsx` file writes where `inlineCopyOf` never looks
 * (ISS-1477): a string or template literal a function RETURNS (a `return` statement or an arrow's
 * expression body, through `?:`, `??`, `||`, `&&` and parentheses); a string written into a property
 * or element access (`errors.email = "…"`, `errors["k"] ??= "…"`, with `=`, `??=`, `||=`, `&&=`,
 * through `?:`); a string enum member's value, a class property's initializer and a parameter's
 * default value; and the string value of ANY property of an object literal, at any nesting: a map whatever its declared type (`Record`,
 * `Partial<Record>`, an alias, `satisfies`, `as const`, none) or key style, a returned object, an
 * `export default` object, a class getter's object, an object given to a call. Each is `{file, line,
 * key, text}` for `overBudget`, `key` naming the function or variable and the property path, so a
 * refusal's key segments read as they do in a copy file. A template's `${…}` is one word. A string
 * that is not sentence-like (a class list, a path, a format, a lone identifier) is data and is never
 * read, and neither are import paths, object keys, type names and a string passed to a call as an
 * argument itself, `console` included. NOT read: a string held in a variable or an array and used
 * later (`const msg = "…"; return { text: msg }`), a computed or concatenated one, an array element,
 * a string in a `.json` or a file outside the web scan root, and a property value that is not a
 * literal (a call, an identifier).
 */
export function returnedCopyOf(source, file) {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const found = [];
  const add = (node, key, raw) => {
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!readable(text) || !sentenceLike(text)) return;
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    found.push({ file, line, key, text });
  };
  const literal = (node, key) => {
    if (!node) return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      return add(node, key, node.text);
    if (ts.isTemplateExpression(node))
      return add(
        node,
        key,
        node.head.text + node.templateSpans.map((s) => `{x}${s.literal.text}`).join(''),
      );
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node)
    )
      return literal(node.expression, key);
    if (ts.isConditionalExpression(node)) {
      literal(node.whenTrue, key);
      return literal(node.whenFalse, key);
    }
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
        literal(node.left, key);
        return literal(node.right, key);
      }
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) return literal(node.right, key);
    }
  };
  const nameOfFn = (fn) => {
    if (fn.name && (ts.isIdentifier(fn.name) || ts.isStringLiteral(fn.name))) return fn.name.text;
    const p = fn.parent;
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
    if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) return p.name.text;
    return 'returned';
  };
  const isFn = (n) =>
    ts.isFunctionDeclaration(n) ||
    ts.isFunctionExpression(n) ||
    ts.isArrowFunction(n) ||
    ts.isMethodDeclaration(n) ||
    ts.isGetAccessorDeclaration(n);
  const enclosing = (node) => {
    for (let p = node.parent; p; p = p.parent) if (isFn(p)) return p;
    return null;
  };
  const keyName = (name) =>
    ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)
      ? name.text
      : name.getText(sf).replace(/^\[|\]$/g, '');
  /** The name an object literal is read under: its variable, `default`, or the function or getter around it. */
  const anchorOf = (node) => {
    const names = [];
    let p = node;
    for (; p; p = p.parent) {
      if (ts.isPropertyAssignment(p) && ts.isObjectLiteralExpression(p.parent))
        names.unshift(keyName(p.name));
      else if (
        ts.isObjectLiteralExpression(p) ||
        ts.isArrayLiteralExpression(p) ||
        ts.isParenthesizedExpression(p) ||
        ts.isAsExpression(p) ||
        ts.isSatisfiesExpression(p) ||
        ts.isConditionalExpression(p) ||
        ts.isBinaryExpression(p) ||
        ts.isCallExpression(p) ||
        ts.isNewExpression(p)
      )
        continue;
      else break;
    }
    let base = 'object';
    if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) base = p.name.text;
    else if (p && ts.isExportAssignment(p)) base = 'default';
    else {
      const fn = enclosing(node);
      if (fn) base = nameOfFn(fn);
      else if (p && ts.isPropertyDeclaration(p) && ts.isIdentifier(p.name)) base = p.name.text;
    }
    return [base, ...names].join('.');
  };
  /** The name an assignment target is read under: `errors.email`, `errors['password']`. */
  const targetName = (left) =>
    ts.isPropertyAccessExpression(left)
      ? left.getText(sf)
      : `${left.expression.getText(sf)}.${
          ts.isStringLiteral(left.argumentExpression) ||
          ts.isNoSubstitutionTemplateLiteral(left.argumentExpression)
            ? left.argumentExpression.text
            : left.argumentExpression.getText(sf)
        }`;
  const visit = (node) => {
    if (ts.isReturnStatement(node) && node.expression) {
      const fn = enclosing(node);
      if (fn) literal(node.expression, nameOfFn(fn));
    } else if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) {
      literal(node.body, nameOfFn(node));
    } else if (ts.isPropertyAssignment(node) && ts.isObjectLiteralExpression(node.parent)) {
      literal(node.initializer, `${anchorOf(node.parent)}.${keyName(node.name)}`);
    } else if (
      ts.isBinaryExpression(node) &&
      ASSIGNMENTS.has(node.operatorToken.kind) &&
      (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left))
    ) {
      literal(node.right, targetName(node.left));
    } else if (ts.isEnumMember(node) && node.initializer) {
      literal(node.initializer, `${node.parent.name.text}.${keyName(node.name)}`);
    } else if (ts.isPropertyDeclaration(node) && node.initializer) {
      const owner =
        ts.isClassLike(node.parent) && node.parent.name ? `${node.parent.name.text}.` : '';
      literal(node.initializer, `${owner}${keyName(node.name)}`);
    } else if (ts.isParameter(node) && node.initializer) {
      const fn = node.parent;
      literal(
        node.initializer,
        `${isFn(fn) || ts.isConstructorDeclaration(fn) ? nameOfFn(fn) : 'param'}.${keyName(node.name)}`,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** A callee whose string argument is shown to a person as a refusal: `toast.error(…)`, `new Error(…)`, `setError(…)`. */
const REFUSING_CALLEE =
  /(?:^|\.)(?:error|Error|toast|setError|fail|refuse|refine|superRefine|addIssue|super|custom|regex|min|max|length|nonempty|email|url|uuid)$/;
/** A callee whose string arguments are data, never page copy: a schema description, a log line, a test title. */
const DATA_CALLEE =
  /(?:^|\.)(?:describe|meta|console\.\w+|log\.\w+|logger\.\w+|debug|trace|test|it)$/;
const COMPARISONS = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

/**
 * Every sentence a file writes, wherever it writes it (REQ-43 BC-2, ISS-496 round 3). `inlineCopyOf`
 * and `returnedCopyOf` each read the places they name; a sentence written anywhere else (a constant
 * a component renders, an array element, the argument of `toast.error("…")`, a concatenation a
 * function returns) went unread, which is how a 25-word sentence passed as "0 over budget". This
 * reads every string, template and `+` concatenation of strings in the file, except where it is
 * plainly not copy: an import or export path, a property name, a type, a comparison or `case`, an
 * element-access key, and the argument of a data call (`.describe`, `console.*`, a logger).
 * A concatenation is one sentence, each non-literal part one word, and its literals are not read
 * again. A string that is not sentence-like (a class list, a path, a format) is data. An entry's
 * `kind` is `refusal` where the string is given to `toast.error`, `new Error`, `setError` or a
 * `throw`, which the budget lets run longer, and unset elsewhere; so it never depends on a name.
 * Each is `{file, line, key, text, kind?}`, `key` naming the shape and the function or variable
 * around it, e.g. `RULES.array`. `only` names the top-level declarations to read, for a file most
 * of which is not page copy (an agent's tool description); a name the file does not declare throws.
 * `props` (a RegExp) narrows the read to the strings that are the value of a property it matches
 * (`voidReason: \`…\``, through `?:`, `||`, `??` and parentheses), whichever declaration holds it: a
 * page line a core file writes into a column is read wherever that file is (ISS-1746).
 */
export function everyCopyOf(source, file, only = null, except = null, props = null) {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const found = [];
  const isText = (n) => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);
  const unwrap = (n) =>
    ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n)
      ? unwrap(n.expression)
      : n;
  /** The text a literal, template or `+` chain spells, or null where it holds no literal at all. */
  const spell = (raw) => {
    const n = unwrap(raw);
    if (isText(n)) return n.text;
    if (ts.isTemplateExpression(n))
      return n.head.text + n.templateSpans.map((s) => `{x}${s.literal.text}`).join('');
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = spell(n.left);
      const right = spell(n.right);
      if (left === null && right === null) return null;
      return `${left ?? '{x}'}${right ?? '{x}'}`;
    }
    return null;
  };
  const calleeOf = (call) => call.expression.getText(sf);
  const enclosingCall = (node) => {
    for (let p = node.parent; p && !ts.isBlock(p); p = p.parent) {
      if (ts.isCallExpression(p) || ts.isNewExpression(p)) return p;
      if (ts.isArrowFunction(p) || ts.isFunctionLike(p)) return null;
    }
    return null;
  };
  const argOf = (node) => {
    const call = enclosingCall(node);
    if (!call || !call.arguments?.includes(node)) return null;
    return call;
  };
  const shapeOf = (node) => {
    const p = node.parent;
    if (ts.isArrayLiteralExpression(p)) return 'array';
    if (ts.isReturnStatement(p) || ts.isArrowFunction(p)) return 'return';
    if (ts.isVariableDeclaration(p)) return 'const';
    if (ts.isJsxExpression(p)) return 'jsx';
    if (ts.isPropertyAssignment(p)) return 'property';
    if (ts.isBinaryExpression(p)) return 'expression';
    if (ts.isCallExpression(p) || ts.isNewExpression(p)) return 'argument';
    return 'string';
  };
  const around = (node) => {
    for (let p = node.parent; p; p = p.parent) {
      if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
      if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) && p.name)
        return p.name.getText(sf);
    }
    return 'file';
  };
  const skipped = (node) => {
    const p = node.parent;
    if (!p) return true;
    if (
      ts.isImportDeclaration(p) ||
      ts.isExportDeclaration(p) ||
      ts.isExternalModuleReference(p) ||
      ts.isLiteralTypeNode(p) ||
      ts.isCaseClause(p) ||
      (ts.isEnumMember(p) && p.name === node) ||
      (ts.isPropertyAssignment(p) && p.name === node) ||
      ts.isElementAccessExpression(p) ||
      ts.isImportTypeNode(p) ||
      ts.isTemplateLiteralTypeSpan?.(p)
    )
      return true;
    if (ts.isBinaryExpression(p) && COMPARISONS.has(p.operatorToken.kind)) return true;
    const call = argOf(node);
    return Boolean(call && DATA_CALLEE.test(calleeOf(call)));
  };
  const refusing = (node) => {
    // Climb out of `?:`, `||`, `??`, parentheses and an expression-bodied arrow to where the string lands.
    let at = node;
    for (
      let up = at.parent;
      up &&
      (ts.isConditionalExpression(up) ||
        ts.isParenthesizedExpression(up) ||
        ts.isAsExpression(up) ||
        (ts.isBinaryExpression(up) &&
          [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(
            up.operatorToken.kind,
          )) ||
        (ts.isArrowFunction(up) && up.body === at));
      up = at.parent
    )
      at = up;
    const p = at.parent;
    if (p && ts.isThrowStatement(p)) return true;
    if (p && ts.isPropertyAssignment(p) && /^(message|error)$/.test(p.name.getText(sf)))
      return true;
    const call = argOf(at);
    return Boolean(call && REFUSING_CALLEE.test(calleeOf(call)));
  };
  /** The name of the property a string is the value of, climbing out of `?:`, `||`, `??` and parentheses. */
  const propertyOf = (node) => {
    let at = node;
    for (
      let up = at.parent;
      up &&
      (ts.isConditionalExpression(up) ||
        ts.isParenthesizedExpression(up) ||
        ts.isAsExpression(up) ||
        ts.isSatisfiesExpression(up) ||
        (ts.isBinaryExpression(up) &&
          [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(
            up.operatorToken.kind,
          )));
      up = at.parent
    )
      at = up;
    return at.parent && ts.isPropertyAssignment(at.parent) && at.parent.initializer === at
      ? at.parent.name.getText(sf)
      : null;
  };
  const take = (node) => {
    if (props && !props.test(propertyOf(node) ?? '')) return;
    const text = spell(node)?.replace(/\s+/g, ' ').trim();
    if (text === undefined || text === null || !readable(text) || !sentenceLike(text)) return;
    if (skipped(node)) return;
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const entry = { file, line, key: `${around(node)}.${shapeOf(node)}`, text };
    if (refusing(node)) entry.kind = 'refusal';
    found.push(entry);
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node) || ts.isJsxText(node)) return;
    const whole =
      isText(node) ||
      ts.isTemplateExpression(node) ||
      (ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
        spell(node) !== null);
    if (whole) {
      // A `+` chain nested in another is read once, from its top.
      let up = node.parent;
      while (
        up &&
        (ts.isParenthesizedExpression(up) || ts.isAsExpression(up) || ts.isSatisfiesExpression(up))
      )
        up = up.parent;
      const inChain =
        up && ts.isBinaryExpression(up) && up.operatorToken.kind === ts.SyntaxKind.PlusToken;
      if (!inChain) take(node);
      if (ts.isTemplateExpression(node)) for (const s of node.templateSpans) visit(s.expression);
      else if (ts.isBinaryExpression(node)) {
        visit(node.left);
        visit(node.right);
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  if (only || except) {
    const asked = only ?? except;
    const declared = new Set();
    for (const statement of sf.statements) {
      const names = ts.isVariableStatement(statement)
        ? statement.declarationList.declarations.map((d) => d.name.getText(sf))
        : statement.name
          ? [statement.name.getText(sf)]
          : [];
      const named = names.filter((n) => asked.includes(n));
      for (const n of named) declared.add(n);
      if (only ? named.length > 0 : named.length === 0) visit(statement);
    }
    const missing = asked.filter((n) => !declared.has(n));
    if (missing.length > 0)
      throw new Error(
        `${file} declares no top-level ${missing.join(', ')}: the scan would read nothing of it`,
      );
  } else visit(sf);
  return found;
}

/**
 * The top-level declarations of a file that are keyed maps of strings: a `const` whose type is a
 * `Record<K, string>` (through `Partial`, `Readonly`, `Extract`) or an index signature to `string`,
 * with an object literal for value (ISS-1746). The check reads the maps a page line comes from
 * through `sources`; this names the ones nobody listed so each is read or said not to be a page.
 * A map without a type annotation, or one of objects, is not found: the limit of the shape.
 */
export function keyedMapsOf(source, file) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const mapOfStrings = /Record<[\s\S]*,\s*string\s*>|\{\s*\[\w+:\s*\w+\]:\s*string\s*\}/;
  const names = [];
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const d of statement.declarationList.declarations) {
      if (!d.type || !d.initializer || !ts.isIdentifier(d.name)) continue;
      const init = d.initializer;
      const literal =
        ts.isAsExpression(init) || ts.isSatisfiesExpression(init) ? init.expression : init;
      if (ts.isObjectLiteralExpression(literal) && mapOfStrings.test(d.type.getText(sf)))
        names.push(d.name.text);
    }
  }
  return names;
}
