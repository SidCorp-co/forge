// The direct tests of a change (REQ-36 BC-7, BC-17; Issue to release r20 `rule-merge`): one
// selection for every package, read by `scripts/test-changed.mjs` before a push and by
// `scripts/merge-check.mjs` before a merge.
//
// A test is direct for a touched file when it IS that file, when one of its import specifiers or
// `import.meta.glob` patterns resolves to it (one hop, never the import graph), when it reads it by
// path (`test-reads.mjs`), or when it declares the file
// with a `@direct-test-of <path>` line. Nothing widens past that: no share of the suite turns a
// selection into the whole suite, and a touched file no test reaches is reported, never covered by
// running more; a missed red widens by a declaration on the test that caught it (`rule-suite`).
//
// Given the base, an import selects only where it takes a name the change reaches (ISS-2353,
// ISS-2357); every importer of a change no name owns is selected, the reason printed beside it.
//
// A directory declaration may say what in a file can change the test's answer, in
// `@direct-test-when <regex>` lines beside it. The developer's run (`test-changed.mjs`) reads the
// touched file and lets the declaration select the test only when the file's text matches one; the
// merge check reads no such line, so before a merge every declaration selects as written (ISS-769).

import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { gitOut, globToRegExp, stripComments } from './gate.mjs';
import { testReader, typescript } from './test-reads.mjs';

/**
 * The workspace packages a test run from core's directory loads from their dist builds: core's
 * vitest configs alias neither to its source, and each exports only its dist (ISS-587).
 */
const CORE_LOADS_BUILT = ['@forge/observability', '@forge/contracts'];

/**
 * Where each package's tests live and which vitest config collects them. `cwd` is the package the
 * config belongs to; core's unit config also collects observability's and the scripts' tests.
 * `builds` are the workspace packages the collection's tests load from their dist builds, which
 * `package-builds.mjs` rebuilds before any of them runs: web-v2's config aliases the workspace
 * packages to their sources, and contracts' tests import from core only types. `ciJob` is the ci.yml
 * job that runs the collection on `main`, whose `changes` filter `outside-reads.mjs` holds a
 * declaration against.
 */
export const VITEST_COLLECTIONS = [
  {
    name: '@forge/core',
    ciJob: 'core',
    cwd: 'packages/core',
    config: 'vitest.config.ts',
    builds: CORE_LOADS_BUILT,
    test: /^packages\/core\/(src|tests\/helpers)\/.+\.test\.ts$/,
  },
  {
    name: '@forge/core integration',
    ciJob: 'core-integration',
    cwd: 'packages/core',
    config: 'vitest.integration.config.ts',
    builds: CORE_LOADS_BUILT,
    test: /^packages\/core\/tests\/integration\/.+\.test\.ts$/,
    integration: true,
  },
  {
    name: 'web-v2',
    ciJob: 'web',
    cwd: 'packages/web-v2',
    config: 'vitest.config.ts',
    builds: [],
    test: /^packages\/web-v2\/src\/.+\.test\.tsx?$/,
  },
  {
    name: '@forge/contracts',
    ciJob: 'web',
    cwd: 'packages/contracts',
    config: 'vitest.config.ts',
    builds: [],
    test: /^packages\/contracts\/src\/.+\.test\.ts$/,
  },
  {
    name: '@forge/observability',
    ciJob: 'core',
    cwd: 'packages/core',
    config: 'vitest.config.ts',
    builds: CORE_LOADS_BUILT,
    test: /^packages\/observability\/src\/.+\.test\.ts$/,
  },
  {
    name: 'scripts',
    ciJob: 'core',
    cwd: 'packages/core',
    config: 'vitest.config.ts',
    builds: CORE_LOADS_BUILT,
    test: /^scripts\/.+\.test\.mjs$/,
  },
  {
    name: '@forge/infra-agent',
    ciJob: 'core',
    cwd: 'packages/core',
    config: 'vitest.config.ts',
    builds: CORE_LOADS_BUILT,
    test: /^packages\/infra-agent\/src\/.+\.test\.mjs$/,
  },
  {
    name: 'ops',
    ciJob: 'core',
    cwd: 'packages/core',
    config: 'vitest.config.ts',
    builds: CORE_LOADS_BUILT,
    test: /^ops\/.+\.test\.mjs$/,
  },
  {
    name: '@forge/argument-tree',
    ciJob: 'core',
    cwd: 'packages/argument-tree',
    config: 'vitest.config.ts',
    builds: [],
    test: /^packages\/argument-tree\/tests\/.+\.test\.ts$/,
  },
];

