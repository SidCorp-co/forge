// A refusal names a key only when the key is a name. A module that knows which keys are secrets
// (servers, BC-8) registers its screen here; the request validator asks it before a refusal
// prints a key, so a credential typed as a key is never echoed back.

/** Longer than any name a schema takes: a long key is text, not a name. */
export const KEY_NAME_MAX = 64;

let screen: ((key: string) => boolean) | null = null;

/** The screen that says a key is a credential; the last one registered answers. */
export function registerKeyScreen(fn: (key: string) => boolean): void {
  screen = fn;
}

/** Whether a refusal must not print `key`. */
export function keyIsHidden(key: string): boolean {
  return key.length > KEY_NAME_MAX || (screen?.(key) ?? false);
}
