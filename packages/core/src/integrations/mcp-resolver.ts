import { egressDeep } from '../lib/data-egress.js';
import { logger } from '../lib/logger.js';
import { listAgentGrantedBindings } from './agent-access-store.js';
import { httpUpstreamOf, relayEntryFor } from './mcp-relay.js';
import { directMcpIntegrations, mcpServerNameFor } from './registry.js';
import { decryptConnectionSecrets, effectiveConfig } from './store.js';

interface ProducedMcpServer {
  name: string;
  bindingId: string;
}

async function resolveGrantedMcpEntries(
  projectId: string,
  produced?: ProducedMcpServer[],
  deviceId?: string,
): Promise<Record<string, Record<string, unknown>>> {
  const entries: Record<string, Record<string, unknown>> = {};
  for (const decl of directMcpIntegrations()) {
    let pairs: Awaited<ReturnType<typeof listAgentGrantedBindings>>;
    try {
      const rows = await listAgentGrantedBindings(projectId, decl.provider);
      // The shape check is INSIDE the try on purpose. The guard below promises this never crashes a
      // dispatch, and until ISS-1071 caught it the `.slice` sat outside, so a lookup that answered
      // something other than a list took the whole dispatch down instead of taking the closed
      // answer — the guard said one thing and the code did another.
      if (!Array.isArray(rows)) {
        throw new TypeError(
          `granted-binding lookup for ${decl.provider} answered ${typeof rows}, not a list`,
        );
      }
      pairs = rows;
    } catch (err) {
      logger.warn(
        { err, projectId, provider: decl.provider },
        'mcp-resolver: granted-binding lookup failed, skipping inject',
      );
      continue;
    }
    const usable = decl.capabilities.multiBinding ? pairs : pairs.slice(0, 1);
    for (const pair of usable) {
      if (!pair.connection.secretsEnc) continue;
      const label = ((pair.binding as Record<string, unknown>).label as string) ?? '';
      const serverName = mcpServerNameFor(decl, label);
      if (!serverName) continue;
      // First claim on a name keeps it: `usable` is granted order, oldest first, so a colliding
      // binding never displaces the one already serving agents. The preview calls it `shadowed`.
      if (serverName in entries) continue;
      try {
        const stored = decryptConnectionSecrets<Record<string, unknown>>(pair.connection);
        if (!stored) continue;
        const path = decl.capabilities.agentPath;
        if (path.kind !== 'direct-mcp') continue;
        const config = effectiveConfig(pair);
        const secrets = path.freshSecrets
          ? await path.freshSecrets({ connectionId: pair.connection.id, config, secrets: stored })
          : stored;
        if (!secrets) {
          logger.warn(
            { projectId, provider: decl.provider, connectionId: pair.connection.id, serverName },
            'mcp-resolver: the connection holds no usable credential (its health names why), skipping inject',
          );
          continue;
        }
        const built = path.buildEntry(config, secrets);
        // REQ-21 BC-2: an HTTP server is reached through Forge's relay with a ticket for this one
        // binding, so the provider credential never enters the run's config or environment
        const handed = httpUpstreamOf(built)
          ? await relayEntryFor({ projectId, bindingId: pair.binding.id, deviceId })
          : built;
        // REQ-12 BC-22: the hand-off passes the egress rule over the surface its provider declares
        const passed = handed ? await egressDeep(projectId, path.egressSurface, handed) : null;
        if (passed && !passed.ok) {
          logger.warn(
            { projectId, provider: decl.provider, serverName, refusal: passed.refusal },
            'mcp-resolver: the credential hand-off was refused by the egress rule, skipping inject',
          );
          continue;
        }
        const entry = passed?.value ?? null;
        if (built && !entry) {
          logger.warn(
            { projectId, provider: decl.provider, bindingId: pair.binding.id, serverName },
            'mcp-resolver: no public API origin to relay this server through (set PUBLIC_API_BASE_URL), skipping inject rather than handing the run the provider credential',
          );
        }
        if (entry) {
          entries[serverName] = entry;
          produced?.push({ name: serverName, bindingId: pair.binding.id });
        }
      } catch (err) {
        logger.warn(
          {
            err,
            projectId,
            provider: decl.provider,
            connectionId: pair.connection.id,
            bindingId: pair.binding.id,
            serverName,
          },
          'mcp-resolver: decrypt failed for binding, skipping',
        );
      }
    }
  }
  return entries;
}

/** What {@link applyGrantedMcpServers} laid down, and under which names. */
interface GrantedMcpApplication {
  map: Record<string, unknown> | null;
  /** Every name this pass produced, each carrying the binding that produced it. One can be absent
   *  though its binding is active, credentialed, granted and unshadowed, and two bindings of one
   *  provider can land on one name, so neither a name nor its absence identifies a binding. */
  produced: ProducedMcpServer[];
}

/** This project's granted integration entries, keyed by server name; `null` where none is granted. */
export async function applyGrantedMcpServers(
  projectId: string,
  /** The box the entries are handed to, signed into each relay ticket as its caller (REQ-163). */
  deviceId?: string,
): Promise<GrantedMcpApplication> {
  const produced: ProducedMcpServer[] = [];
  const entries = await resolveGrantedMcpEntries(projectId, produced, deviceId);
  if (produced.length === 0) return { map: null, produced };
  return { map: entries, produced };
}