const RUNNER_ROOT = 'packages/runner/crates/';

/** A touched file of this kind is code, so having no direct test is worth saying. */
const CODE_FILE = /\.(ts|tsx|mjs|js|rs)$/;

/** Every specifier a module names: static imports and re-exports, dynamic imports, vi.mock. */
const SPECIFIERS = [
  /\b(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*['"]([^'"]+)['"]/g,
  /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\bvi\.(?:mock|doMock|importActual|importMock)\(\s*['"]([^'"]+)['"]/g,
];

/** A comment line of its own: `// @direct-test-of <path>` or ` * @direct-test-of <path>`. */
const DECLARATION = /^[ \t]*(?:\/\/|\*)[ \t]*@direct-test-of[ \t]+(\S+)/gm;

/** A comment line of its own: `// @direct-test-when <regex>`, the rest of the line the pattern. */
const WHEN = /^[ \t]*(?:\/\/|\*)[ \t]*@direct-test-when[ \t]+(.*?)[ \t]*$/gm;

/**
 * Each `@direct-test-when` line of a test's text as `{ pattern, line }`, the pattern compiled with
 * the `m` flag. A pattern that does not compile is refused naming its test and line, since a
 * narrowing that cannot be read would otherwise select by a guess.
 */
export function whenPatternsOf(path, text) {
  return [...text.matchAll(WHEN)].map((m) => {
    const line = text.slice(0, m.index).split('\n').length;
    try {
      return { pattern: new RegExp(m[1], 'm'), line };
    } catch (err) {
      throw new Error(
        `${path}:${line}: @direct-test-when ${m[1]} is not a regular expression (${err.message}); write one JavaScript regex source per line`,
      );
    }
  });
}

export function specifiersOf(text) {
  const code = stripComments(text);
  const found = new Set();
  for (const re of SPECIFIERS) {
    for (const m of code.matchAll(re)) found.add(m[1]);
  }
  return [...found];
}

function clauseNames(clause) {
  const words = clause.trim().replace(/^type\s+/, '');
  if (words.includes('*')) return null;
  const braces = /\{([^}]*)\}/.exec(words);
  const names = new Set(
    (braces ? braces[1].split(',') : [])
      .map((part) =>
        part
          .trim()
          .replace(/^type\s+/, '')
          .split(/\s+as\s+/)[0]
          .trim(),
      )
      .filter(Boolean),
  );
  if ((braces ? words.replace(braces[0], '') : words).replace(/,/g, '').trim())
    names.add('default');
  return names;
}

const DESTRUCTURED_IMPORT =
  /(?:\b(?:const|let|var)\s*|\(\s*)\{([^{}]*)\}\s*=\s*await\s+import\(\s*['"]([^'"]+)['"]\s*\)/g;
const MEMBER_OF_IMPORT = /\bimport\(\s*['"]([^'"]+)['"]\s*\)\.([\w$]+)/g;

export function importedNamesOf(text) {
  const names = new Map();
  const add = (spec, got) => {
    const had = names.get(spec);
    if (had === null || got === null) names.set(spec, null);
    else names.set(spec, new Set([...(had ?? []), ...got]));
  };
  const code = stripComments(text)
    .replace(DESTRUCTURED_IMPORT, (_, list, spec) => {
      const parts = list.split(',').map((p) => p.trim());
      add(
        spec,
        parts.some((p) => p.startsWith('...'))
          ? null
          : new Set(parts.map((p) => p.split(/[:=]/)[0].trim()).filter(Boolean)),
      );
      return '';
    })
    .replace(MEMBER_OF_IMPORT, (_, spec, name) => {
      add(spec, ['then', 'catch', 'finally'].includes(name) ? null : new Set([name]));
      return '';
    });
  for (const m of code.matchAll(SPECIFIERS[0])) {
    add(m[1], clauseNames(/\b(?:import|export)\s([^'"`;]*?)\bfrom\s*['"]/.exec(m[0])[1]));
  }
  for (const re of SPECIFIERS.slice(1)) {
    for (const m of code.matchAll(re)) names.set(m[1], null);
  }
  return names;
}

const RE_EXPORT =
  /\bexport\s+(?:type\s+)?(?:\*\s+as\s+([\w$]+)|(\*)|\{([^}]*)\})\s*from\s*['"]([^'"]+)['"]\s*;?/g;

export function reExportsOf(text) {
  const entries = [];
  const rest = stripComments(text).replace(RE_EXPORT, (_, ns, star, list, spec) => {
    if (star) entries.push({ star: true, spec });
    else if (ns) entries.push({ name: ns, imported: '*', spec });
    for (const part of list?.split(',') ?? []) {
      const [imported, name = imported] = part
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/)
        .map((s) => s.trim());
      if (imported) entries.push({ name, imported, spec });
    }
    return '';
  });
  return rest.trim() === '' && entries.length > 0 ? entries : null;
}

export function barrelChange(headText, baseText, { sourceOf, sourceTouched }) {
  const now = reExportsOf(headText);
  const was = baseText === null ? null : reExportsOf(baseText);
  if (!now || !was) return undefined;
  const shape = (entries) => {
    const stars = new Set();
    const named = new Map();
    for (const e of entries) {
      const source = sourceOf(e.spec);
      if (e.star) stars.add(source);
      else named.set(e.name, { source, key: `${source}#${e.imported}` });
    }
    return { stars, named };
  };
  const [before, after] = [shape(was), shape(now)];
  const starsMoved =
    before.stars.size !== after.stars.size ||
    [...after.stars].some((s) => !before.stars.has(s) || sourceTouched(s));
  if (starsMoved) return null;
  const changed = new Set([...before.named.keys()].filter((name) => !after.named.has(name)));
  for (const [name, e] of after.named) {
    if (before.named.get(name)?.key !== e.key || sourceTouched(e.source)) changed.add(name);
  }
  return changed;
}

const MODULE_FILE = /\.(ts|tsx|mjs|js)$/;

/** Tokens without comments, whitespace or a trailing comma: a reformat is not a change. */
function tokensOf(ts, sf, node) {
  const out = [];
  const visit = (n) => {
    if (n.kind >= ts.SyntaxKind.FirstJSDocNode && n.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const kids = n.getChildren(sf);
    if (kids.length === 0) {
      if (n.end > n.pos) out.push(n.getText(sf));
      return;
    }
    for (const kid of kids) visit(kid);
  };
  visit(node);
  return out.filter((t, i) => !(t === ',' && /^[)\]}>]$/.test(out[i + 1] ?? ''))).join(' ');
}

function bindingNames(ts, name) {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((e) => (ts.isOmittedExpression(e) ? [] : bindingNames(ts, e.name)));
}

function runsOnLoad(ts, node) {
  const DEFERRED = [
    ts.SyntaxKind.FunctionDeclaration,
    ts.SyntaxKind.FunctionExpression,
    ts.SyntaxKind.ArrowFunction,
    ts.SyntaxKind.MethodDeclaration,
    ts.SyntaxKind.GetAccessor,
    ts.SyntaxKind.SetAccessor,
    ts.SyntaxKind.Constructor,
  ];
  const RUNS = [
    ts.SyntaxKind.CallExpression,
    ts.SyntaxKind.NewExpression,
    ts.SyntaxKind.TaggedTemplateExpression,
    ts.SyntaxKind.AwaitExpression,
    ts.SyntaxKind.Decorator,
    ts.SyntaxKind.ClassStaticBlockDeclaration,
  ];
  let runs = false;
  const visit = (n) => {
    if (ts.isTypeNode(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) return;
    if (DEFERRED.includes(n.kind) && n !== node) return;
    if (
      ts.isPropertyDeclaration(n) &&
      !n.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)
    ) {
      return;
    }
    if (RUNS.includes(n.kind)) runs = true;
    ts.forEachChild(n, visit);
  };
  if (ts.isFunctionDeclaration(node)) return false;
  visit(node);
  return runs;
}

function identifiersOf(ts, node) {
  const found = new Set();
  const visit = (n) => {
    if (ts.isIdentifier(n)) found.add(n.text);
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

const has = (node, kind) => node.modifiers?.some((m) => m.kind === kind) ?? false;

export function moduleShape(path, text) {
  const ts = typescript();
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  if (sf.parseDiagnostics?.length) return null;
  const shape = {
    decls: new Map(),
    exports: new Map(),
    bindings: new Map(),
    imports: [],
    defaults: [],
    stars: [],
    other: [],
  };
  const declare = (name, statement, type) => {
    const d = shape.decls.get(name) ?? { tokens: [], refs: new Set(), runs: false, type };
    d.tokens.push(tokensOf(ts, sf, statement));
    for (const r of identifiersOf(ts, statement)) if (r !== name) d.refs.add(r);
    d.runs ||= runsOnLoad(ts, statement);
    shape.decls.set(name, d);
  };
  for (const st of sf.statements) {
    const tokens = tokensOf(ts, sf, st);
    if (ts.isImportDeclaration(st) || ts.isImportEqualsDeclaration(st)) {
      shape.imports.push(tokens);
      const clause = ts.isImportDeclaration(st) ? st.importClause : null;
      const spec = ts.isImportDeclaration(st) ? st.moduleSpecifier.text : null;
      if (clause?.name) shape.bindings.set(clause.name.text, { spec, imported: 'default' });
      const named = clause?.namedBindings;
      if (named && ts.isNamespaceImport(named)) {
        shape.bindings.set(named.name.text, { spec, imported: '*' });
      }
      for (const el of named && ts.isNamedImports(named) ? named.elements : []) {
        shape.bindings.set(el.name.text, { spec, imported: (el.propertyName ?? el.name).text });
      }
      continue;
    }
    if (ts.isExportAssignment(st)) {
      shape.defaults.push(tokens);
      declare('#default', st, false);
      shape.exports.set('default', { key: 'local:#default', local: '#default' });
      continue;
    }
    if (ts.isExportDeclaration(st)) {
      const spec = st.moduleSpecifier?.text;
      const clause = st.exportClause;
      if (!clause) shape.stars.push(spec);
      else if (ts.isNamespaceExport(clause)) {
        shape.exports.set(clause.name.text, { key: `from:${spec}#*`, spec });
      } else {
        for (const el of clause.elements) {
          const local = (el.propertyName ?? el.name).text;
          shape.exports.set(
            el.name.text,
            spec ? { key: `from:${spec}#${local}`, spec } : { key: `local:${local}`, local },
          );
        }
      }
      continue;
    }
    const names = ts.isVariableStatement(st)
      ? st.declarationList.declarations.flatMap((d) => bindingNames(ts, d.name))
      : (ts.isFunctionDeclaration(st) ||
            ts.isClassDeclaration(st) ||
            ts.isInterfaceDeclaration(st) ||
            ts.isTypeAliasDeclaration(st) ||
            ts.isEnumDeclaration(st) ||
            (ts.isModuleDeclaration(st) && ts.isIdentifier(st.name))) &&
          st.name
        ? [st.name.text]
        : [];
    if (names.length === 0 && !has(st, ts.SyntaxKind.DefaultKeyword)) {
      shape.other.push({ tokens, refs: identifiersOf(ts, st) });
      continue;
    }
    const type = ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st);
    for (const name of names) declare(name, st, type);
    if (has(st, ts.SyntaxKind.DefaultKeyword)) {
      shape.defaults.push(tokens);
      declare('#default', st, false);
      shape.exports.set('default', { key: 'local:#default', local: '#default' });
    } else if (has(st, ts.SyntaxKind.ExportKeyword)) {
      for (const name of names) shape.exports.set(name, { key: `local:${name}`, local: name });
    }
  }
  for (const [name, e] of shape.exports) {
    const bound = e.local && shape.bindings.get(e.local);
    if (bound)
      shape.exports.set(name, { key: `from:${bound.spec}#${bound.imported}`, spec: bound.spec });
  }
  return shape;
}

// `{ names }`: exports whose tokens changed, use a changed name or were added, removed or
// re-pointed (ISS-2357); `{ names: null, why }` where no name owns the change.
export function moduleChange(path, headText, baseText, { sourceOf, sourceTouched }) {
  const every = (why) => ({ names: null, why });
  if (baseText === null) return every('the file is new');
  const [was, now] = [moduleShape(path, baseText), moduleShape(path, headText)];
  if (!now || !was) return every(`${now ? 'its base' : 'it'} does not parse`);
  const same = (a, b) => a.join('\n') === b.join('\n');
  if (!same(was.imports, now.imports)) return every('an import changed');
  if (!same(was.defaults, now.defaults)) return every('its default export changed');
  if (!same(was.stars, now.stars) || now.stars.some((s) => sourceTouched(sourceOf(s)))) {
    return every('a star re-export moved or its source changed');
  }
  const otherTokens = (shape) => shape.other.map((o) => o.tokens);
  if (!same(otherTokens(was), otherTokens(now))) return every('module-level code changed');
  const decls = [...was.decls, ...now.decls];
  const changed = new Set(
    [...new Set([...was.decls.keys(), ...now.decls.keys()])].filter(
      (name) => !same(was.decls.get(name)?.tokens ?? [], now.decls.get(name)?.tokens ?? []),
    ),
  );
  for (const name of changed) {
    if (!(now.decls.get(name) ?? was.decls.get(name)).type) continue;
    const user = decls.find(([other, d]) => other !== name && d.refs.has(name));
    if (user) return every(`type ${name} changed and ${user[0]} uses it`);
  }
  for (let grew = true; grew; ) {
    grew = false;
    for (const [name, d] of decls) {
      if (!changed.has(name) && [...d.refs].some((r) => changed.has(r))) {
        changed.add(name);
        grew = true;
      }
    }
  }
  const runner = decls.find(([name, d]) => changed.has(name) && d.runs);
  if (runner) return every(`${runner[0]} changed and runs code when the module loads`);
  const user = now.other.find((o) => [...o.refs].some((r) => changed.has(r)));
  if (user) return every('module-level code uses a changed name');
  const names = new Set();
  for (const name of new Set([...was.exports.keys(), ...now.exports.keys()])) {
    const [a, b] = [was.exports.get(name), now.exports.get(name)];
    if (a?.key !== b?.key) names.add(name);
    else if (b.local ? changed.has(b.local) : sourceTouched(sourceOf(b.spec))) names.add(name);
  }
  return { names };
}

export function changedNames(root, base, touched, known) {
  const aliasesOf = aliasReader(root);
  const all = new Set(touched.map((t) => t.path));
  const read = (p) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : null);
  const sourceOf = (from) => (spec) =>
    resolveSpecifier(from, spec, { known, aliasesOf }) ?? `spec:${spec}`;
  const sourceTouched = (source, seen = new Set()) => {
    if (all.has(source)) return true;
    if (seen.has(source) || !known.has(source)) return false;
    seen.add(source);
    const text = read(source);
    const entries = text === null ? null : reExportsOf(text);
    return (entries ?? []).some((e) => sourceTouched(sourceOf(source)(e.spec), seen));
  };
  const changes = new Map();
  for (const { path, change } of touched) {
    if (change === 'removed' || !MODULE_FILE.test(path)) continue;
    const head = read(path);
    if (head === null) continue;
    const was = gitOut(['show', `${base}:${path}`], root);
    const opts = { sourceOf: sourceOf(path), sourceTouched: (s) => sourceTouched(s) };
    const barrel = reExportsOf(head) === null ? undefined : barrelChange(head, was, opts);
    changes.set(
      path,
      barrel === undefined
        ? moduleChange(path, head, was, opts)
        : barrel === null
          ? { names: null, why: 'a star re-export moved or its source changed' }
          : { names: barrel },
    );
  }
  return changes;
}

/** Each `@direct-test-of` line of a source text as `{ path, line }`, line counted from 1. */
export function declarationLinesOf(text) {
  return [...text.matchAll(DECLARATION)].map((m) => ({
    path: m[1].replace(/^\.\//, ''),
    line: text.slice(0, m.index).split('\n').length,
  }));
}

/** The repo paths a test declares itself direct for: a file, or a directory when it ends in `/`. */
export function declarationsOf(text) {
  return declarationLinesOf(text).map((d) => d.path);
}

/** An `import.meta.glob(` call's first argument: one string literal, or an array of them. */
const GLOB_CALL =
  /\bimport\.meta\.glob\s*(?:<[^>()]*>)?\s*\(\s*(\[[^\]]*\]|'[^'\n]*'|"[^"\n]*"|`[^`$]*`)/g;
const LITERAL = /'([^'\n]*)'|"([^"\n]*)"|`([^`$]*)`/g;

/**
 * The patterns of every `import.meta.glob` call a source text makes, comments aside. Vite expands
 * each into static imports of the files it matches before the module runs, so a pattern names those
 * files as a specifier does; vite refuses a pattern that is not a literal, so the literals are all.
 */
export function globPatternsOf(text) {
  const found = [];
  for (const call of stripComments(text).matchAll(GLOB_CALL)) {
    for (const m of call[1].matchAll(LITERAL)) found.push(m[1] ?? m[2] ?? m[3]);
  }
  return found;
}

/** `a/{b,c}.ts` → `a/b.ts`, `a/c.ts`: vite's brace sets, expanded before `*` and `**` are matched. */
function expandBraces(pattern) {
  const m = /\{([^{}]*)\}/.exec(pattern);
  if (!m) return [pattern];
  const [head, tail] = [pattern.slice(0, m.index), pattern.slice(m.index + m[0].length)];
  return m[1].split(',').flatMap((alt) => expandBraces(`${head}${alt}${tail}`));
}

/**
 * The known files the glob patterns of `from` match: `./` and `../` from its directory, `/` from its
 * package (vite's root), an alias through its package's tsconfig `paths`, a `!` pattern taken away.
 * `*`, `**` and `{a,b}` are matched; a pattern naming another magic character matches nothing here,
 * so the file it loads stays reported as reached by no test rather than selected by a guess.
 */
export function globReaches(from, patterns, { known, aliasesOf }) {
  const anchor = (pattern) => {
    if (pattern.startsWith('./') || pattern.startsWith('../')) {
      return posix.normalize(posix.join(posix.dirname(from), pattern));
    }
    if (pattern.startsWith('/')) return posix.join(packageOf(from) ?? '', pattern.slice(1));
    if (pattern.startsWith('**')) return posix.join(packageOf(from) ?? '', pattern);
    for (const { alias, target } of aliasesOf(packageOf(from) ?? 'packages/core')) {
      const prefix = alias.endsWith('/*') ? alias.slice(0, -1) : null;
      if (prefix && pattern.startsWith(prefix)) {
        return target.replace('*', pattern.slice(prefix.length));
      }
    }
    return null;
  };
  const matchers = (list) =>
    list.flatMap((p) => {
      const anchored = anchor(p);
      return anchored === null ? [] : expandBraces(anchored).map(globToRegExp);
    });
  const keep = matchers(patterns.filter((p) => !p.startsWith('!')));
  const drop = matchers(patterns.filter((p) => p.startsWith('!')).map((p) => p.slice(1)));
  if (keep.length === 0) return [];
  return [...known].filter(
    (path) =>
      path !== from && keep.some((re) => re.test(path)) && !drop.some((re) => re.test(path)),
  );
}

export function declarationCovers(declared, path) {
  return declared.endsWith('/') ? path.startsWith(declared) : path === declared;
}

/**
 * JSONC without its comments: a `//` or `/*` inside a string is text, not a comment. A tsconfig's
 * `"@/*"` beside `"**\/*.ts"` otherwise reads as one comment and swallows the `paths` block.
 */
export function stripJsonComments(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
    } else if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

export function tsPaths(root, pkgDir) {
  const file = join(root, pkgDir, 'tsconfig.json');
  if (!existsSync(file)) return [];
  const text = stripJsonComments(readFileSync(file, 'utf8')).replace(/,(\s*[}\]])/g, '$1');
  let paths;
  try {
    paths = JSON.parse(text).compilerOptions?.paths ?? {};
  } catch (err) {
    // an unread alias drops every test importing through it from the selection, silently
    throw new Error(
      `${pkgDir}/tsconfig.json cannot be read for its paths, so no alias import can be resolved: ${err.message}`,
    );
  }
  return Object.entries(paths).map(([alias, [target]]) => ({
    alias,
    target: posix.normalize(posix.join(pkgDir, target)),
  }));
}

