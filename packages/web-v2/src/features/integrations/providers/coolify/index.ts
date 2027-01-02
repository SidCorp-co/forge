import type { ProviderModule } from "../registry";
import { urlHost } from "../config-read";

export const coolify: ProviderModule = {
  provider: "coolify",
  icon: "server",
  secretField: "apiToken",
  secretPlaceholder: "Coolify API token",
  drillable: true,
  agentPathKind: "permission",
  bindingKeys: ["targets", "databases"],
  bindingTarget: {
    toTarget: (config) => ({
      applications: (Array.isArray(config.targets) ? config.targets : []).map((t) => {
        const { id, label, resourceUuid, healthUrl } = t as Record<string, unknown>;
        return {
          ...(typeof id === "string" && id !== label ? { id } : {}),
          label,
          resourceUuid,
          ...(healthUrl === undefined ? {} : { healthUrl }),
        };
      }),
      // the databases a backup and restore take (ISS-2427): carried, so an edit here keeps them
      ...(Array.isArray(config.databases) ? { databases: config.databases } : {}),
    }),
    toConfig: (target) => ({
      targets: (Array.isArray(target.applications) ? target.applications : []).map((a) => {
        const app = a as Record<string, unknown>;
        return { id: app.id ?? app.label, ...app };
      }),
      ...(Array.isArray(target.databases) ? { databases: target.databases } : {}),
    }),
  },
  target: (config) => urlHost(config.baseUrl),
  section: () => import("./section").then((m) => ({ default: m.CoolifySettings })),
  connectionSection: () =>
    import("./connection-config").then((m) => ({ default: m.CoolifyConnectionConfig })),
  createStep: null,
  rowDetail: null,
};
