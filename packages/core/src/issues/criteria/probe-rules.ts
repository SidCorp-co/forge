/**
 * The kept-probe rules (REQ-36 BC-6, BC-13; ISS-469), pure: what a verdict's probe is refused for,
 * and which probe a verdict rests on. A probe is evidence, so it is kernel input: a credential in
 * it is refused at its path through the one secret detector (`@forge/observability:containsSecret`),
 * and the value is never echoed back. Storing a probe never runs it. `probes.ts` reads and writes
 * around these.
 *
 *   rule                                                          code
 *   a probe carries no credential, and no header that holds one   VERDICT_PROBE_SECRET
 *   a code property keeps no probe of the running build           VERDICT_PROBE_CODE_PROPERTY
 *   a server-side check keeps no probe: no replay reaches inside   VERDICT_PROBE_SERVER_SIDE
 *   a pass or short on an observable criterion rests on a probe   VERDICT_PROBE_REQUIRED
 *   a request names the origin that answers its path               VERDICT_PROBE_ROUTE
 *   an ops reading observed the build the verdict names, already   VERDICT_PROBE_OPS_BUILD
 *
 * A criterion no design classes owes no probe, nor does a server-side one, which is judged from the
 * capture its verdict cites (REQ-36 BC-21, `clip-citation.ts`): the verdict's record says so
 * (`probeNote`), so the exemption is read on every verdict it covers rather than assumed.
 *
 * An ops reading (`kind: "ops"`, ISS-2093 c12) is the other evidence a pass or short on an observable
 * criterion may rest on: a forge-ops read of pod state or a log line, recorded on the verdict's own
 * record (who, when, what, the answer, the build it observed) and never kept or replayed.
 */

import {
  OPS_READING_SHAPE,
  type OpsReading,
  type ProbeRefusalCode,
  type ProbeRouting,
  probeRouteFault,
  type VerdictProbe,
} from '@forge/contracts/criterion-probes';
import type { CriterionClass } from '@forge/contracts/issue-design';
import { verdictEarns, verdictExercised } from '@forge/contracts/verdict-identity';
import { containsSecret, isCredentialHeader } from '@forge/observability';
import { jsonPointer } from '../../lib/refusal.js';

export interface ProbeRefusal {
  readonly code: ProbeRefusalCode;
  readonly path: string;
  readonly detail: string;
}

const SECRET_VALUE =
  'this is shaped like a credential (a token, key, password or signed URL), and a probe stores none. The value is not echoed back';

const secretHeader = (name: string) =>
  `header \`${name}\` carries a credential, and a probe stores none. Leave it out and send \`as: "replayer"\`: whoever replays the probe attaches its own`;

function stringsIn(value: unknown, at: readonly (string | number)[]): [string, string][] {
  if (typeof value === 'string') return [[jsonPointer(at), value]];
  if (Array.isArray(value)) return value.flatMap((v, i) => stringsIn(v, [...at, i]));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => stringsIn(v, [...at, k]));
  }
  return [];
}

/** Each place `probe` holds a credential, at its JSON pointer under `/probe`. */
export function probeSecretRefusals(probe: VerdictProbe): ProbeRefusal[] {
  const out: ProbeRefusal[] = [];
  const headers = probe.kind === 'request' ? (probe.request.headers ?? {}) : {};
  for (const [name, value] of Object.entries(headers)) {
    if (!isCredentialHeader(name) && !containsSecret(`${name}: ${value}`)) continue;
    out.push({
      code: 'VERDICT_PROBE_SECRET',
      path: jsonPointer(['probe', 'request', 'headers', name]),
      detail: secretHeader(name),
    });
  }
  // a header is read by its name above, so `Authorization` is refused whatever it holds
  const headersAt = `${jsonPointer(['probe', 'request', 'headers'])}/`;
  for (const [path, value] of stringsIn(probe, ['probe'])) {
    if (path.startsWith(headersAt) || !containsSecret(value)) continue;
    out.push({ code: 'VERDICT_PROBE_SECRET', path, detail: SECRET_VALUE });
  }
  return out;
}

/**
 * The refusal for a request the production origin it resolves to would not answer, or null: a
 * deploy's replay sends it to the environment's `url`, or to the service it names (ISS-470), so a
 * path another origin answers would fail there and reopen an issue that holds.
 */
export function probeRouteRefusal(
  probe: VerdictProbe,
  routing: ProbeRouting,
): ProbeRefusal | null {
  if (probe.kind !== 'request') return null;
  const fault = probeRouteFault(probe.request, routing);
  if (fault === null) return null;
  const at =
    probe.request.service === undefined
      ? ['probe', 'request', 'path']
      : ['probe', 'request', 'service'];
  return { code: 'VERDICT_PROBE_ROUTE', path: jsonPointer(at), detail: fault };
}

export interface ProbeFacts {
  readonly criterion: number;
  /** The class the issue's design gives the criterion, or null where no design classes it. */
  readonly criterionClass: CriterionClass | null;
  readonly verdict: string;
  /** Whether this verdict sends a probe or an ops reading. */
  readonly sent: boolean;
  /** Whether what it sends is an ops reading, which is never replayed. */
  readonly ops?: boolean;
  /** Whether the criterion already keeps one. */
  readonly kept: boolean;
}

