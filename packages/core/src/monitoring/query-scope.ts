// Whether a PromQL text can only read the project's own series (ISS-2239): it is parsed by
// Prometheus's grammar and every vector selector in it must carry the project's `=` matcher. A text
// the grammar cannot read whole is refused, since nothing can be shown of it.

import { MONITORING_PROJECT_LABEL } from '@forge/contracts/monitoring';
import { parser } from '@prometheus-io/lezer-promql';

/** Functions that write a series' labels, or read an info series no selector of the query scopes. */
const REFUSED_FUNCTIONS = ['label_replace', 'label_join', 'info'];

type Node = ReturnType<typeof parser.parse>['topNode'];

function children(node: Node): Node[] {
  const out: Node[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) out.push(c);
  return out;
}

const named = (node: Node, name: string) => children(node).find((c) => c.name === name);

/** The selector has `<label>="<slug>"`, the value written plainly in any of PromQL's three quotes. */
function pinned(selector: Node, promql: string, slug: string): boolean {
  const matchers = named(selector, 'LabelMatchers');
  if (!matchers) return false;
  const text = (n: Node) => promql.slice(n.from, n.to);
  const plain = [`"${slug}"`, `'${slug}'`, `\`${slug}\``];
  return children(matchers).some((m) => {
    if (m.name !== 'UnquotedLabelMatcher') return false;
    const label = named(m, 'LabelName');
    const op = named(m, 'MatchOp');
    const value = named(m, 'StringLiteral');
    if (!label || !op || !value) return false;
    return (
      text(label) === MONITORING_PROJECT_LABEL && text(op) === '=' && plain.includes(text(value))
    );
  });
}

/** Why the query may not be sent, or null where every selector of it is the project's. */
export function scopeFault(promql: string, slug: string): string | null {
  const own = `${MONITORING_PROJECT_LABEL}="${slug}"`;
  const rule = `a query reads this project's series only: put ${own} in every selector, e.g. node_load1{${own}}`;
  let selectors = 0;
  let fault: string | null = null;
  parser.parse(promql).iterate({
    enter(ref) {
      if (fault) return false;
      if (ref.type.isError) {
        fault = `the query is not PromQL this door can read at character ${ref.from + 1}, so nothing shows it is scoped; ${rule}`;
      } else if (ref.name === 'FunctionIdentifier') {
        const fn = promql.slice(ref.from, ref.to);
        if (REFUSED_FUNCTIONS.includes(fn)) {
          fault = `${fn} is not read through this door, which cannot show what labels or series it brings in; drop it: ${rule}`;
        }
      } else if (ref.name === 'VectorSelector') {
        selectors += 1;
        if (!pinned(ref.node, promql, slug)) {
          fault = `the selector \`${promql.slice(ref.from, ref.to)}\` does not keep ${own}; ${rule}`;
        }
      }
      return undefined;
    },
  });
  return fault ?? (selectors === 0 ? rule : null);
}
