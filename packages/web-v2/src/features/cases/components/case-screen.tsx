// One case alone (ISS-1536 phase 3, REQ-110): who it waits on, the latest round with its options and
// recommendation, the answer, and the earlier rounds folded until opened. The owner's answer lands in
// the case as a say; core refuses one he may not make, by name, and the line shows it.

import { type CaseMessageView, type CaseView, overtakenEntry } from "@forge/contracts/cases";
import { useState } from "react";
import { Button, Disclosure, ErrorState, LoadingState, PageContainer, PageTitle, StatusChip, Textarea } from "@/design";
import { formatApiError } from "@/lib/api/error";
import { RefusedLine } from "@/lib/api/refusal-line";
import { useCopy, useTimeFormat } from "@/lib/i18n/interface-language";
import { Link } from "@/lib/navigation/router";
import { useCase, useSayInCase } from "../hooks";
import { casesHref } from "../links";
import { seatWords, stateTone, stateWords, waitsOnOwner } from "../labels";

function Round({ m }: { m: CaseMessageView }) {
  const t = useCopy();
  const time = useTimeFormat();
  return (
    <li className="flex flex-col gap-1 border-b border-line-subtle py-2 last:border-b-0" data-testid="case-round">
      <p className="m-0 flex items-center gap-2 text-12 text-muted">
        <span className="font-medium text-fg">{seatWords(m.by.role, t)}</span>
        <time dateTime={m.at} title={time.dateTime(m.at)}>{time.age(m.at)}</time>
      </p>
      <p className="m-0 whitespace-pre-wrap text-14 text-fg">{m.body}</p>
      {m.evidence ? (
        <p className="m-0 text-12 text-muted">
          {t("cases.evidence")}: {m.evidence}
        </p>
      ) : null}
    </li>
  );
}

function Answer({ view }: { view: CaseView }) {
  const t = useCopy();
  const say = useSayInCase(view.id, view.projectId);
  const [text, setText] = useState("");
  const [outcome, setOutcome] = useState("");
  const last = [...view.log].reverse().find((m) => m.options && m.options.length > 0);
  const recommended = last?.recommendation ?? null;
  const overtaken = waitsOnOwner(view) && overtakenEntry(view.log, (m) => m.by.role) !== undefined;
  const send = (body: string) => say.mutate({ as: "owner", body }, { onSuccess: () => setText("") });
  return (
    <section aria-label={t("cases.answer")} className="flex flex-col gap-3" data-testid="case-answer">
      {overtaken ? (
        <div>
          <Button size="sm" variant="secondary" loading={say.isPending} onClick={() => say.mutate({ as: "owner", body: t("cases.takeUp"), takeUp: true })}>
            {t("cases.takeUp")}
          </Button>
        </div>
      ) : null}
      {last?.options ? (
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
          {last.options.map((o) => {
            const mark = recommended !== null && recommended.trim().toLowerCase() === o.label.trim().toLowerCase();
            return (
              <li key={o.label} className="flex flex-col gap-0.5">
                <Button size="sm" variant={mark ? "primary" : "secondary"} loading={say.isPending} onClick={() => send(o.label)}>
                  {o.label}
                </Button>
                {mark ? <span className="text-12 text-muted">{t("cases.recommended")}</span> : null}
                {o.detail ? <span className="max-w-64 text-12 text-muted">{o.detail}</span> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) send(text.trim());
        }}
      >
        <Textarea aria-label={t("cases.answer")} rows={3} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" variant={last?.options ? "secondary" : "primary"} loading={say.isPending} disabled={!text.trim()}>
            {t("cases.send")}
          </Button>
        </div>
      </form>
      <Disclosure title={t("cases.resolve")}>
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (outcome.trim()) say.mutate({ as: "owner", body: outcome.trim(), resolve: { outcome: outcome.trim() } });
          }}
        >
          <Textarea aria-label={t("cases.outcome")} rows={2} value={outcome} onChange={(e) => setOutcome(e.target.value)} />
          <div>
            <Button type="submit" size="sm" variant="secondary" loading={say.isPending} disabled={!outcome.trim()}>
              {t("cases.resolve")}
            </Button>
          </div>
        </form>
      </Disclosure>
      <RefusedLine label={t("cases.sayFailed")} error={say.error} className="text-12 text-danger-11" />
    </section>
  );
}

export function CaseScreen({ caseId, slug, canAnswer }: { caseId: string; slug: string; canAnswer: boolean }) {
  const t = useCopy();
  const q = useCase(caseId);
  const view = q.data;
  const last = view?.log.at(-1) ?? null;
  const earlier = view ? view.log.slice(0, -1) : [];
  const mayAnswer = canAnswer && !!view && view.state !== "resolved";
  return (
    <PageContainer className="flex max-w-3xl flex-col gap-4">
      <Link href={casesHref(slug)} className="text-13 text-muted">{t("cases.back")}</Link>
      {q.isError ? <ErrorState title={t("cases.loadFailed")} message={formatApiError(q.error)} onRetry={() => void q.refetch()} /> : null}
      {q.isPending ? <LoadingState label={t("cases.title")} /> : null}
      {view ? (
        <>
          <header className="flex flex-wrap items-center gap-3">
            <PageTitle>{view.title}</PageTitle>
            <StatusChip tone={stateTone(view)} label={stateWords(view, t)} />
          </header>
          {view.state === "resolved" && view.outcome ? (
            <section aria-label={t("cases.outcome")} className="border-y border-line-subtle bg-sunken px-4 py-3" data-testid="case-outcome">
              <p className="m-0 text-12 text-muted">{t("cases.outcome")}</p>
              <p className="m-0 whitespace-pre-wrap text-14 text-fg">{view.outcome}</p>
            </section>
          ) : null}
          {last ? (
            <section aria-label={t("cases.latest")} data-testid="case-latest">
              <ul className="m-0 list-none p-0"><Round m={last} /></ul>
              {last.recommendation && waitsOnOwner(view) && !(last.options ?? []).some((o) => o.label.trim().toLowerCase() === last.recommendation?.trim().toLowerCase()) ? (
                <p className="m-0 mt-2 text-13 text-fg" data-testid="case-recommendation">
                  <span className="text-muted">{t("cases.recommended")}: </span>
                  {last.recommendation}
                </p>
              ) : null}
            </section>
          ) : null}
          {mayAnswer ? <Answer view={view} /> : null}
          {earlier.length > 0 ? (
            <Disclosure title={t("cases.earlier")} count={earlier.length} testId="case-earlier">
              <ul className="m-0 list-none p-0">
                {[...earlier].reverse().map((m) => <Round key={m.seq} m={m} />)}
              </ul>
            </Disclosure>
          ) : null}
        </>
      ) : null}
    </PageContainer>
  );
}
