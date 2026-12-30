// What each steward act is told (REQ-48 BC-2..BC-7, BC-10): its method, the doors it acts through,
// and when it asks instead of acting. A gateway act reads it as its system prompt; a runner act's
// brief carries it whole, so the runner never branches on the job type.

import { PLAIN_DECISION_RULE } from '@forge/contracts/plain-decision';
import { type ItemStanding, STEWARD_ACT_RUNTIME, type StewardAct } from '@forge/contracts/steward';
import { taughtBody } from '../knowledge/index.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import type { StewardProduction } from './ports.js';
import type { RunRow } from './runs-store.js';

const ACT_SLUG: Record<StewardAct, string> = {
  note: 'steward-act-note',
  intake_check: 'steward-act-intake-check',
  breakdown_check: 'steward-act-breakdown-check',
  stuck_diagnosis: 'steward-act-stuck-diagnosis',
  output_check: 'steward-act-output-check',
  triage_draft: 'steward-act-triage-draft',
  release_followthrough: 'steward-act-release-followthrough',
};

const DELIVERY_CHECKED: ReadonlySet<StewardAct> = new Set(['intake_check', 'breakdown_check']);

/**
 * How the follow-through records a verdict, by whether the project names the environment its
 * releases are judged on (`delivery.judgedOn`, REQ-36 BC-18): a commit identity alone where it names
 * none (`release-page.ts:judgedOnReleaseBuild`, ISS-1507), a runtime one at the build it serves where it does.
 */
const verdictIdentity = (judgedOn: string | null) =>
  judgedOn === null
    ? taughtBody('steward-verdict-identity-commit')
    : taughtBody('steward-verdict-identity-runtime', { judgedOn });

/** The follow-through's head: a target not properly declared is said, never read as no production. */
async function followthroughHead(production: StewardProduction): Promise<string> {
  const head = await taughtBody('steward-followthrough-head');
  if (production.kind !== 'undeclared') return head;
  return taughtBody('steward-followthrough-undeclared', { head, reason: production.reason });
}

/** The act's method with what it fills: the delivery check, the plain-decision rule, the verdict identity. */
async function methodOf(
  act: StewardAct,
  production: StewardProduction,
  judgedOn: string | null,
): Promise<string> {
  // a project declaring no production environment is told to judge nothing (ISS-2283 c115)
  if (act === 'release_followthrough' && production.kind === 'none') {
    return taughtBody('steward-followthrough-unobserved');
  }
  const values: Record<string, string> = { plainDecisionRule: PLAIN_DECISION_RULE };
  if (DELIVERY_CHECKED.has(act))
    values.deliveryCheck = await taughtBody('steward-delivery-check', values);
  if (act === 'release_followthrough') {
    values.head = await followthroughHead(production);
    values.verdictIdentity = await verdictIdentity(judgedOn);
  }
  return taughtBody(ACT_SLUG[act], values);
}

/**
 * What the act is told (REQ-48 BC-2..BC-7, BC-10), read from the taught texts (REQ-140 BC-1): its role,
 * how its runtime calls its doors, and its method. `judgedOn` is `delivery.judgedOn`.
 */
export async function actPrompt(
  act: StewardAct,
  production: StewardProduction = { kind: 'running' },
  judgedOn: string | null = null,
): Promise<string> {
  const [common, how, method] = await Promise.all([
    taughtBody('steward-common'),
    taughtBody(STEWARD_ACT_RUNTIME[act] === 'gateway_turn' ? 'steward-gateway' : 'steward-runner'),
    methodOf(act, production, judgedOn),
  ]);
  return `${common}\n${how}\n\n${method}`;
}

/**
 * What the act is about, as the turn reads it: the item, what started the run, and its standing. A
 * stale note's words never reach the turn (ISS-1044): ISS-192's run asked the master to settle
 * ISS-191's test step, its note's premise, while ISS-191 had landed and the master owed a run.
 */
export async function actContext(
  run: RunRow,
  standing: ItemStanding | null | 'read by the run',
  releaseFacts: string | null = null,
): Promise<string> {
  const events = run.events.map((e) => `${e.trigger} at ${e.at}`).join('; ');
  if (standing === 'read by the run') {
    const read = await taughtBody('steward-standing-read-by-run', {
      subjectKey: run.subjectKey,
      projectId: run.projectId,
    });
    return contextLines(run, events, [read], releaseFacts);
  }
  const stale = standing?.note?.stale === true;
  const shown = standing && stale ? { ...standing, note: null } : standing;
  const read = shown
    ? markUntrusted(JSON.stringify(shown), { source: 'the item standing' })
    : 'The standing read holds no open row for this item: it is not open, or the read does not cover it.';
  return contextLines(
    run,
    events,
    [`Its standing now:\n${read}`, ...(stale ? [await taughtBody('steward-stale-note')] : [])],
    releaseFacts,
  );
}

function contextLines(
  run: RunRow,
  events: string,
  standingLines: readonly string[],
  releaseFacts: string | null,
): string {
  return [
    `Item: ${run.subjectKey} (${run.subjectKind} ${run.subjectId}).`,
    `Started by: ${events}.`,
    ...standingLines,
    ...(releaseFacts
      ? [`The project's release, as Forge reads it (state it no other way):\n${releaseFacts}`]
      : []),
  ].join('\n');
}