const EXTENSIONS = ['', '.ts', '.tsx', '.mjs', '.js', '/index.ts', '/index.tsx'];

function resolveFile(known, path) {
  const stem = path.replace(/\.(js|mjs)$/, '');
  for (const candidate of [path, ...EXTENSIONS.map((ext) => `${stem}${ext}`)]) {
    if (known.has(candidate)) return candidate;
  }
  return null;
}

function packageOf(path) {
  const m = /^packages\/[^/]+/.exec(path);
  return m ? m[0] : null;
}

/**
 * The repo path a specifier in `from` resolves to, or null when it names a package outside the
 * workspace. Relative specifiers and the tsconfig aliases of `from`'s package are followed.
 */
export function resolveSpecifier(from, specifier, { known, aliasesOf }) {
  if (specifier.startsWith('.')) {
    return resolveFile(known, posix.normalize(posix.join(posix.dirname(from), specifier)));
  }
  for (const { alias, target } of aliasesOf(packageOf(from) ?? 'packages/core')) {
    if (alias.endsWith('/*')) {
      const prefix = alias.slice(0, -1);
      if (specifier.startsWith(prefix)) {
        return resolveFile(known, target.replace('*', specifier.slice(prefix.length)));
      }
    } else if (specifier === alias) {
      return resolveFile(known, target);
    }
  }
  return null;
}

