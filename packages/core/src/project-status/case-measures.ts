import type { StatusCases } from '@forge/contracts/project-status';
import { caseMeasuresRead } from '../cases/index.js';

/** The case measures the status says over its window (ISS-1536); undefined while no case resolved and no escalation was answered in it. */
export async function caseMeasuresOf(
  projectId: string,
  since: Date,
  now: Date,
): Promise<StatusCases | undefined> {
  const m = await caseMeasuresRead(projectId, since, now);
  if (m.resolved === 0 && m.escalationsAnswered === 0) return undefined;
  const per = (n: number) => (m.resolved === 0 ? null : n / m.resolved);
  return {
    asOf: now.toISOString(),
    resolved: m.resolved,
    rounds: m.rounds,
    roundsPerCase: per(m.rounds),
    outcomePosts: m.outcomePosts,
    outcomePostsPerCase: per(m.outcomePosts),
    resolvedWithoutOwner: m.resolvedWithoutOwner,
    escalationsAnswered: m.escalationsAnswered,
    escalationAgeMsMean:
      m.escalationsAnswered === 0 ? null : m.escalationAgeMsTotal / m.escalationsAnswered,
    escalationAgeMsMax: m.escalationAgeMsMax,
    byDay: m.byDay,
  };
}
