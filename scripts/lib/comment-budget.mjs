// Scanner for the comment budget (REQ-140 BC-5): reads JavaScript, TypeScript, Rust, SQL, CSS or shell once and says per line whether it is
// blank, code, a comment or a directive. Numerator: non-blank lines with prose comment text. Denominator: non-blank lines.
// Directives (suppressions, test-selection declarations, shebang, shellcheck, licence header) are not comments.
// Which file kinds are code files (CI YAML and Dockerfiles are not): scripts/README.md.

const REGEX_KEYWORDS = new Set([
  'return',
  'typeof',
  'case',
  'in',
  'of',
  'instanceof',
  'delete',
  'void',
  'throw',
  'new',
  'else',
  'do',
  'yield',
  'await',
]);

const DIRECTIVE =
  /^(?:eslint(?:-disable(?:-next-line|-line)?|-enable|-env)?\b|@ts-(?:expect-error|ignore|nocheck|check)\b|biome-ignore\b|prettier-ignore\b|istanbul ignore\b|c8 ignore\b|v8 ignore\b|@vitest-environment\b|@jsxImportSource\b|@jsx\b|@direct-test-of\b|@direct-test-when\b|@gate-input\b|@vite-ignore\b|webpackChunkName\b|[@#]__PURE__\b|<reference\s|#region\b|#endregion\b|>\s*statement-breakpoint\b|shellcheck\s|stylelint-(?:disable|enable)\b)/;

const LICENCE = /\b(?:copyright|spdx-license-identifier|@license|@preserve|licensed under)\b/i;

const GENERATED_HEAD =
  /^\s*(?:\/\/|\/\*+|\*|--|#(?!!))\s*(?:@generated\b|auto-?generated\b|code generated\b|do not edit\b)/i;

export function isGenerated(path, text) {
  if (/\.generated\.(?:[cm]?[jt]sx?|rs|sql|css|sh)$/.test(path)) return true;
  return text.split('\n', 3).some((l) => GENERATED_HEAD.test(l));
}

function bodyOf(segment) {
  return segment
    .replace(/^\s*(?:\/\/+|\/\*+)?/, '')
    .replace(/\*+\/\s*$/, '')
    .replace(/^\s*\*+(?!\/)/, '')
    .trim();
}

const isIdentChar = (c) => c !== undefined && /[A-Za-z0-9_$]/.test(c);

export function isShellShebang(text) {
  const m = /^#!\s*(\S+)(?:[ \t]+(\S+))?/.exec(text);
  if (!m) return false;
  const name = (p) => p?.slice(p.lastIndexOf('/') + 1);
  const interpreter = name(m[1]) === 'env' ? name(m[2]) : name(m[1]);
  return interpreter === 'sh' || interpreter === 'bash';
}

// An extensionless path is a code file only as a shell script, so it needs its text; null is not code.
export function languageOf(path, text = '') {
  if (path.endsWith('.rs')) return 'rust';
  if (path.endsWith('.sql')) return 'sql';
  if (path.endsWith('.css')) return 'css';
  if (/\.(?:sh|bash)$/.test(path)) return 'shell';
  if (!/\.[^/]*$/.test(path)) return isShellShebang(text) ? 'shell' : null;
  return 'js';
}

export function classifyLines(text, lang = 'js') {
  if (lang === 'rust') return kindsOf(text, scanRust(text));
  if (lang === 'sql') return kindsOf(text, scanSql(text));
  if (lang === 'css') return kindsOf(text, scanCss(text));
  if (lang === 'shell') return kindsOf(text, scanShell(text));
  return kindsOf(text, scanJs(text));
}

function scanJs(text) {
  const lines = text.split('\n');
  const code = new Array(lines.length).fill(false);
  const directive = new Array(lines.length).fill(false);
  const groups = [];

  let i = 0;
  let line = 0;
  let prev = '';
  let prevWord = '';
  const subs = [];
  let seenCode = false;
  const n = text.length;

  const segmentEnd = (from) => {
    const e = text.indexOf('\n', from);
    return e === -1 ? n : e;
  };

  if (text.startsWith('#!')) {
    directive[0] = true;
    i = segmentEnd(0);
  }

  const startGroup = (kind) => {
    const g = { kind, lines: [], sawCodeBefore: seenCode };
    groups.push(g);
    return g;
  };
  const lastLineGroup = () => groups[groups.length - 1];

  while (i < n) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '\n') {
      line += 1;
      i += 1;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      i += 1;
      continue;
    }
    if (c === '/' && next === '/') {
      const end = segmentEnd(i);
      const segment = text.slice(i, end);
      const last = lastLineGroup();
      const joins =
        last?.kind === 'line' &&
        last.lines.at(-1)?.line === line - 1 &&
        !code[line] &&
        !code[line - 1];
      const g = joins ? last : startGroup('line');
      g.lines.push({ line, body: bodyOf(segment) });
      i = end;
      continue;
    }
    if (c === '/' && next === '*') {
      const g = startGroup('block');
      let j = i + 2;
      let segFrom = i;
      for (;;) {
        if (j >= n) {
          g.lines.push({ line, body: bodyOf(text.slice(segFrom, n)) });
          i = n;
          break;
        }
        if (text[j] === '*' && text[j + 1] === '/') {
          g.lines.push({ line, body: bodyOf(text.slice(segFrom, j + 2)) });
          i = j + 2;
          break;
        }
        if (text[j] === '\n') {
          g.lines.push({ line, body: bodyOf(text.slice(segFrom, j)) });
          line += 1;
          segFrom = j + 1;
        }
        j += 1;
      }
      continue;
    }
    code[line] = true;
    seenCode = true;
    if (subs.length > 0 && c === '{') {
      subs[subs.length - 1] += 1;
      prev = c;
      i += 1;
      continue;
    }
    if (subs.length > 0 && c === '}') {
      if (subs[subs.length - 1] === 0) {
        subs.pop();
        i = scanTemplate(i + 1);
        prev = '`';
        continue;
      }
      subs[subs.length - 1] -= 1;
      prev = c;
      i += 1;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== c && text[j] !== '\n') {
        if (text[j] === '\\') j += 1;
        j += 1;
      }
      i = text[j] === c ? j + 1 : j;
      prev = c;
      prevWord = '';
      continue;
    }
    if (c === '`') {
      i = scanTemplate(i + 1);
      prev = '`';
      prevWord = '';
      continue;
    }
    if (c === '/') {
      const regexAllowed =
        prev !== '<' &&
        (prev === '' ||
          (!isIdentChar(prev) && ![')', ']', '"', "'", '`'].includes(prev)) ||
          (isIdentChar(prev) && REGEX_KEYWORDS.has(prevWord)));
      if (regexAllowed) {
        let j = i + 1;
        let inClass = false;
        while (j < n && text[j] !== '\n') {
          const d = text[j];
          if (d === '\\') j += 1;
          else if (d === '[') inClass = true;
          else if (d === ']') inClass = false;
          else if (d === '/' && !inClass) break;
          j += 1;
        }
        if (text[j] === '/') {
          j += 1;
          while (isIdentChar(text[j])) j += 1;
          i = j;
          prev = ')';
          prevWord = '';
          continue;
        }
      }
      prev = '/';
      prevWord = '';
      i += 1;
      continue;
    }
    if (isIdentChar(c)) {
      let j = i;
      while (isIdentChar(text[j])) j += 1;
      prevWord = text.slice(i, j);
      prev = text[j - 1];
      i = j;
      continue;
    }
    prev = c;
    prevWord = '';
    i += 1;
  }

  function scanTemplate(from) {
    let j = from;
    while (j < n) {
      const d = text[j];
      if (d === '\n') {
        line += 1;
        j += 1;
        code[line] = true;
      } else if (d === '\\') {
        if (text[j + 1] === '\n') {
          line += 1;
          code[line] = true;
        }
        j += 2;
      } else if (d === '`') {
        return j + 1;
      } else if (d === '$' && text[j + 1] === '{') {
        subs.push(0);
        return j + 2;
      } else {
        j += 1;
      }
    }
    return j;
  }

  return { code, directive, groups };
}

