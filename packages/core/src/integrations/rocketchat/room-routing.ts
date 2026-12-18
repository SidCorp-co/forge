/**
 * Which project answers in which room, for one connection.
 *
 * A binding names a project and a set of rooms; this is the map the manager
 * reads on every message, rebuilt whenever a connection or a binding changes.
 */

import type { SupportRoomConfig } from '@forge/contracts/support';
import type { OperationsRoomConfig } from '@forge/contracts/support-operations';
import { forgeReads, listBindingsForConnection } from '../index.js';
import type { RocketChatBindingConfig } from './types.js';

/** One bound room, and the project whose handle answers in it. */
export interface Route {
  rid: string;
  projectId: string;
  projectSlug: string;
  projectName: string;
  /** The binding that names the room. */
  bindingId: string;
  /** Set where the binding makes the room a support group, answered by its session (REQ-75). */
  support: SupportRoomConfig | null;
  /** Set where the binding makes the room an operations room, answered under the bot's role (REQ-75 BC-20). */
  operations: OperationsRoomConfig | null;
  /** Set where the binding's rooms are answered by the project's channel agent (REQ-77). */
  agent: SupportRoomConfig | null;
  /** Set where the binding's rooms are voiced by their project's master, which needs no block beside it (ISS-1885). */
  voiced: boolean;
  /**
   * The other active bindings of this connection naming the same room, oldest first (ISS-933): each
   * is placed and handed the room's messages too, and their prompts, not the routing, say who answers.
   */
  shared: Route[];
}

export async function buildRoutes(connectionId: string): Promise<Map<string, Route>> {
  const routes = new Map<string, Route>();
  const active = (await listBindingsForConnection(connectionId))
    .map(({ binding: b }) => ({
      b,
      rids: (b.config as RocketChatBindingConfig | null)?.rids ?? [],
    }))
    .filter(({ b, rids }) => b.active && rids.length > 0);
  if (active.length === 0) return routes;

  const projectRows = await forgeReads().projectsByIds([
    ...new Set(active.map(({ b }) => b.projectId)),
  ]);
  const projectById = new Map(projectRows.map((p) => [p.id, p]));

  for (const { b, rids } of active) {
    const proj = projectById.get(b.projectId);
    if (!proj) continue;
    for (const rid of rids) {
      const route: Route = {
        rid,
        projectId: b.projectId,
        projectSlug: proj.slug,
        projectName: proj.name,
        bindingId: b.id,
        support: (b.config as RocketChatBindingConfig | null)?.support ?? null,
        operations: (b.config as RocketChatBindingConfig | null)?.operations ?? null,
        agent: (b.config as RocketChatBindingConfig | null)?.agent ?? null,
        voiced: Boolean((b.config as RocketChatBindingConfig | null)?.masterVoice),
        shared: [],
      };
      const first = routes.get(rid);
      if (first) first.shared.push(route);
      else routes.set(rid, route);
    }
  }
  return routes;
}