export function knownFiles(root) {
  const tracked = gitOut(['ls-files'], root);
  const untracked = gitOut(['ls-files', '--others', '--exclude-standard'], root);
  if (tracked === null || untracked === null) {
    throw new Error('git ls-files failed, so no test can be indexed');
  }
  return new Set(`${tracked}\n${untracked}`.split('\n').filter(Boolean));
}

export function aliasReader(root) {
  const aliasCache = new Map();
  return (pkgDir) => {
    if (!aliasCache.has(pkgDir)) aliasCache.set(pkgDir, tsPaths(root, pkgDir));
    return aliasCache.get(pkgDir);
  };
}

/** For each test file of every collection: the repo paths it reaches in one hop, and declares. */
export function indexTests(root, known) {
  const aliasesOf = aliasReader(root);
  const read = (p) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : null);
  const readsBy = testReader({ known, aliasesOf, read });
  const tests = [];
  for (const path of [...known].sort()) {
    const collection = VITEST_COLLECTIONS.find((c) => c.test.test(path));
    if (!collection || !existsSync(join(root, path))) continue;
    const text = readFileSync(join(root, path), 'utf8');
    const reaches = new Set();
    const imports = new Map();
    for (const [spec, names] of importedNamesOf(text)) {
      const hit = resolveSpecifier(path, spec, { known, aliasesOf });
      if (!hit) continue;
      reaches.add(hit);
      const had = imports.get(hit);
      imports.set(hit, had === null || names === null ? null : new Set([...(had ?? []), ...names]));
    }
    const wholly = [
      ...globReaches(path, globPatternsOf(text), { known, aliasesOf }),
      ...readsBy(path, text),
    ];
    for (const hit of wholly) {
      reaches.add(hit);
      imports.set(hit, null);
    }
    const declares = declarationsOf(text);
    const when = whenPatternsOf(path, text);
    if (when.length > 0 && declares.length === 0) {
      throw new Error(
        `${path}:${when[0].line}: @direct-test-when narrows the test's @direct-test-of declarations, and it makes none, so the line narrows nothing; declare the path it guards or remove the line`,
      );
    }
    tests.push({ path, collection, reaches, imports, declares, when: when.map((w) => w.pattern) });
  }
  return tests;
}