const rustBodyOf = (segment) =>
  segment
    .replace(/^\s*(?:\/\/[/!]*|\/\*[*!]*)?/, '')
    .replace(/\*+\/\s*$/, '')
    .replace(/^\s*\*+(?!\/)/, '')
    .trim();

function scanRust(text) {
  const lines = text.split('\n');
  const code = new Array(lines.length).fill(false);
  const directive = new Array(lines.length).fill(false);
  const groups = [];
  const n = text.length;
  let i = 0;
  let line = 0;
  let seenCode = false;

  const segmentEnd = (from) => {
    const e = text.indexOf('\n', from);
    return e === -1 ? n : e;
  };
  const startGroup = (kind) => {
    const g = { kind, lines: [], sawCodeBefore: seenCode };
    groups.push(g);
    return g;
  };
  const quotedUntil = (from, close, escapes) => {
    let j = from;
    while (j < n) {
      if (escapes && text[j] === '\\') {
        if (text[j + 1] === '\n') {
          line += 1;
          code[line] = true;
        }
        j += 2;
        continue;
      }
      if (text.startsWith(close, j)) return j + close.length;
      if (text[j] === '\n') {
        line += 1;
        code[line] = true;
      }
      j += 1;
    }
    return n;
  };

  while (i < n) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '\n') {
      line += 1;
      i += 1;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      i += 1;
      continue;
    }
    if (c === '/' && next === '/') {
      const end = segmentEnd(i);
      const last = groups[groups.length - 1];
      const joins =
        last?.kind === 'line' &&
        last.lines.at(-1)?.line === line - 1 &&
        !code[line] &&
        !code[line - 1];
      const g = joins ? last : startGroup('line');
      g.lines.push({ line, body: rustBodyOf(text.slice(i, end)) });
      i = end;
      continue;
    }
    if (c === '/' && next === '*') {
      const g = startGroup('block');
      let depth = 1;
      let j = i + 2;
      let segFrom = i;
      while (j < n && depth > 0) {
        if (text[j] === '/' && text[j + 1] === '*') {
          depth += 1;
          j += 2;
        } else if (text[j] === '*' && text[j + 1] === '/') {
          depth -= 1;
          j += 2;
        } else if (text[j] === '\n') {
          g.lines.push({ line, body: rustBodyOf(text.slice(segFrom, j)) });
          line += 1;
          segFrom = j + 1;
          j += 1;
        } else j += 1;
      }
      g.lines.push({ line, body: rustBodyOf(text.slice(segFrom, j)) });
      i = j;
      continue;
    }
    code[line] = true;
    seenCode = true;
    if (c === '"') {
      i = quotedUntil(i + 1, '"', true);
      continue;
    }
    if (c === "'") {
      if (next === '\\') {
        i = quotedUntil(i + 3, "'", false);
        continue;
      }
      const cp = text.codePointAt(i + 1);
      const width = cp !== undefined && cp > 0xffff ? 2 : 1;
      i += text[i + 1 + width] === "'" && next !== '\n' ? 2 + width : 1;
      continue;
    }
    if (isIdentChar(c)) {
      let j = i;
      while (isIdentChar(text[j])) j += 1;
      const word = text.slice(i, j);
      const raw = /^[bc]?r$/.test(word) ? /^(#*)"/.exec(text.slice(j, j + 260)) : null;
      i = raw ? quotedUntil(j + raw[0].length, `"${raw[1]}`, false) : j;
      continue;
    }
    i += 1;
  }
  return { code, directive, groups };
}

