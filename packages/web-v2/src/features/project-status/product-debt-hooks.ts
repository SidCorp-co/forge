import type { ProductDebtGroupName } from "@forge/contracts/product-debt";
import { useQuery } from "@tanstack/react-query";
import { readOf } from "@/lib/api/query-kit";
import { projectStatusApi } from "./api";

const ROOT = ["project-status"] as const;

/** The items product debt counts, every group's first page. */
export const useProductDebt = (projectId: string | undefined) =>
  useQuery(readOf([...ROOT, projectId, "product-debt"], () => projectStatusApi.productDebt(projectId as string)));

/** One group's next page, read only once asked for. */
export const useProductDebtPage = (projectId: string, group: ProductDebtGroupName, offset: number | null) =>
  useQuery(
    readOf([...ROOT, projectId, "product-debt", group, offset ?? undefined], () =>
      projectStatusApi.productDebt(projectId, { group, offset: offset ?? 0 }),
    ),
  );