/** Why this verdict's probe, or its lack of one, is refused; null where it may be written. */
export function probeRuleFault(facts: ProbeFacts): ProbeRefusal | null {
  const { criterion, criterionClass, verdict, sent, kept, ops = false } = facts;
  if (sent && criterionClass === 'code_property') {
    return {
      code: 'VERDICT_PROBE_CODE_PROPERTY',
      path: '/probe',
      detail: `criterion ${criterion} is a code property in the issue's design: the review judges it against the diff, so it keeps no probe of the running build. Leave \`probe\` out, or reclass it (PUT /api/issues/:id/design)`,
    };
  }
  // an ops reading is a capture of what ran inside the server, never a replay, so it is taken there
  if (sent && !ops && criterionClass === 'server_side') {
    return {
      code: 'VERDICT_PROBE_SERVER_SIDE',
      path: '/probe',
      detail: `criterion ${criterion} is a server-side check in the issue's design: QA judges it from the capture the verdict cites, and no deploy's replay reaches inside the running server, so it keeps no probe. Leave \`probe\` out and cite the capture in \`evidence\`, or reclass it observable where an outside request shows it (PUT /api/issues/:id/design)`,
    };
  }
  if (criterionClass === 'observable' && verdictEarns(verdict) && !sent && !kept) {
    return {
      code: 'VERDICT_PROBE_REQUIRED',
      path: '/probe',
      detail: `criterion ${criterion} is observable on the running build, and a \`${verdict}\` on it rests on a kept probe or a recorded ops reading; neither was sent and no probe is kept on it. Send \`probe\` with the verdict (POST /api/issues/:id/verdicts): a request or command a later judge can replay, or, where only an operator's read shows it (a pod's state, a log line), the forge-ops reading you made, recorded as ${OPS_READING_SHAPE}. A reading told in \`reason\` or \`evidence\` is prose, and no record`,
    };
  }
  return null;
}

/** How a verdict's record names the ops reading it rests on. */
export const opsReadingNote = (reading: OpsReading): string =>
  `ops reading of ${reading.ops.read} by ${reading.ops.reader} at ${reading.ops.readAt}`;

/**
 * The build a verdict names, as an ops reading must name it: its commit, runtime ref or release
 * version; null where it names none of those.
 */
export interface NamedBuild {
  readonly kind: 'commit' | 'runtime' | 'release';
  readonly value: string;
}

const READ_AHEAD_MS = 5 * 60 * 1000;

/**
 * Why an ops reading cannot rest the verdict, or null: the reading must have observed the very build
 * the verdict names (a reading of another build proves nothing about this one), and it must have been
 * made already (a few minutes of clock skew allowed).
 */
export function opsReadingFault(
  criterion: number,
  reading: OpsReading,
  build: NamedBuild | null,
  now: Date,
): ProbeRefusal | null {
  const { readAt, build: observed } = reading.ops;
  if (Date.parse(readAt) > now.getTime() + READ_AHEAD_MS) {
    return {
      code: 'VERDICT_PROBE_OPS_BUILD',
      path: '/probe/ops/readAt',
      detail: `criterion ${criterion}'s ops reading says it was read at ${readAt}, which is later than now (${now.toISOString()}); send the time the reading was made`,
    };
  }
  if (build === null) {
    return {
      code: 'VERDICT_PROBE_OPS_BUILD',
      path: '/identity',
      detail: `criterion ${criterion}'s ops reading observed build \`${observed}\`, and the verdict names no build it was judged on: send \`identity\` as the build the reading observed, \`{ kind: "commit", sha }\`, \`{ kind: "runtime", ref }\` or \`{ kind: "release", version }\``,
    };
  }
  const same =
    build.kind === 'release' ? observed === build.value : observed.toLowerCase() === build.value;
  if (same) return null;
  return {
    code: 'VERDICT_PROBE_OPS_BUILD',
    path: '/probe/ops/build',
    detail: `criterion ${criterion}'s ops reading observed build \`${observed}\`, and the verdict is judged on ${build.kind} \`${build.value}\`: a reading proves only the build it observed. Read the build the verdict names, or name the build the reading observed in \`identity\``,
  };
}

/** Whether a verdict that sends no probe rests on the criterion's kept one. */
export function restsOnKept(verdict: string): boolean {
  return verdictExercised(verdict);
}

/**
 * What the verdict's kernel record says about its probe: the one it rests on, or, for a pass or
 * short that owes none, the rule that exempts it. Null where there is nothing to say.
 */
export function probeNote(
  verdict: string,
  criterionClass: CriterionClass | null,
  probeId: string | null,
  ops: OpsReading | null = null,
): string | null {
  if (probeId) return probeId;
  if (ops) return opsReadingNote(ops);
  if (!verdictEarns(verdict)) return null;
  return criterionClass === 'code_property'
    ? 'not owed: a code property is judged against the diff'
    : criterionClass === 'server_side'
      ? 'not owed: a server-side check is judged from its capture'
      : criterionClass === null
        ? 'not owed: no design classes this criterion'
        : null;
}