const sqlBodyOf = (segment) =>
  segment
    .replace(/^\s*(?:--|\/\*+)?/, '')
    .replace(/\*+\/\s*$/, '')
    .replace(/^\s*\*+(?!\/)/, '')
    .trim();

function scanSql(text) {
  const lines = text.split('\n');
  const code = new Array(lines.length).fill(false);
  const directive = new Array(lines.length).fill(false);
  const groups = [];
  const n = text.length;
  let i = 0;
  let line = 0;
  let seenCode = false;

  const startGroup = (kind) => {
    const g = { kind, lines: [], sawCodeBefore: seenCode };
    groups.push(g);
    return g;
  };
  const quotedUntil = (from, close, escapes) => {
    let j = from;
    while (j < n) {
      if (escapes && text[j] === '\\') {
        if (text[j + 1] === '\n') {
          line += 1;
          code[line] = true;
        }
        j += 2;
        continue;
      }
      if (text[j] === close) return j + 1;
      if (text[j] === '\n') {
        line += 1;
        code[line] = true;
      }
      j += 1;
    }
    return n;
  };

  while (i < n) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '\n') {
      line += 1;
      i += 1;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      i += 1;
      continue;
    }
    if (c === '-' && next === '-') {
      const e = text.indexOf('\n', i);
      const end = e === -1 ? n : e;
      const last = groups[groups.length - 1];
      const joins =
        last?.kind === 'line' &&
        last.lines.at(-1)?.line === line - 1 &&
        !code[line] &&
        !code[line - 1];
      const g = joins ? last : startGroup('line');
      g.lines.push({ line, body: sqlBodyOf(text.slice(i, end)) });
      i = end;
      continue;
    }
    if (c === '/' && next === '*') {
      const g = startGroup('block');
      let depth = 1;
      let j = i + 2;
      let segFrom = i;
      while (j < n && depth > 0) {
        if (text[j] === '/' && text[j + 1] === '*') {
          depth += 1;
          j += 2;
        } else if (text[j] === '*' && text[j + 1] === '/') {
          depth -= 1;
          j += 2;
        } else if (text[j] === '\n') {
          g.lines.push({ line, body: sqlBodyOf(text.slice(segFrom, j)) });
          line += 1;
          segFrom = j + 1;
          j += 1;
        } else j += 1;
      }
      g.lines.push({ line, body: sqlBodyOf(text.slice(segFrom, j)) });
      i = j;
      continue;
    }
    code[line] = true;
    seenCode = true;
    if (c === "'") {
      const escapes = (text[i - 1] === 'E' || text[i - 1] === 'e') && !isIdentChar(text[i - 2]);
      i = quotedUntil(i + 1, "'", escapes);
      continue;
    }
    if (c === '"') {
      i = quotedUntil(i + 1, '"', false);
      continue;
    }
    i += 1;
  }
  return { code, directive, groups };
}

