
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { formatApiError } from "@/lib/api/error";
import { readOf, useWrite } from "@/lib/api/query-kit";
import { useCopy } from "@/lib/i18n/interface-language";
import type { ProductCopyKey } from "@/lib/i18n/product-copy";
import { useToast } from "@/providers/toast-provider";
import { conversationsApi } from "./api";
import type {
  ConversationDetail,
  ConversationMembership,
  ConversationProgressEntry,
  ConversationListItem,
} from "./types";

/** A room in a list that spans projects — the project is the query it came from, not a column. */
export interface ListedConversation extends ConversationListItem {
  projectId: string;
}

/**
 * Every project's rooms, in one list, newest first — the live set, or the archived one.
 */
export function useConversationsAcrossProjects(projectIds: string[], archived = false) {
  const results = useQueries({
    queries: projectIds.map((projectId) => ({
      queryKey: ["conversations", "list", projectId, archived ? "archived" : "live"],
      queryFn: () => conversationsApi.list(projectId, 50, archived),
    })),
  });
  const rows: ListedConversation[] = [];
  const listed = new Set<string>();
  for (const [i, r] of results.entries()) {
    const projectId = projectIds[i];
    if (!projectId || !r.data) continue;
    for (const row of r.data.items) {
      if (listed.has(row.id)) continue;
      listed.add(row.id);
      rows.push({ ...row, projectId });
    }
  }
  rows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  return {
    rows,
    isLoading: results.some((r) => r.isLoading),
    error: results.find((r) => r.isError)?.error ?? null,
    refetch: () => {
      for (const r of results) void r.refetch();
    },
  };
}

/** A page whose record rooms are about: only a requirement has a room of its own. */
const ROOMED_PAGE = /^REQ-[1-9]\d*$/;

/** The rooms about the record the page shows, read apart from the newest page of rooms so age never hides one. */
export function usePageRooms(projectId: string | null, pageKey: string | null, archived = false) {
  const about = pageKey !== null && ROOMED_PAGE.test(pageKey) ? pageKey : null;
  const q = useQuery({
    queryKey: ["conversations", "list", projectId, "about", about, archived],
    queryFn: () => conversationsApi.about(projectId as string, about as string, archived),
    enabled: !!projectId && !!about,
    retry: false,
  });
  return {
    rows: (q.data?.items ?? []).map((row): ListedConversation => ({ ...row, projectId: projectId as string })),
    /** Read, refused or never asked: nothing more is coming. */
    settled: !projectId || !about || !q.isLoading,
  };
}

/** The rooms of both reads, one of each, newest first. */
export function withPageRooms(rows: readonly ListedConversation[], page: readonly ListedConversation[]): ListedConversation[] {
  const listed = new Set(rows.map((r) => r.id));
  return [...rows, ...page.filter((r) => !listed.has(r.id))].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * One project's live rooms, newest first: the read `useConversationsAcrossProjects` makes for that
 * project, under its key, so the dock choosing a room and the list showing it share one cache.
 */
export function useProjectConversations(projectId: string | null) {
  return useQuery({
    queryKey: ["conversations", "list", projectId, "live"],
    queryFn: () => conversationsApi.list(projectId as string, 50, false),
    enabled: !!projectId,
    select: (data): ListedConversation[] =>
      data.items
        .map((row) => ({ ...row, projectId: projectId as string }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  });
}

/**
 * A room, read again when a frame says it moved: a message, a settled turn, or an Agent turn's
 * session starting or ending a reply (`agent-session.live`, ISS-1268). Nothing polls it.
 */
export function useConversation(id: string | undefined) {
  return useQuery({
    queryKey: ["conversations", id],
    queryFn: () => conversationsApi.detail(id as string),
    enabled: !!id,
  });
}

/**
 * Whether a NEW room in this project could be opened in Agent mode.
 */
export const useDraftAgentMode = (projectId: string | undefined, enabled: boolean) =>
  useQuery({ ...readOf(["conversations", "agent-mode", projectId], () => conversationsApi.agentMode(projectId as string), 30_000), enabled: !!projectId && enabled });

export const useOpenConversation = () => useWrite(conversationsApi.open, { touches: [["conversations"]] });

/**
 * Who this caller could still put in this room.
 */
export const useConversationCandidates = (id: string | undefined, enabled: boolean) =>
  useQuery({ ...readOf(["conversations", id, "candidates"], () => conversationsApi.candidates(id as string), 0), enabled: !!id && enabled });

/** The same question for a room that does not exist yet. */
export const useProjectCandidates = (projectId: string | undefined, enabled: boolean) =>
  useQuery({ ...readOf(["conversations", "candidates", projectId], () => conversationsApi.candidatesForProject(projectId as string), 0), enabled: !!projectId && enabled });

/**
 * Put what a membership change answered with straight into the room's cache.
 */
function useMembershipWrite<Args>(
  run: (args: Args) => Promise<ConversationMembership>,
  conversationId: string | undefined,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: async (membership) => {
      if (!conversationId) return;
      await qc.cancelQueries({ queryKey: ["conversations", conversationId] });
      qc.setQueryData<ConversationDetail>(["conversations", conversationId], (prev) =>
        prev ? { ...prev, ...membership } : prev,
      );
      void qc.invalidateQueries({ queryKey: ["conversations", conversationId, "candidates"] });
      void qc.invalidateQueries({ queryKey: ["conversations", "list"] });
    },
  });
}

export function useAddPerson(conversationId: string | undefined) {
  return useMembershipWrite(
    (args: { userId: string }) =>
      conversationsApi.addPerson(conversationId as string, args.userId),
    conversationId,
  );
}

export function useAddHandle(conversationId: string | undefined) {
  return useMembershipWrite(
    (args: { userId: string | null; projectId: string }) =>
      conversationsApi.addHandle(conversationId as string, args.userId, args.projectId),
    conversationId,
  );
}

export function useRemoveParticipant(conversationId: string | undefined) {
  return useMembershipWrite(
    (args: { participantId: string }) =>
      conversationsApi.removeParticipant(conversationId as string, args.participantId),
    conversationId,
  );
}

/**
 * Say something, and put what came back where the thread reads it.
 */
export function useSendMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: conversationsApi.send,
    onSuccess: async (result) => {
      await qc.cancelQueries({ queryKey: ["conversations", result.conversationId] });
      qc.setQueryData<ConversationDetail>(["conversations", result.conversationId], (prev) =>
        prev
          ? {
              ...prev,
              mode: result.mode,
              messages: result.messages,
              windows: result.windows,
              agentTurns: result.agentTurns,
            }
          : prev,
      );
      void qc.invalidateQueries({ queryKey: ["conversations", "list"] });
    },
  });
}

