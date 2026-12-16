import { useQuery } from "@tanstack/react-query";
import { readOf } from "@/lib/api/query-kit";
import { serversApi } from "./api";

export const serverKeys = {
  all: (projectId: string) => ["servers", projectId] as const,
  list: (projectId: string) => [...serverKeys.all(projectId), "list"] as const,
  commands: (projectId: string, server: string) => [...serverKeys.all(projectId), "commands", server] as const,
  metrics: (projectId: string, server: string) => [...serverKeys.all(projectId), "metrics", server] as const,
  grants: (projectId: string) => [...serverKeys.all(projectId), "grants"] as const,
};

export const useServers = (projectId: string) => useQuery(readOf(serverKeys.list(projectId), () => serversApi.list(projectId)));
export const useServerCommands = (projectId: string, server: string) => useQuery(readOf(serverKeys.commands(projectId, server), () => serversApi.commands(projectId, server)));
export const useServerGrants = (projectId: string) => useQuery(readOf(serverKeys.grants(projectId), () => serversApi.grants(projectId)));
export const useServerMetrics = (projectId: string, server: string) => useQuery(readOf(serverKeys.metrics(projectId, server), () => serversApi.metrics(projectId, server)));
