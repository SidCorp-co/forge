import type { CriteriaRenumberedWarning } from '@forge/contracts/issues';

type Numbered = { readonly id: string; readonly n: number };

export function renumberedOf(
  before: readonly Numbered[],
  after: readonly Numbered[],
): CriteriaRenumberedWarning['renumbered'] {
  const now = new Map(after.map((r) => [r.id, r.n]));
  return before
    .flatMap((r) => {
      const to = now.get(r.id);
      return to !== undefined && to !== r.n ? [{ from: r.n, to }] : [];
    })
    .sort((a, b) => a.from - b.from);
}

export function renumberWarnings(
  before: readonly Numbered[],
  after: readonly Numbered[],
): CriteriaRenumberedWarning[] {
  const renumbered = renumberedOf(before, after);
  if (renumbered.length === 0) return [];
  const moves = renumbered.map((m) => `${m.from} is now ${m.to}`).join(', ');
  return [
    {
      code: 'CRITERIA_RENUMBERED',
      path: '/criteria',
      renumbered,
      detail:
        `This write moved kept criteria to other numbers: ${moves}. Each keeps its row and verdicts, ` +
        'but whatever names a criterion by number elsewhere (a judged-after-release decision, a move or ' +
        'supersede from another issue, a comment) still names the old one. To keep a number, send the ' +
        'criterion with its own `n`; to take one out of scope, place it at the close or supersede it, ' +
        'never renumber the rest.',
    },
  ];
}
