import { conversationTypeOfFile } from "@forge/contracts/attachments";
import type { DecisionOutcomeRequest } from "@forge/contracts/chat-decide";
import type { ChatProposalView } from "@forge/contracts/chat-proposals";
import type { UiSnapshot } from "@forge/contracts/ui-actions";
import { apiClient, apiClientList, apiPutBytes } from "@/lib/api/client";
import type {
  AgentModeOffer,
  ConversationCandidates,
  ConversationDetail,
  ConversationMembership,
  ConversationMode,
  ConversationListItem,
} from "./types";

interface OpenConversationArgs {
  projectId: string;
  title?: string | null;
  people?: string[];
  handles?: Array<{ userId?: string | null; projectId: string }>;
  ecosystemId?: string | null;
}

interface SendArgs {
  conversationId: string;
  content: string;
  /** Sent on the FIRST message of a room and never again; the server refuses it after that. */
  mode?: ConversationMode | undefined;
  /** This browser's own id for the message, echoed on `conversation.accepted` (ISS-1078). */
  clientToken?: string | undefined;
  /** Files already uploaded to this room, staged with this message (ISS-1146). */
  attachmentIds?: string[] | undefined;
  /** The page beside the chat, typed by the UI-action registry (ISS-47). */
  uiSnapshot?: UiSnapshot | undefined;
}

interface SendResult
  extends Pick<ConversationDetail, "messages" | "windows" | "agentTurns"> {
  conversationId: string;
  windowId: string;
  seq: number;
  decision: string | null;
  /** What the room answers in, read back off the row rather than echoed from the request. */
  mode: ConversationMode;
}

interface UploadTicket {
  uploadId: string;
  method: "PUT";
  uploadPath: string;
  maxBytes: number;
  expiresAt: string;
}

/** One stored file, as the PUT answers and as a message then cites it. */
interface ConversationAttachment {
  id: string;
  conversationId: string;
  name: string;
  mime: string;
  size: number;
  url: string;
}

