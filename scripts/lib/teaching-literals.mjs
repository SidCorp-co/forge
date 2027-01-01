// What teaches an agent lives outside core's source (REQ-140 BC-1, BC-2). This is the rule
// `check-teaching-literals.mjs` reads the tree with: which string literals of core are teaching, and

import ts from 'typescript';

export const RULE_NEW = 'TEACHING_LITERAL_IN_CORE';
export const RULE_GREW = 'TEACHING_LITERAL_GREW';
export const RULE_STALE = 'TEACHING_BASELINE_STALE';

/** The rule `checkers["teaching-literals"]` declares: where teaching lives, and what it is named. */
export function ruleOf(cfg) {
  return {
    minChars: cfg.minChars,
    teachingPaths: new RegExp(cfg.teachingPaths),
    teachingNames: new RegExp(cfg.teachingNames, 'i'),
  };
}

function declaredName(node) {
  for (let up = node.parent; up; up = up.parent) {
    if (
      (ts.isVariableDeclaration(up) ||
        ts.isPropertyAssignment(up) ||
        ts.isPropertyDeclaration(up) ||
        ts.isPropertySignature(up)) &&
      up.name
    ) {
      return ts.isIdentifier(up.name) || ts.isStringLiteral(up.name) ? up.name.text : null;
    }
    if (ts.isSourceFile(up) || ts.isFunctionLike(up)) return null;
  }
  return null;
}

function literalLength(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text.length;
  if (ts.isTemplateExpression(node)) {
    return (
      node.head.text.length + node.templateSpans.reduce((sum, s) => sum + s.literal.text.length, 0)
    );
  }
  return -1;
}

export function teachingLiteralsOf(path, source, rule) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const homed = rule.teachingPaths.test(path);
  let literals = 0;
  let bytes = 0;
  const walk = (node) => {
    const length = literalLength(node);
    if (length >= rule.minChars) {
      const name = declaredName(node);
      if (homed || (name !== null && rule.teachingNames.test(name))) {
        literals += 1;
        bytes += Buffer.byteLength(
          ts.isTemplateExpression(node)
            ? node.head.text + node.templateSpans.map((s) => s.literal.text).join('')
            : node.text,
        );
      }
      if (ts.isTemplateExpression(node)) return;
    }
    ts.forEachChild(node, walk);
  };
  walk(file);
  return literals === 0 ? null : { literals, bytes };
}

export function judge(held, baseline) {
  const faults = [];
  for (const [path, now] of Object.entries(held)) {
    const was = baseline[path];
    if (!was) {
      faults.push({
        rule: RULE_NEW,
        path,
        say: `${path} holds ${now.literals} teaching literal(s), ${now.bytes} bytes, and the baseline names none: what teaches an agent is knowledge or config a conversation can change with no core release, so write it there and read it here`,
      });
    } else if (now.bytes > was.bytes || now.literals > was.literals) {
      faults.push({
        rule: RULE_GREW,
        path,
        say: `${path} now holds ${now.literals} teaching literal(s), ${now.bytes} bytes, past its baseline of ${was.literals}, ${was.bytes}: move the new teaching out of core instead of adding to it`,
      });
    }
  }
  for (const [path, was] of Object.entries(baseline)) {
    const now = held[path];
    if (!now || now.bytes < was.bytes || now.literals < was.literals) {
      faults.push({
        rule: RULE_STALE,
        path,
        say: now
          ? `${path} holds ${now.literals} literal(s), ${now.bytes} bytes, under its baseline of ${was.literals}, ${was.bytes}: lower the baseline with --lower so what left core stays out`
          : `${path} holds no teaching literal any more but the baseline still names it: lower the baseline with --lower`,
      });
    }
  }
  return faults;
}

export function lowered(held, baseline) {
  const next = {};
  for (const [path, was] of Object.entries(baseline)) {
    const now = held[path];
    if (now) {
      next[path] = {
        literals: Math.min(was.literals, now.literals),
        bytes: Math.min(was.bytes, now.bytes),
      };
    }
  }
  return next;
}

export function seeded(held) {
  return Object.fromEntries(Object.entries(held).map(([path, v]) => [path, { ...v }]));
}
