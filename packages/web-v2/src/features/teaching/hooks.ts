import { useQuery } from "@tanstack/react-query";
import { readOf } from "@/lib/api/query-kit";
import { teachingApi } from "./api";

const teachingKeys = {
  all: (projectId: string) => ["teaching", projectId] as const,
  overview: (projectId: string) => [...teachingKeys.all(projectId), "overview"] as const,
  text: (projectId: string, slug: string | null) => [...teachingKeys.all(projectId), "text", slug] as const,
  edit: (projectId: string, id: string | null) => [...teachingKeys.all(projectId), "edit", id] as const,
};

export const useTeaching = (projectId: string) => useQuery(readOf(teachingKeys.overview(projectId), () => teachingApi.overview(projectId)));
export const useTaughtText = (projectId: string, slug: string | null) => useQuery(readOf(teachingKeys.text(projectId, slug), () => teachingApi.text(projectId, slug as string)));
export const useTeachingEdit = (projectId: string, id: string | null) => useQuery(readOf(teachingKeys.edit(projectId, id), () => teachingApi.edit(projectId, id as string)));