export const conversationsApi = {
  /** `GET /api/conversations?projectId=` — the rooms this project's handle speaks in. */
  list: (projectId: string, pageSize = 50, archived = false) =>
    apiClientList<ConversationListItem>(
      `/conversations?${new URLSearchParams({
        projectId,
        page: "1",
        pageSize: String(pageSize),
        archived: archived ? "1" : "0",
      })}`,
    ),

  /** The rooms about one record (`REQ-74`), however old among the project's rooms. */
  about: (projectId: string, subject: string, archived = false) =>
    apiClientList<ConversationListItem>(
      `/conversations?${new URLSearchParams({ projectId, subject, page: "1", pageSize: "100", archived: archived ? "1" : "0" })}`,
    ),

  /** `GET /api/conversations/:id` — the room, its people, its messages and its window decisions. */
  detail: (id: string) => apiClient<ConversationDetail>(`/conversations/${id}`),

  setPinned: (id: string, pinned: boolean) =>
    apiClient<{ conversationId: string; pinned: boolean }>(`/conversations/${id}/pin`, {
      method: pinned ? "PUT" : "DELETE",
    }),


  /** `POST /api/conversations` — open a room in this project, with whoever it starts with. */
  open: (args: OpenConversationArgs) =>
    apiClient<ConversationListItem>("/conversations", {
      method: "POST",
      body: JSON.stringify({
        projectId: args.projectId,
        ...(args.ecosystemId ? { scope: { kind: "ecosystem", ecosystemId: args.ecosystemId } } : {}),
        ...(args.title !== undefined ? { title: args.title } : {}),
        ...(args.people?.length ? { people: args.people } : {}),
        ...(args.handles?.length
          ? {
              handles: args.handles.map((h) => ({
                projectId: h.projectId,
                ...(h.userId ? { userId: h.userId } : {}),
              })),
            }
          : {}),
      }),
    }),

  /** `GET /api/conversations/:id/candidates` — who this caller could still put in this room. */
  candidates: (id: string) =>
    apiClient<ConversationCandidates>(`/conversations/${id}/candidates`),

  /** `GET /api/conversations/candidates?projectId=` — who a room in this project could open with. */
  candidatesForProject: (projectId: string) =>
    apiClient<ConversationCandidates>(
      `/conversations/candidates?${new URLSearchParams({ projectId })}`,
    ),

  /** `POST /api/conversations/:id/people` — add a colleague. */
  addPerson: (id: string, userId: string) =>
    apiClient<ConversationMembership>(`/conversations/${id}/people`, {
      method: "POST",
      body: JSON.stringify({ userId }),
    }),

  /** `POST /api/conversations/:id/handles` — add an agent, for one of its projects. */
  addHandle: (id: string, userId: string | null, projectId: string) =>
    apiClient<ConversationMembership>(`/conversations/${id}/handles`, {
      method: "POST",
      body: JSON.stringify({ projectId, ...(userId ? { userId } : {}) }),
    }),

  /** `DELETE /api/conversations/:id/participants/:participantId` — take one member out. */
  removeParticipant: (id: string, participantId: string) =>
    apiClient<ConversationMembership>(`/conversations/${id}/participants/${participantId}`, {
      method: "DELETE",
    }),

  /** `POST /api/conversations/:id/messages` — say something, and get the room back. A field left undefined is not sent. */
  send: ({ conversationId, ...body }: SendArgs) =>
    apiClient<SendResult>(`/conversations/${conversationId}/messages`, { method: "POST", body: JSON.stringify(body) }),

  /**
   * Mint a ticket, then stream the bytes to the capability URL it names — two
   * calls because the second carries no credential (ISS-1146). `operationId` is minted once per
   * file and sent again on a retry, so a lost answer is replayed rather than stored a second time.
   */
  upload: async (
    id: string,
    file: File,
    operationId: string,
  ): Promise<ConversationAttachment> => {
    const ticket = await apiClient<UploadTicket>(`/conversations/${id}/attachments`, {
      method: "POST",
      // A browser naming no type gets a refusal that names one, not a schema error.
      body: JSON.stringify({
        name: file.name,
        mime: conversationTypeOfFile(file.name, file.type) || "application/octet-stream",
        operationId,
      }),
    });
    return apiPutBytes<ConversationAttachment>(`/uploads/${ticket.uploadId}`, file);
  },

  /** `POST /api/conversations/:id/stop` — end the turn this room is answering. */
  stop: (id: string) =>
    apiClient<{ conversationId: string; stopped: number }>(`/conversations/${id}/stop`, {
      method: "POST",
    }),

  /** `GET /api/conversations/agent-mode` — could a new room here be opened in Agent mode? */
  agentMode: (projectId: string) =>
    apiClient<AgentModeOffer>(`/conversations/agent-mode?projectId=${projectId}`),

  /** `PATCH /api/conversations/:id` — rename. */
  rename: (id: string, title: string | null) =>
    apiClient<ConversationListItem>(`/conversations/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ title }),
    }),

  /** `PATCH /api/conversations/:id` — file it away, or bring it back. */
  setArchived: (id: string, archived: boolean) =>
    apiClient<ConversationListItem>(`/conversations/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ archived }),
    }),

  /** `GET /api/conversations/:id/proposals` — the writes this room's turns hold for a person's agreement. */
  proposals: (id: string) =>
    apiClient<{ proposals: ChatProposalView[] }>(`/conversations/${id}/proposals`),

  /** `POST /api/conversations/:id/proposals/:pid/agree` — record it, as the person it waits on. */
  agreeProposal: (id: string, proposalId: string) =>
    apiClient<{ proposal: ChatProposalView }>(`/conversations/${id}/proposals/${proposalId}/agree`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  /** `POST /api/conversations/:id/decision-outcomes` — a card pressed under a reply; core answers with the item read back. */
  decisionOutcome: (id: string, outcome: DecisionOutcomeRequest) =>
    apiClient<{ content: string }>(`/conversations/${id}/decision-outcomes`, {
      method: "POST",
      body: JSON.stringify(outcome),
    }),

  /** `POST /api/conversations/:id/proposals/:pid/decline` — write nothing, and say so. */
  declineProposal: (id: string, proposalId: string) =>
    apiClient<{ proposal: ChatProposalView }>(`/conversations/${id}/proposals/${proposalId}/decline`, {
      method: "POST",
    }),

  /** `DELETE /api/conversations/:id`. */
  remove: (id: string) => apiClient<void>(`/conversations/${id}`, { method: "DELETE" }),
};
