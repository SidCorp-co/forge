import type { SensitiveDataLevel } from '@forge/contracts/data-policy';
import type { FindHit, FindType } from '@forge/contracts/find';
import { EGRESS_WITHHELD_TEXT, type EgressSurface, egressAt } from '../lib/data-egress.js';

// What a find hit is, as the one egress table (`lib/data-egress.ts:EGRESS_SURFACES`) names it. A
// total Record: a find type added without a surface here does not typecheck, and a type that
// reaches the gate with none is refused EGRESS_SURFACE_UNDECLARED, never passed. The REST find, the
// REST open and MCP `forge_find` / `fetch` all decide through this one mapping (ISS-97)
export const FIND_SURFACE = {
  term: 'knowledge',
  rule: 'knowledge',
  capability: 'knowledge',
  reference: 'knowledge',
  knowledge: 'knowledge',
  lesson: 'lessons',
  requirement: 'requirement',
  issue: 'issue',
  feedback: 'feedback',
  memory: 'memory',
  decision: 'memory',
  conversation: 'conversation',
} as const satisfies Record<FindType, EgressSurface>;

/** A decision comment takes the class of what it sits on: on a feedback item it is operational. */
export const FEEDBACK_DECISION_SURFACE = 'feedback.comments' as const satisfies EgressSurface;

/** The surface one hit is read through; `onFeedback` is whether a decision hit sits on a feedback item. */
export function findSurfaceOf(type: FindType, onFeedback: boolean): EgressSurface {
  if (type === 'decision' && onFeedback) return FEEDBACK_DECISION_SURFACE;
  // a type outside the table reaches egressAt as it is, which refuses it by name
  return FIND_SURFACE[type] ?? (type as EgressSurface);
}

/** One hit as a reader at `level` may see it: its text, or only its metadata where the policy withholds it. */
export function findHitAt<H extends Pick<FindHit, 'type' | 'title' | 'excerpt'>>(
  level: SensitiveDataLevel,
  hit: H,
  onFeedback: boolean,
): H {
  const out = egressAt(
    level,
    findSurfaceOf(hit.type, onFeedback),
    { title: hit.title, excerpt: hit.excerpt },
    hit.type,
  );
  // the key, type, status and path stay: the reader learns that a record exists, never what it says
  return out.ok ? { ...hit, ...out.value } : { ...hit, title: EGRESS_WITHHELD_TEXT, excerpt: '' };
}
