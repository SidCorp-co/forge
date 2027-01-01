// ISS-2418 c4: a person's word approves only the act it names, read from the message's own words.

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether `text` names `term` as a word of its own, letters and digits around it not counting. */
export function namesTerm(text: string | null, term: string): boolean {
  if (!text || term.trim() === '') return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}_])${escaped(term.trim())}($|[^\\p{L}\\p{N}_])`, 'iu').test(
    text,
  );
}

/** Whether `text` names the environment a ruling is for, or a word of five letters or more of its act. */
export function namesRuling(
  text: string | null,
  ruling: { act: string; environment: string },
): boolean {
  const words = ruling.act.split(/[^\p{L}\p{N}_]+/u).filter((w) => [...w].length >= 5);
  return [ruling.environment, ...words].some((term) => namesTerm(text, term));
}
