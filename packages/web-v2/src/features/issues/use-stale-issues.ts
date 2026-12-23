import { useQuery } from "@tanstack/react-query";
import { readOf } from "@/lib/api/query-kit";
import { issuesApi } from "./api";
import { issueKeys } from "./queries";

/** Since when each issue silent 24 hours or more was, by key; `since` is null until it is read. */
export function useStaleIssues(projectId: string) {
  const query = useQuery(readOf([...issueKeys.standingAll, projectId, "stale"], () => issuesApi.stale(projectId), 60_000));
  const owners = query.data?.items.filter((s) => s.stage === "owner");
  return { query, since: owners ? new Map(owners.map((s) => [s.key, s.lastActivityAt])) : null };
}
