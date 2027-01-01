// A message mentioning the master from whom its hold or open room promise waits on is owed, however placed (ISS-2288 c179).
import { holdWaitersOf, personNamedBy, waitersNamedIn } from '../issues/index.js';
import { openPromisesOf } from './master-promise-read.js';

export interface HeardAuthor {
  id: string;
  actorKind: string;
  actorLabel: string | null;
  input: unknown;
}

const mentionsTheBot = (r: HeardAuthor) =>
  r.actorKind === 'member' && (r.input as { addressed?: unknown } | null)?.addressed === 'you';

function namesOf(r: HeardAuthor): string[] {
  const display = (r.input as { displayName?: unknown } | null)?.displayName;
  const full = [r.actorLabel, typeof display === 'string' ? display : null].flatMap((n) =>
    n?.trim() ? [n.trim()] : [],
  );
  return [...new Set([...full, ...full.flatMap((n) => n.split(/[^\p{L}\p{N}]+/u))])];
}

export const waitsOnAuthor = (waiters: readonly { who: string }[], r: HeardAuthor): boolean =>
  mentionsTheBot(r) && waiters.some((w) => personNamedBy(w.who, namesOf(r)) !== null);

export async function waitersOf(
  projectId: string,
  now: Date = new Date(),
): Promise<{ who: string }[]> {
  const [holds, promises] = await Promise.all([
    holdWaitersOf(projectId, now),
    openPromisesOf(projectId).then((open) =>
      waitersNamedIn(
        projectId,
        open.map((p) => {
          const moved = p.moves.at(-1);
          return {
            words: [p.what, p.waitsOn, moved?.reason, moved?.waitsOn].filter(Boolean).join(' '),
          };
        }),
      ),
    ),
  ]);
  return [...holds, ...promises];
}

export async function raisedByWaitOf(
  projectId: string,
  rows: readonly HeardAuthor[],
  now: Date = new Date(),
): Promise<Set<string>> {
  const asking = rows.filter(mentionsTheBot);
  if (asking.length === 0) return new Set();
  const waiters = await waitersOf(projectId, now);
  if (waiters.length === 0) return new Set();
  return new Set(asking.filter((r) => waitsOnAuthor(waiters, r)).map((r) => r.id));
}
