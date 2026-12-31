import { jobsPorts, type ProducedMcpServer } from './ports.js';

type McpServersMap = Record<string, unknown> | null;

export interface ResolvedJobMcpServers {
  /** Final map for the runner payload (null = no servers). */
  mcpServers: McpServersMap;
  /** Server names present in the final map. */
  resolvedNames: string[];
  /** ISS-1191 — every name the granted-integration pass produced, each carrying
   *  the binding that produced it. Two bindings of one provider can land on a
   *  single name, so the name alone identifies neither. */
  integrationServers: ProducedMcpServer[];
}

/** The MCP servers a job or session of this project carries: its granted integration bindings. */
async function resolveJobMcpServers(args: {
  projectId: string;
  deviceId?: string | undefined;
}): Promise<ResolvedJobMcpServers> {
  const granted = await jobsPorts().mcpServers.applyGrantedMcpServers(
    args.projectId,
    args.deviceId,
  );
  return {
    mcpServers: granted.map,
    resolvedNames: Object.keys(granted.map ?? {}),
    integrationServers: granted.produced,
  };
}

/** `deviceId`: the box the servers are handed to, named in each relay ticket as the caller (REQ-163). */
export async function resolveSessionMcpServers(
  projectId: string,
  deviceId?: string,
): Promise<ResolvedJobMcpServers> {
  return resolveJobMcpServers({ projectId, deviceId });
}
