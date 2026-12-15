import type { ChannelCommonIssueWrite, ChannelMemberView, ChannelMemberWrite, ChannelSummaryView, ChannelView } from "@forge/contracts/support-channel";
import { apiClient } from "@/lib/api/client";

/** A project's bound channels and one channel's record (REQ-75 r6 BC-30). */
export const channelsApi = {
  list: (projectId: string) => apiClient<{ channels: ChannelSummaryView[] }>(`/projects/${projectId}/support/channels`),
  one: (projectId: string, rid: string) =>
    apiClient<{ channel: ChannelView }>(`/projects/${projectId}/support/channels/${encodeURIComponent(rid)}`),
  /** A person's correction: written confirmed (BC-33). */
  confirmMember: (projectId: string, rid: string, username: string, write: ChannelMemberWrite) =>
    apiClient<{ member: ChannelMemberView }>(
      `/projects/${projectId}/support/channels/${encodeURIComponent(rid)}/members/${encodeURIComponent(username)}`,
      { method: "PUT", body: JSON.stringify(write) },
    ),
  /** A rule a person adds on the channel's page. */
  addRule: (projectId: string, rid: string, text: string) =>
    apiClient<{ rule: { id: string; text: string } }>(`/projects/${projectId}/support/channels/${encodeURIComponent(rid)}/rules`, {
      method: "POST",
      body: JSON.stringify({ text }),
    }),
  /** A person removes an entry of the record: a rule, or a decision or wait of its notebook (ISS-1834). */
  removeRule: (projectId: string, rid: string, ruleId: string) =>
    apiClient<unknown>(`/projects/${projectId}/support/channels/${encodeURIComponent(rid)}/rules/${encodeURIComponent(ruleId)}`, {
      method: "DELETE",
    }),
  /** A common issue a person adds on the channel's page (ISS-1184): a question and its one answer. */
  addCommonIssue: (projectId: string, rid: string, write: ChannelCommonIssueWrite) =>
    apiClient<{ commonIssue: { id: string; question: string; answer: string } }>(
      `/projects/${projectId}/support/channels/${encodeURIComponent(rid)}/common-issues`,
      { method: "POST", body: JSON.stringify(write) },
    ),
};
