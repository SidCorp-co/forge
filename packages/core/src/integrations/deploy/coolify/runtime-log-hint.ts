/** Where a release run reads why a deploy came up dead; empty where no channel is one this reads. */
export function runtimeLogHint(
  channels: readonly { provider: string }[],
  projectId: string,
): string {
  if (!channels.some((c) => c.provider === 'coolify')) return '';
  return `Read why first, from the running container's own log: \`forge-runner api "projects/${projectId}/integrations/coolify/runtime-logs?integrationId=<binding id above>&lines=200"\` (read-only, secrets blanked; \`resourceUuid\` picks one of several targets, \`service\` one service of a compose application). `;
}
