// A project's Cases page (ISS-1536 phase 3, REQ-110): it opens on its figures, then the cases that wait
// on the owner, then the rest by state. A row opens the case alone. Internal to Forge: nothing here is
// a chat.

import type { CaseSummary } from "@forge/contracts/cases";
import { ErrorState, GroupedList, type ListGroup, type ListRowView, LoadingState, OverviewBand, PageContainer, PageTitle, StatusChip, useGroupFold } from "@/design";
import { formatApiError } from "@/lib/api/error";
import { useCopy, useTimeFormat } from "@/lib/i18n/interface-language";
import { useRouter } from "@/lib/navigation/router";
import { useProjectCases } from "../hooks";
import { caseHref } from "../links";
import { stateTone, stateWords, waitsOnOwner } from "../labels";

export function casesGroups(cases: readonly CaseSummary[], canAnswer: boolean, t: ReturnType<typeof useCopy>): ListGroup<CaseSummary>[] {
  const you = canAnswer ? cases.filter(waitsOnOwner) : [];
  const rest = cases.filter((c) => !you.includes(c));
  return [
    { id: "you", label: t("cases.group.you"), tone: "you", rows: you },
    { id: "waiting", label: t("cases.group.waiting"), tone: "blocked", rows: rest.filter((c) => c.state === "waiting") },
    { id: "open", label: t("cases.group.open"), tone: "run", rows: rest.filter((c) => c.state === "open") },
    { id: "resolved", label: t("cases.group.resolved"), tone: "done", collapsed: true, rows: rest.filter((c) => c.state === "resolved") },
  ];
}

export function CasesScreen({ projectId, slug, canAnswer }: { projectId: string; slug: string; canAnswer: boolean }) {
  const t = useCopy();
  const time = useTimeFormat();
  const router = useRouter();
  const fold = useGroupFold("web-v2:cases-fold");
  const q = useProjectCases(projectId);
  const cases = q.data ?? [];
  const groups = casesGroups(cases, canAnswer, t);
  const count = (state: string) => cases.filter((c) => c.state === state).length;
  const view = (c: CaseSummary): ListRowView => ({
    key: c.id,
    href: caseHref(slug, c.id),
    title: <span title={c.title}>{c.title}</span>,
    facts: [],
    state: <StatusChip tone={stateTone(c)} label={stateWords(c, t)} />,
    waitingOn: null,
    owner: null,
    age: { text: time.age(c.updatedAt), title: time.dateTime(c.updatedAt) },
    ...(c.state === "resolved" ? { dim: true } : {}),
  });
  return (
    <PageContainer className="flex flex-col gap-4">
      <PageTitle>{t("cases.title")}</PageTitle>
      {q.isError ? <ErrorState title={t("cases.loadFailed")} message={formatApiError(q.error)} onRetry={() => void q.refetch()} /> : null}
      {q.isPending ? <LoadingState label={t("cases.title")} /> : null}
      {q.isSuccess ? (
        <>
          <OverviewBand
            label={t("cases.band")}
            testId="cases-band"
            figures={[
              { key: "you", value: canAnswer ? cases.filter(waitsOnOwner).length : 0, label: t("cases.group.you") },
              { key: "open", value: cases.length - count("resolved"), label: t("cases.figure.open") },
              { key: "resolved", value: count("resolved"), label: t("cases.group.resolved") },
            ]}
            flow={[
              { key: "waiting", label: t("cases.group.waiting"), count: count("waiting"), tone: "blocked" },
              { key: "open", label: t("cases.group.open"), count: count("open"), tone: "run" },
              { key: "resolved", label: t("cases.group.resolved"), count: count("resolved"), tone: "done" },
            ]}
          />
          <GroupedList
            ariaLabel={t("cases.title")}
            groups={groups}
            fold={fold}
            row={view}
            selected={null}
            onPeek={(key) => router.push(caseHref(slug, key))}
            keyColumn={false}
            empty={t("cases.none")}
          />
        </>
      ) : null}
    </PageContainer>
  );
}
