// A dated hold whose words name no waiter is answered at once (ISS-2283 c135, FB-1824): the stale list
// reads only the newest decision, by `wait-words.ts:holdSaysWhatItWaitsOn`, so the write and the next
// pass read one rule. The decision is kept; the answer only says how it will be read.

import { projectCallNamesOf } from '../call-names.js';
import { DATE_ONLY_WORDS, holdSaysWhatItWaitsOn } from '../wait-words.js';
import { readDecisionUntil } from './decision-until.js';

const HOLDING_STATUSES = new Set([
  'open',
  'reopen',
  'approved',
  'in_progress',
  'needs_info',
  'on_hold',
]);

interface Field {
  readonly key: string;
  readonly value: string;
}

const fieldText = (fields: readonly Field[], key: string): string | null =>
  fields.find((f) => f.key === key && f.value.trim().length > 0)?.value.trim() ?? null;

/** The warning a decision dated to come, on an open or parked issue, earns where it names nothing it waits on. */
export async function holdWaiterWarnings(
  projectId: string,
  kind: string,
  fields: readonly Field[],
  now: Date,
  status: string,
): Promise<string[]> {
  if (kind !== 'decision' || !HOLDING_STATUSES.has(status)) return [];
  const text = fieldText(fields, 'until');
  const until = text ? readDecisionUntil(text) : null;
  if (until?.kind !== 'date' || until.at <= now) return [];
  const d = {
    condition: null,
    decision: fieldText(fields, 'decision'),
    why: fieldText(fields, 'why') ?? '',
    until: until.at,
  };
  const { people, agents } = await projectCallNamesOf(projectId);
  if (holdSaysWhatItWaitsOn(d, people, agents)) return [];
  return [
    `DECISION_HOLD_NAMES_NO_WAITER: this decision is kept, but its words name neither a person nor anything else it waits on, so the next pass lists the issue among holds that do not say whom they wait on, and only the newest decision is read. Say it in the decision or its why: \`waits on <who>\` (a person, the owner, a role), or \`${DATE_ONLY_WORDS}\` where only its date ends it`,
  ];
}
