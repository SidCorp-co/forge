/**
 * The read-only metrics door a project's agent reads its own series back through (ISS-1712): the
 * request is checked here (which parameters, how wide a window, whether it names the project's
 * label), passed to the connection's Prometheus by `queryThrough`, and the connection's answer is
 * returned as it was. Nothing is stored and no series is interpreted: the answer is read only for
 * its series' labels, so one that carries another project's (or none) is refused instead of served,
 * the same label rule remote write enforces (`remote-write.ts:foreignProjects`).
 */

import { MONITORING_PROJECT_LABEL } from '@forge/contracts/monitoring';
import { foreignProjects } from './remote-write.js';

/** The widest window, the finest step, the most points a range may ask, the most series and bytes an answer may hold. */
export const QUERY_LIMITS = {
  windowSeconds: 24 * 3600,
  minStepSeconds: 15,
  maxPoints: 1000,
  maxSeries: 200,
  maxBytes: 512 * 1024,
  maxQueryChars: 2000,
} as const;

export type QueryFault = { code: string; detail: string };
export type QueryAsk =
  | { ok: true; promql: string; range?: { start: number; end: number; step: number } }
  | { ok: false; fault: QueryFault };

const PARAMS = ['query', 'start', 'end', 'step'];
const fault = (code: string, detail: string): QueryAsk => ({ ok: false, fault: { code, detail } });

/** The request's own query string, checked: a refusal names what was wrong and what is valid. */
export function readAsk(raw: Partial<Record<string, string>>, slug: string): QueryAsk {
  const stray = Object.keys(raw).filter((k) => !PARAMS.includes(k));
  if (stray.length) {
    return fault(
      'MONITORING_QUERY_PARAM',
      `unknown parameter ${stray.join(', ')}: this door reads only query, and start, end and step together for a range`,
    );
  }
  const promql = raw.query?.trim();
  if (!promql) {
    return fault('MONITORING_QUERY_PARAM', 'query is required: a PromQL expression');
  }
  if (promql.length > QUERY_LIMITS.maxQueryChars) {
    return fault(
      'MONITORING_QUERY_PARAM',
      `query is over ${QUERY_LIMITS.maxQueryChars} characters`,
    );
  }
  const scoped = new RegExp(`${MONITORING_PROJECT_LABEL}\\s*=\\s*(["'\`])${slug}\\1`);
  if (!scoped.test(promql)) {
    return fault(
      'MONITORING_QUERY_NOT_SCOPED',
      `a query reads this project's series only: put ${MONITORING_PROJECT_LABEL}="${slug}" in every selector, e.g. node_load1{${MONITORING_PROJECT_LABEL}="${slug}"}`,
    );
  }
  const given = ['start', 'end', 'step'].filter((k) => raw[k] !== undefined);
  if (given.length === 0) return { ok: true, promql };
  if (given.length < 3) {
    return fault('MONITORING_QUERY_PARAM', 'a range needs start, end and step together');
  }
  const [start, end, step] = [Number(raw.start), Number(raw.end), Number(raw.step)];
  if (![start, end, step].every(Number.isFinite)) {
    return fault(
      'MONITORING_QUERY_PARAM',
      'start and end are unix seconds, step is seconds, each a number',
    );
  }
  if (end <= start) return fault('MONITORING_QUERY_WINDOW', 'end must be after start');
  if (end - start > QUERY_LIMITS.windowSeconds) {
    return fault(
      'MONITORING_QUERY_WINDOW',
      `the window is ${Math.round(end - start)}s; at most ${QUERY_LIMITS.windowSeconds}s (24h) is read at once`,
    );
  }
  if (step < QUERY_LIMITS.minStepSeconds || (end - start) / step > QUERY_LIMITS.maxPoints) {
    return fault(
      'MONITORING_QUERY_WINDOW',
      `step must be at least ${QUERY_LIMITS.minStepSeconds}s and give at most ${QUERY_LIMITS.maxPoints} points per series`,
    );
  }
  return { ok: true, promql, range: { start, end, step } };
}

/** Why the connection's answer may not be served, or null where every series is the project's. */
export function answerFault(text: string, slug: string): QueryFault | null {
  if (text.length > QUERY_LIMITS.maxBytes) {
    return {
      code: 'MONITORING_QUERY_TOO_LARGE',
      detail: `the answer is over ${QUERY_LIMITS.maxBytes} bytes; narrow the selector, the window or widen the step`,
    };
  }
  let result: unknown;
  let kind: unknown;
  try {
    const data = (JSON.parse(text) as { data?: { result?: unknown; resultType?: unknown } }).data;
    result = data?.result;
    kind = data?.resultType;
  } catch {
    return { code: 'MONITORING_QUERY_UPSTREAM', detail: 'Prometheus answered no JSON' };
  }
  if (!Array.isArray(result) || (kind !== 'vector' && kind !== 'matrix')) {
    return {
      code: 'MONITORING_QUERY_NOT_SCOPED',
      detail: `the answer is not a set of series labelled ${MONITORING_PROJECT_LABEL}; ask for a vector or a matrix`,
    };
  }
  if (result.length > QUERY_LIMITS.maxSeries) {
    return {
      code: 'MONITORING_QUERY_TOO_LARGE',
      detail: `the answer holds ${result.length} series; at most ${QUERY_LIMITS.maxSeries}, so narrow the selector`,
    };
  }
  const labels = result.map((r) => (r as { metric?: Record<string, string> }).metric ?? {});
  const foreign = foreignProjects(labels, MONITORING_PROJECT_LABEL, slug);
  if (foreign.length) {
    return {
      code: 'MONITORING_QUERY_FOREIGN_SERIES',
      detail: `the answer holds series of ${foreign.join(', ')}, not ${slug}; every series must carry ${MONITORING_PROJECT_LABEL}="${slug}" (keep it with \`by (${MONITORING_PROJECT_LABEL})\` in an aggregation)`,
    };
  }
  return null;
}
