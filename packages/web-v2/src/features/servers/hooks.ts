import { useQuery } from "@tanstack/react-query";
import { readOf, useWrite } from "@/lib/api/query-kit";
import type { ServerAutoGrantRequest } from "@forge/contracts/servers";
import { serversApi } from "./api";

export const serverKeys = {
  all: (projectId: string) => ["servers", projectId] as const,
  list: (projectId: string) => [...serverKeys.all(projectId), "list"] as const,
  commands: (projectId: string, server: string) => [...serverKeys.all(projectId), "commands", server] as const,
  metrics: (projectId: string, server: string) => [...serverKeys.all(projectId), "metrics", server] as const,
  autoGrants: (projectId: string) => [...serverKeys.all(projectId), "auto-grants"] as const,
  grants: (projectId: string) => [...serverKeys.all(projectId), "grants"] as const,
  sessions: (projectId: string, server: string) => [...serverKeys.all(projectId), "sessions", server] as const,
  session: (projectId: string, id: string) => [...serverKeys.all(projectId), "session", id] as const,
};

export const useServers = (projectId: string) => useQuery(readOf(serverKeys.list(projectId), () => serversApi.list(projectId)));
export const useServerCommands = (projectId: string, server: string) => useQuery(readOf(serverKeys.commands(projectId, server), () => serversApi.commands(projectId, server)));
export const useServerGrants = (projectId: string) => useQuery(readOf(serverKeys.grants(projectId), () => serversApi.grants(projectId)));
export const useServerMetrics = (projectId: string, server: string) => useQuery(readOf(serverKeys.metrics(projectId, server), () => serversApi.metrics(projectId, server)));
export const useServerSessions = (projectId: string, server: string) => useQuery(readOf(serverKeys.sessions(projectId, server), () => serversApi.sessions(projectId, server)));
/** One session's entries; asked for only where a row is opened, never with the list. */
export const useServerSession = (projectId: string, id: string) => useQuery(readOf(serverKeys.session(projectId, id), () => serversApi.session(projectId, id)));
/** A root session asked for: it waits for the approval holder, and the machine's history shows the request. */
export const useAskRoot = (projectId: string, server: string) =>
  useWrite((ask: { reason: string; service?: string }) => serversApi.askRoot(projectId, server, ask.reason, ask.service), { touches: [serverKeys.grants(projectId), serverKeys.commands(projectId, server)] });
export const useServerMembers = (projectId: string) => useQuery(readOf([...serverKeys.all(projectId), "members"] as const, () => serversApi.members(projectId)));
export const useAutoGrants = (projectId: string) => useQuery(readOf(serverKeys.autoGrants(projectId), () => serversApi.autoGrants(projectId)));
export const useGrantAuto = (projectId: string) => useWrite((body: ServerAutoGrantRequest) => serversApi.grantAuto(projectId, body), { touches: [serverKeys.autoGrants(projectId)] });
export const useRevokeAuto = (projectId: string) => useWrite((grant: string) => serversApi.revokeAuto(projectId, grant), { touches: [serverKeys.autoGrants(projectId)] });
