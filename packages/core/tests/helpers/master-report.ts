// A master's words in a room are posted only as a named report (ISS-1568): a master answers no one in
// a room, its facts go to the room's agent (master-tells). Tests of the post door's mechanics name
// each post a report of its own, since one report key updates its own earlier post in place.

let n = 0;

/** A report key no earlier post of the run named. */
export const reportKey = (): { report: string } => ({ report: `check ${++n}` });

/** `body` as a report of its own, unless it names one. */
export const reported = (body: unknown): Record<string, unknown> => ({
  ...reportKey(),
  ...(body as Record<string, unknown>),
});
