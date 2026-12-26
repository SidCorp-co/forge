import { readFileSync } from 'node:fs';

const { lines } = JSON.parse(
  readFileSync(new URL('../fixtures/retired-room-lines.json', import.meta.url), 'utf8'),
) as { lines: string[] };

/** A line core once posted in a person's thread on its own; no path posts one now (ISS-2111 c16). */
export const isRetiredCoreLine = (text: string): boolean =>
  lines.some((line) => text.startsWith(line));