/**
 * The direct selection for `touched` (repo paths, removed files excluded by the caller): per
 * collection the test files and the touched paths that selected each, the touched code files no
 * TypeScript test reaches, and the tests a `@direct-test-when` narrowing left out.
 *
 * `textOf` (the developer's run passes one; the merge check does not) reads a touched file's text.
 * Given it, a test's directory declarations select a file only when that text matches one of the
 * test's `@direct-test-when` patterns, if it has any; a file it cannot read (null), and a file
 * declared by its exact path, is selected. Without
 * it, every declaration selects as written. Runner files are selected by `runnerSelection`.
 */
export function selectDirect(touched, tests, { textOf, changes } = {}) {
  const byCollection = new Map();
  const reached = new Set();
  const narrowed = [];
  const isTest = new Set(tests.map((t) => t.path));
  const texts = new Map();
  const textFor = (t) => {
    if (!texts.has(t)) texts.set(t, textOf(t));
    return texts.get(t);
  };
  const when = (test, t) => {
    if (!textOf || !test.when?.length) return true;
    const text = textFor(t);
    return text === null || test.when.some((re) => re.test(text));
  };
  const reaches = (test, t) => {
    if (!test.reaches.has(t)) return false;
    const changed = changes?.get(t)?.names;
    const names = test.imports?.get(t);
    return !changed || !names || [...names].some((n) => changed.has(n));
  };
  for (const test of tests) {
    // A touched test runs itself; a directory declaration names the code a test guards, never
    // another test under it. A test that reads another test's text names it by its exact path.
    const declared = touched.filter(
      (t) =>
        t !== test.path &&
        !reaches(test, t) &&
        test.declares.some((d) => (isTest.has(t) ? d === t : declarationCovers(d, t))),
    );
    // a path declared exactly is selected as written; a directory is what the lines narrow
    const matched = declared.filter((t) => test.declares.includes(t) || when(test, t));
    const because = touched.filter(
      (t) => t === test.path || reaches(test, t) || matched.includes(t),
    );
    if (because.length === 0) {
      if (declared.length > 0) narrowed.push({ test: test.path, files: declared });
      continue;
    }
    for (const t of because) reached.add(t);
    const entry = byCollection.get(test.collection.name) ?? {
      collection: test.collection,
      files: [],
    };
    const why = because.flatMap((t) => {
      const reason = changes?.get(t)?.why;
      return reason && test.reaches.has(t) ? [`every importer of ${t}: ${reason}`] : [];
    });
    entry.files.push({ test: test.path, because, ...(why.length ? { why } : {}) });
    byCollection.set(test.collection.name, entry);
  }
  const untested = touched.filter(
    (t) => CODE_FILE.test(t) && !t.startsWith(RUNNER_ROOT) && !reached.has(t),
  );
  return { collections: [...byCollection.values()], untested, narrowed };
}

