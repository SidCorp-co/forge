import type { SayCaseRequest } from "@forge/contracts/cases";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { casesApi } from "./api";
import { caseKeys, caseQueries } from "./queries";

export const useProjectCases = (projectId: string) => useQuery(caseQueries.project(projectId));
export const useCase = (caseId: string) => useQuery(caseQueries.one(caseId));

/** A say in a case: the answer replaces the case's read at once, and the project's list is read again. */
export function useSayInCase(caseId: string, projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (request: SayCaseRequest) => casesApi.say(caseId, request),
    onSuccess: (view) => qc.setQueryData(caseKeys.one(caseId), view),
    onSettled: () => qc.invalidateQueries({ queryKey: caseKeys.project(projectId) }),
  });
}
