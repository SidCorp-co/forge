// The files a test reads by path, which no import names: a fixture it opens, a source file it reads
// as text. The direct selection runs the test when one changes, and the test cache keys on it
// (ISS-2292, ISS-2033), so a change to such a file alone never passes with the test left out.

import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { moduleLoader, readsOf } from './outside-reads.mjs';

/** Source that can name no path is not parsed. */
const MAY_READ = /readFile|readdir|new URL|import\.meta|__dirname|fixtures/;
const IN_FIXTURES = /(^|\/)fixtures(\/|$)/;

let compiler;
function typescript() {
  if (compiler) return compiler;
  try {
    compiler = createRequire(new URL('../../packages/core/package.json', import.meta.url))(
      'typescript',
    );
  } catch (err) {
    throw new Error(
      `the files a test reads by path cannot be read: the TypeScript compiler @forge/core declares is not installed (${err.message}) — run \`pnpm install\``,
    );
  }
  return compiler;
}

/** The literal a path under `fixtures/` starts with, also where a template builds the rest. */
function fixtureLiterals(ts, path, source) {
  const found = [];
  const visit = (node) => {
    const text =
      ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
        ? node.text
        : ts.isTemplateExpression(node)
          ? node.head.text
          : null;
    if (text !== null && IN_FIXTURES.test(text))
      found.push({ text, open: ts.isTemplateExpression(node) });
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false));
  return found;
}

/**
 * A reader of `(path, source)` answering the tracked files `path` reads: each file it hands a path
 * of to a call, and every file of a `fixtures/` directory it names. A directory outside `fixtures/`
 * is left to `@direct-test-of`, as a scan of a source tree would otherwise run on any change in it.
 */
export function testReader({ known, aliasesOf, read }) {
  const load = moduleLoader({ known, aliasesOf, read });
  const under = (dir) => [...known].filter((f) => f.startsWith(`${dir}/`));
  return (path, source) => {
    if (!MAY_READ.test(source)) return [];
    const ts = typescript();
    const files = new Set();
    for (const r of readsOf({ ts, path, source, known, load })) {
      if (r.kind === 'file') files.add(r.target);
      else if (IN_FIXTURES.test(r.target)) for (const f of under(r.target)) files.add(f);
    }
    for (const { text, open } of fixtureLiterals(ts, path, source)) {
      const from = text.startsWith('.') ? posix.dirname(path) : '';
      if (from === '' && !known.has(text) && !text.startsWith('packages/')) continue;
      let target = posix.normalize(posix.join(from || '.', text)).replace(/\/$/, '');
      if (open && !text.endsWith('/')) target = posix.dirname(target);
      if (known.has(target)) files.add(target);
      else if (IN_FIXTURES.test(target)) for (const f of under(target)) files.add(f);
    }
    files.delete(path);
    return [...files];
  };
}