/**
 * The runner's touched Rust files, by crate: the module path each source file is (`a::b` for
 * `src/a/b.rs`, `a` for `src/a/mod.rs`, `` for the crate root), and each integration test file
 * touched under `tests/`. Which test names a module owns is read from `cargo test -- --list` by
 * `ownedTests`, because only the compiler knows the inline test modules.
 */
export function runnerSelection(touched) {
  const crates = new Map();
  for (const path of touched) {
    if (!path.startsWith(RUNNER_ROOT) || !path.endsWith('.rs')) continue;
    const [crate, area, ...rest] = path.slice(RUNNER_ROOT.length).split('/');
    const entry = crates.get(crate) ?? { crate, modules: [], testTargets: [], untested: [] };
    if (area === 'src') {
      entry.modules.push({ path, module: modulePathOf(rest) });
    } else if (area === 'tests' && rest.length === 1) {
      entry.testTargets.push({ path, target: rest[0].replace(/\.rs$/, '') });
    } else {
      entry.untested.push(path);
    }
    crates.set(crate, entry);
  }
  return [...crates.values()];
}

/** `['a', 'b.rs']` → `a::b`; `mod.rs` names its directory; `lib.rs`, `main.rs` and bins the root. */
export function modulePathOf(segments) {
  if (segments[0] === 'bin') return '';
  const parts = [...segments];
  const last = parts.pop()?.replace(/\.rs$/, '');
  if (last && last !== 'mod' && !(parts.length === 0 && (last === 'lib' || last === 'main'))) {
    parts.push(last);
  }
  return parts.join('::');
}

