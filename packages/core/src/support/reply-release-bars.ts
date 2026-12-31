// The reply rules a release's replay counts (ISS-1534, ISS-1596): over the replies made on the build the
// release names, from its deploy (the run's ship stamp, `pipeline_runs.release_released_at`) until now,
// never a trailing week that holds the build before. A breach in that window belongs to the issue that
// owns its rule and reopens only that issue, with the breach as the reason; it is never charged to an
// issue the release merely carries. The window and the build are in the words the row keeps.

import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import {
  type BarBreach,
  barBreaches,
  breachLine,
  type RoomReplyMetrics,
  readRoomReplyMetrics,
} from './reply-metrics.js';

/** The `ISS-n` sequence of the issue that owns each reply rule; a rule absent here is named and reopens nothing. */
const BAR_OWNER_SEQ: Partial<Record<BarBreach['rule'], number>> = {
  // ISS-1534: no internal text in a person-facing reply, no burst
  ledger_text: 1534,
  burst: 1534,
  // ISS-1535: one post per matter and per message, an ask's decisions each with a recommendation, an outcome that looked first
  post_per_message: 1535,
  over_budget: 1535,
  correction_post: 1535,
  ask_decisions: 1535,
  ask_recommendation: 1535,
  escalation_post: 1535,
  coordination_post: 1535,
  unreachable_place: 1535,
  no_investigation: 1535,
  internal_progress_post: 1535,
  // ISS-1585: a hand-over's tell is posted and not edited; ISS-1588: no late edit
  tell_unposted: 1585,
  tell_edited: 1585,
  late_edit: 1588,
};

export const barOwnerSeq = (rule: BarBreach['rule']): number | null => BAR_OWNER_SEQ[rule] ?? null;

/** The window and the build a count covered, in the words a release row keeps. */
export const windowWords = (version: string, since: Date, until: Date): string =>
  `replies made on release ${version} from its deploy ${since.toISOString()} until ${until.toISOString()}`;

/** The issue of a project holding `seq`, or null where none does. */
export async function ownerIssueOf(projectId: string, seq: number): Promise<string | null> {
  const [row] = await db
    .select({ id: issues.id })
    .from(issues)
    .where(and(eq(issues.projectId, projectId), eq(issues.issSeq, seq)))
    .limit(1);
  return row?.id ?? null;
}

export interface ReleaseBars {
  /** What the release row says about the count: a breach leads the reason, held or unread follows it. */
  note: { lead?: string; tail?: string };
  breaches: BarBreach[];
  /** The window and build the count covered; null where none was set. */
  window: string | null;
}

/** Counts the replies made from `since` (the build's deploy) until `until`; a failed read is said, never skipped. */
export async function countReleaseBars(input: {
  version: string;
  since: Date | null;
  until: Date;
  rooms?: (since: Date, until: Date) => Promise<RoomReplyMetrics[]>;
}): Promise<ReleaseBars> {
  const { version, since, until } = input;
  if (!since) {
    return {
      breaches: [],
      window: null,
      note: {
        tail: `reply rules not counted: no deploy time is known for release ${version}, so no window of its own replies can be set`,
      },
    };
  }
  const window = windowWords(version, since, until);
  try {
    const rooms = await (input.rooms ?? readRoomReplyMetrics)(since, until);
    const breaches = barBreaches(rooms);
    if (breaches.length > 0) {
      logger.warn(
        { breaches, version },
        'support: a user room breaks a reply rule on the build a release replay counted',
      );
      return {
        breaches,
        window,
        note: { lead: `reply rules breached over ${window}: ${breachLine(breaches)}` },
      };
    }
    return {
      breaches,
      window,
      note: { tail: `reply rules held over ${rooms.length} user room(s), ${window}` },
    };
  } catch (err) {
    logger.error({ err }, 'support: the reply rules could not be counted for a release');
    return {
      breaches: [],
      window,
      note: {
        tail: `reply rules not counted: ${err instanceof Error ? err.message : String(err)}`,
      },
    };
  }
}

/** The breaches grouped by the owner issue of their rule; a breach whose rule has no owner is left out. */
export function breachesByOwner(breaches: readonly BarBreach[]): Map<number, BarBreach[]> {
  const out = new Map<number, BarBreach[]>();
  for (const b of breaches) {
    const seq = barOwnerSeq(b.rule);
    if (seq !== null) out.set(seq, [...(out.get(seq) ?? []), b]);
  }
  return out;
}
