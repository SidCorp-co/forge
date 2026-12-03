// The cases' reads. A case has no live frame yet, so an open one is read again every few seconds.
import { queryOptions } from "@tanstack/react-query";
import { casesApi } from "./api";

export const caseKeys = {
  project: (projectId: string) => ["cases", projectId] as const,
  one: (caseId: string) => ["case", caseId] as const,
};

const POLL_MS = 8_000;

export const caseQueries = {
  project: (projectId: string) => queryOptions({ queryKey: caseKeys.project(projectId), queryFn: () => casesApi.ofProject(projectId), refetchInterval: POLL_MS }),
  one: (caseId: string) => queryOptions({ queryKey: caseKeys.one(caseId), queryFn: () => casesApi.one(caseId), retry: false, refetchInterval: POLL_MS }),
};