/** A module that is a file of tests for its parent: `tests.rs`, or `<name>_tests.rs` beside it. */
const TEST_MODULE = /(^|::)(tests|[a-z0-9_]+_tests)$/;

/**
 * The listed test names a touched module's tests are: names whose nearest enclosing module with a
 * file of its own is that module, or a tests file of it (`a/tests.rs`, `a/cancel_tests.rs`). Inline
 * modules (`mod tests { … }`) have no file, so their tests belong to the file that declares them.
 */
export function ownedTests(listed, module, fileModules) {
  return listed.filter((name) => {
    const segments = name.split('::').slice(0, -1);
    for (let i = segments.length; i >= 0; i--) {
      const candidate = segments.slice(0, i).join('::');
      if (!fileModules.has(candidate)) continue;
      if (candidate === module) return true;
      const parent = segments.slice(0, Math.max(0, i - 1)).join('::');
      return TEST_MODULE.test(candidate) && parent === module;
    }
    return false;
  });
}

/** The module paths that have a file of their own in a crate's `src/`. */
export function fileModulesOf(known, crate) {
  const prefix = `${RUNNER_ROOT}${crate}/src/`;
  const modules = new Set(['']);
  for (const path of known) {
    if (path.startsWith(prefix) && path.endsWith('.rs')) {
      modules.add(modulePathOf(path.slice(prefix.length).split('/')));
    }
  }
  return modules;
}

/** The test names `cargo test -- --list` printed, one `name: test` line each. */
export function listedTestNames(stdout) {
  return stdout
    .split('\n')
    .map((l) => /^(\S+): test$/.exec(l.trim())?.[1])
    .filter(Boolean);
}
