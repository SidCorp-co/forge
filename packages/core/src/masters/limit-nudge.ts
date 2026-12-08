/**
 * The one line typed to a master that sits behind its account's limit (ISS-1688). It is queued behind
 * the capped turn and delivered whenever the cap lifts, so it names no work: what is owed is read from
 * `GET /api/projects/:id/masters/owed` when the pane reads it, never from text composed at queue time.
 */
export function limitNudge(projectId: string): string {
  return `Pass. Your account's limit held this pane; what you are owed is read now, not from this line: \`forge-runner api projects/${projectId}/masters/owed\` answers the order for this pass (its \`work.owedLine\`), and nothing is owed where it is empty.`;
}