/**
 * Put one staged file in this room, and say which stored file it became.
 *
 * Not a react-query cache write: nothing reads an upload on its own, and what
 * the room shows is the message the ids are then sent with.
 */
export function useUploadAttachment() {
  return useMutation({
    mutationFn: ({
      conversationId,
      file,
      operationId,
    }: {
      conversationId: string;
      file: File;
      operationId: string;
    }) => conversationsApi.upload(conversationId, file, operationId),
  });
}

/**
 * End the turn this room is answering. A room running nothing is refused by
 * name, and the message says so rather than a silent no-op.
 */
export function useStopConversation() {
  const { toast } = useToast();
  const t = useCopy();
  return useMutation({
    mutationFn: conversationsApi.stop,
    onError: (err) => toast({ title: t("conversations.refused.stop"), description: formatApiError(err), tone: "error" }),
  });
}

/** A write to one room from a list: refresh what it changed, and say so by toast where it fails. */
function useRoomWrite<Args>(run: (args: Args) => Promise<unknown>, refresh: string[], failed: (args: Args) => ProductCopyKey) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const t = useCopy();
  return useMutation({
    mutationFn: run,
    onSuccess: () => qc.invalidateQueries({ queryKey: refresh }),
    onError: (err, args) => toast({ title: t(failed(args)), description: formatApiError(err), tone: "error" }),
  });
}

export function useRenameConversation() {
  return useRoomWrite(
    (a: { id: string; title: string | null }) => conversationsApi.rename(a.id, a.title),
    ["conversations"],
    () => "conversations.refused.rename",
  );
}

export function usePinConversation() {
  return useRoomWrite(
    (a: { id: string; pinned: boolean }) => conversationsApi.setPinned(a.id, a.pinned),
    ["conversations", "list"],
    (a) => (a.pinned ? "conversations.refused.pin" : "conversations.refused.unpin"),
  );
}

export function useDeleteConversation() {
  return useRoomWrite((id: string) => conversationsApi.remove(id), ["conversations"], () => "conversations.refused.delete");
}

export function useArchiveConversation() {
  return useRoomWrite(
    (a: { id: string; archived: boolean }) => conversationsApi.setArchived(a.id, a.archived),
    ["conversations"],
    (a) => (a.archived ? "conversations.refused.archive" : "conversations.refused.unarchive"),
  );
}

/**
 * A key the socket writes and nothing fetches.
 */
function useSocketWrittenKey<T>(key: readonly unknown[], empty: T): T {
  const qc = useQueryClient();
  const flat = JSON.stringify(key);
  const subscribe = (onChange: () => void) =>
    qc.getQueryCache().subscribe((event) => {
      if (JSON.stringify(event.query.queryKey) === flat) onChange();
    });
  const read = () => qc.getQueryData<T>(JSON.parse(flat) as unknown[]) ?? empty;
  return useSyncExternalStore(subscribe, read, read);
}

/** Nothing has arrived yet — one reference, for the guard above. */
const NO_PROGRESS = null;
const NO_ACCEPTED: Record<string, { messageId: string; seq: number }> = {};
const NO_WITHDRAWN: Record<string, true> = {};

/**
 * The turn running in this room right now, as the socket's frames have it.
 */
export function useConversationProgress(id: string | undefined) {
  return useSocketWrittenKey<ConversationProgressEntry | null>(["conversations", id, "progress"], NO_PROGRESS);
}

/**
 * Which of this tab's outbox messages the server has confirmed are rows.
 */
export function useAcceptedMessages(id: string | undefined) {
  return useSocketWrittenKey(["conversations", id, "accepted"], NO_ACCEPTED);
}

/**
 * The entries whose draft the reply screen replaced in this room. Only the fact is kept: the
 * withdrawn words are never sent to a screen, so none can show them.
 */
export function useWithdrawnDrafts(id: string | undefined) {
  return useSocketWrittenKey(["conversations", id, "withdrawn"], NO_WITHDRAWN);
}

/**
 * The writes this room's turns hold until the person they answer agrees (REQ-30 BC-4). A turn holds
 * one as it answers, so the list is read again whenever the thread grows.
 */
export function useConversationProposals(id: string | undefined, threadLength: number) {
  return useQuery({
    queryKey: ["conversations", id, "proposals", threadLength],
    queryFn: () => conversationsApi.proposals(id as string),
    enabled: !!id,
    select: (data) => data.proposals,
  });
}

/** Record a held write, or decline it; either way the thread gains core's line about it. */
export const useDecideProposal = (id: string | undefined) =>
  useWrite(
    (args: { proposalId: string; decision: "agree" | "decline" }) =>
      args.decision === "agree" ? conversationsApi.agreeProposal(id as string, args.proposalId) : conversationsApi.declineProposal(id as string, args.proposalId),
    { touches: [["conversations", id]] },
  );
