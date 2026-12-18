// The one normalisation every screen reads text through (BC-8).

/**
 * The text as a screen reads it: format characters and every Default_Ignorable_Code_Point (zero-width, soft hyphen, bidi marks, variation selectors, Hangul fillers) removed,
 * every Unicode space a plain space, full-width and compatibility forms folded (NFKC). The ONE
 * normalisation: `DB_PASS<ZWSP>WORD` and `postgres:<ZWSP>//` read as what they spell.
 */
export function screenText(text: string): string {
  return text
    .replace(/\p{Cf}|\p{Default_Ignorable_Code_Point}/gu, '')
    .normalize('NFKC')
    .replace(/\p{Zs}/gu, ' ');
}

/** `value` with every string and every object key passed through `screenText`. */
export function screened<T>(value: T): T {
  if (typeof value === 'string') return screenText(value) as T;
  if (Array.isArray(value)) return value.map(screened) as T;
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [screenText(k), screened(v)]),
    ) as T;
  return value;
}
