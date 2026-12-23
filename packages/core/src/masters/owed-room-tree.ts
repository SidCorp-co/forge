import type { PushedRoomContext } from './ports.js';

type Tree = NonNullable<PushedRoomContext['tree']>;
type Point = Tree['messages'][number]['path'][number];

const point = (p: Point): string =>
  `[${p.kind}, ${p.state}, point ${p.node}] ${p.statement}${p.fields ? ` ${JSON.stringify(p.fields)}` : ''}`;

const listed = (rows: readonly string[]): string => (rows.length ? rows.join(' | ') : 'none');

export function treeLines(tree: Tree): string[] {
  const placed = tree.messages.map((m) =>
    [
      `message ${m.message} is on: ${m.path.map(point).join(' > ')}`,
      ...(m.details.length ? [`its details: ${listed(m.details.map(point))}`] : []),
      `next step: ${m.nextStep}`,
    ].join('\n'),
  );
  const asks = tree.openAsks.map(
    (a) =>
      `${a.person} on "${a.subject}": ${a.asked} (${a.sent ? 'asked' : 'reserved'} ${a.since}, ask ${a.ask})`,
  );
  const decisions = tree.decisions.map(
    (d) => `${d.by} on "${d.subject}": ${d.decided} (${d.at}, decision ${d.decision})`,
  );
  const more = tree.leftOut
    ? ` (${tree.leftOut.openAsks} more asks and ${tree.leftOut.decisions} more decisions: GET /api/conversations/${tree.conversation}/tree/asks and …/tree/decisions)`
    : '';
  return [
    `what the thread's receiver read for you, to compose your answer from (tree of conversation ${tree.conversation}):`,
    ...placed,
    ...(tree.unplaced.length
      ? [
          `the receiver could not place ${tree.unplaced.join(', ')}: place it yourself before you answer`,
        ]
      : []),
    `asked and not answered, never to ask again: ${listed(asks)}`,
    `decisions that stand: ${listed(decisions)}${more}`,
  ];
}