function scanCss(text) {
  const lines = text.split('\n');
  const code = new Array(lines.length).fill(false);
  const directive = new Array(lines.length).fill(false);
  const groups = [];
  const n = text.length;
  let i = 0;
  let line = 0;
  let seenCode = false;

  while (i < n) {
    const c = text[i];
    if (c === '\n') {
      line += 1;
      i += 1;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      i += 1;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const g = { kind: 'block', lines: [], sawCodeBefore: seenCode };
      groups.push(g);
      const close = text.indexOf('*/', i + 2);
      const end = close === -1 ? n : close + 2;
      let segFrom = i;
      for (let j = i; j < end; j += 1)
        if (text[j] === '\n') {
          g.lines.push({ line, body: bodyOf(text.slice(segFrom, j)) });
          line += 1;
          segFrom = j + 1;
        }
      g.lines.push({ line, body: bodyOf(text.slice(segFrom, end)) });
      i = end;
      continue;
    }
    code[line] = true;
    seenCode = true;
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      i = j + 1;
      continue;
    }
    if (/^url\(\s*[^\s"')]/i.test(text.slice(i, i + 64)) && !isIdentChar(text[i - 1])) {
      const close = text.indexOf(')', i);
      i = close === -1 ? n : close + 1;
      continue;
    }
    i += 1;
  }
  return { code, directive, groups };
}

const shellBodyOf = (segment) => segment.replace(/^\s*#+/, '').trim();

function scanShell(text) {
  const lines = text.split('\n');
  const code = new Array(lines.length).fill(false);
  const directive = new Array(lines.length).fill(false);
  const groups = [];
  const n = text.length;
  const heredocs = [];
  let i = 0;
  let line = 0;
  let seenCode = false;

  if (text.startsWith('#!')) {
    directive[0] = true;
    i = text.indexOf('\n') === -1 ? n : text.indexOf('\n');
  }

  const newline = (markCode) => {
    line += 1;
    if (markCode) code[line] = true;
  };
  const readHeredocBodies = () => {
    while (heredocs.length > 0) {
      const { delim, tabs } = heredocs.shift();
      while (i < n) {
        const e = text.indexOf('\n', i);
        const end = e === -1 ? n : e;
        const raw = text.slice(i, end);
        const atEnd = (tabs ? raw.replace(/^\t+/, '') : raw) === delim;
        if (raw.trim() !== '') code[line] = true;
        i = end === n ? n : end + 1;
        if (end < n) line += 1;
        if (atEnd) break;
      }
    }
  };
  const quoted = (from, close, escapes) => {
    let j = from;
    while (j < n && text[j] !== close) {
      if (escapes && text[j] === '\\') j += 1;
      if (text[j] === '\n') newline(true);
      j += 1;
    }
    return j + 1;
  };
  const braced = (from) => {
    let j = from;
    let depth = 1;
    while (j < n) {
      const d = text[j];
      if (d === '\\') j += 1;
      else if (d === '\n') newline(true);
      else if (d === "'" || d === '"') {
        j = d === "'" ? quoted(j + 1, "'", false) : doubleQuoted(j + 1);
        continue;
      } else if (d === '{') depth += 1;
      else if (d === '}' && --depth === 0) return j + 1;
      j += 1;
    }
    return n;
  };
  const arithmetic = (from) => {
    let j = from;
    let depth = 2;
    while (j < n && depth > 0) {
      if (text[j] === '(') depth += 1;
      else if (text[j] === ')') depth -= 1;
      else if (text[j] === '\n') newline(true);
      j += 1;
    }
    return j;
  };
  function doubleQuoted(from) {
    let j = from;
    while (j < n && text[j] !== '"') {
      const d = text[j];
      if (d === '\\') {
        if (text[j + 1] === '\n') newline(true);
        j += 2;
      } else if (d === '$' && text[j + 1] === '(') {
        j = text[j + 2] === '(' ? arithmetic(j + 3) : scanCode(j + 2, ')');
      } else if (d === '$' && text[j + 1] === '{') j = braced(j + 2);
      else if (d === '`') j = scanCode(j + 1, '`');
      else {
        if (d === '\n') newline(true);
        j += 1;
      }
    }
    return j + 1;
  }

  // closer: null at the top, ')' inside $( ), '`' inside backticks; returns the index after it.
  function scanCode(from, closer) {
    let j = from;
    let wordStart = true;
    let parens = 0;
    while (j < n) {
      const c = text[j];
      if (c === '\n') {
        newline(false);
        j += 1;
        if (heredocs.length > 0) {
          i = j;
          readHeredocBodies();
          j = i;
        }
        wordStart = true;
        continue;
      }
      if (c === ' ' || c === '\t' || c === '\r') {
        wordStart = true;
        j += 1;
        continue;
      }
      if (c === '#' && wordStart) {
        const e = text.indexOf('\n', j);
        const end = e === -1 ? n : e;
        const last = groups[groups.length - 1];
        const joins =
          last?.kind === 'line' &&
          last.lines.at(-1)?.line === line - 1 &&
          !code[line] &&
          !code[line - 1];
        const g = joins ? last : { kind: 'line', lines: [], sawCodeBefore: seenCode };
        if (!joins) groups.push(g);
        g.lines.push({ line, body: shellBodyOf(text.slice(j, end)) });
        j = end;
        continue;
      }
      code[line] = true;
      seenCode = true;
      if (closer === '`' && c === '`') return j + 1;
      if (closer === ')' && c === ')' && parens === 0) return j + 1;
      wordStart = ';&|()<>'.includes(c);
      if (c === '(') parens += 1;
      else if (c === ')') parens -= 1;
      if (c === '\\') {
        if (text[j + 1] === '\n') newline(true);
        j += 2;
      } else if (c === "'") j = quoted(j + 1, "'", false);
      else if (c === '$' && text[j + 1] === "'") j = quoted(j + 2, "'", true);
      else if (c === '"') j = doubleQuoted(j + 1);
      else if (c === '`') j = scanCode(j + 1, '`');
      else if (c === '$' && text[j + 1] === '(')
        j = text[j + 2] === '(' ? arithmetic(j + 3) : scanCode(j + 2, ')');
      else if (c === '$' && text[j + 1] === '{') j = braced(j + 2);
      else if (text.startsWith('<<<', j)) j += 3;
      else if (c === '<' && text[j + 1] === '<') {
        const m = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([A-Za-z0-9_]+))/.exec(
          text.slice(j, j + 200),
        );
        if (m) {
          heredocs.push({ delim: m[2] ?? m[3] ?? m[4], tabs: m[1] === '-' });
          j += m[0].length;
        } else j += 2;
      } else j += 1;
      if (!';&|()<>'.includes(c)) wordStart = false;
    }
    return n;
  }

  scanCode(i, null);
  return { code, directive, groups };
}

function kindsOf(text, { code, directive, groups }) {
  const lines = text.split('\n');
  const prose = new Array(lines.length).fill(false);
  for (const g of groups) {
    const licence = !g.sawCodeBefore && LICENCE.test(g.lines.map((l) => l.body).join(' '));
    const body = g.lines.filter((l) => l.body !== '');
    const allDirective = body.length > 0 && body.every((l) => DIRECTIVE.test(l.body));
    for (const l of g.lines) {
      const isDirective = licence || (l.body !== '' && DIRECTIVE.test(l.body)) || allDirective;
      if (isDirective) directive[l.line] = true;
      else prose[l.line] = true;
    }
  }

  const kinds = lines.map((raw, k) => {
    if (raw.trim() === '') return 'blank';
    if (prose[k]) return 'comment';
    if (directive[k] && !code[k]) return 'directive';
    return code[k] || directive[k] ? 'code' : 'comment';
  });
  kinds.carriesComment = lines.map((_, k) => prose[k] || directive[k]);
  return kinds;
}

export function measureComments(text, lang = 'js') {
  let total = 0;
  let comment = 0;
  let directive = 0;
  for (const kind of classifyLines(text, lang)) {
    if (kind === 'blank') continue;
    total += 1;
    if (kind === 'comment') comment += 1;
    else if (kind === 'directive') directive += 1;
  }
  return { total, comment, directive };
}

export function withoutProseComments(text) {
  const kinds = classifyLines(text);
  const lines = text.split('\n');
  return lines
    .map((raw, k) => (kinds[k] === 'comment' && /^\s*(?:\/\/|\/\*|\*)/.test(raw) ? '' : raw))
    .join('\n');
}

export const allowedComments = (total, percent) => Math.floor((total * percent) / 100);

export function judgeBudget({ files, baseline, percent, minLines }) {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const over = [];
  const grew = [];
  const stale = [];
  let onBaseline = 0;
  for (const f of files) {
    if (f.total < minLines) continue;
    const allowed = allowedComments(f.total, percent);
    if (f.comment <= allowed) continue;
    const frozen = baseline[f.path];
    if (frozen === undefined) over.push({ ...f, allowed });
    else if (f.comment > frozen) grew.push({ ...f, allowed, frozen });
    else onBaseline += 1;
  }
  for (const [path, frozen] of Object.entries(baseline)) {
    const f = byPath.get(path);
    if (!f)
      stale.push({
        path,
        frozen,
        why: 'no such file is measured (deleted, renamed, generated or not a code file)',
      });
    else if (f.total < minLines)
      stale.push({ path, frozen, why: `it is ${f.total} lines, under the ${minLines}-line floor` });
    else if (f.comment <= allowedComments(f.total, percent))
      stale.push({
        path,
        frozen,
        why: `it carries ${f.comment} comment line(s) of ${f.total}, within ${percent}%`,
      });
  }
  return { over, grew, stale, onBaseline };
}
