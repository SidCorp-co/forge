import type { ClientHome, ClientRequestStatus } from "@forge/contracts/client-seat";
import { Button, ErrorState, LoadingState, PageSection, PageSectionHeader, PageSectionTitle } from "@/design";
import { formatApiError } from "@/lib/api/error";
import { formatDate } from "@/lib/i18n/format";
import { useCopy, useInterfaceLanguage } from "@/lib/i18n/interface-language";
import { useClientHome } from "../hooks";
import { ClientRequests, useStatusWord } from "./client-requests";
import { ClientWaiting } from "./client-waiting";

const COUNTED: readonly ClientRequestStatus[] = ["received", "in_progress", "testing", "live"];

function Overview({ home }: { home: ClientHome }) {
  const word = useStatusWord();
  return (
    <div className="grid grid-cols-2 gap-4 py-4 sm:grid-cols-4">
      {COUNTED.map((s) => (
        <div key={s}>
          <p className="fg-h2">{home.requests.filter((r) => r.status === s).length}</p>
          <p className="fg-caption">{word(s)}</p>
        </div>
      ))}
    </div>
  );
}

function News({ news }: { news: ClientHome["news"] }) {
  const t = useCopy();
  const lang = useInterfaceLanguage();
  if (news.length === 0) return <p className="fg-body-sm py-3">{t("clientSeat.noNews")}</p>;
  return (
    <ul className="divide-y divide-line-divider">
      {news.map((n) => (
        <li key={`${n.releasedAt}-${n.name}-${n.lines.join("|")}`} className="py-3">
          {n.releasedAt ? <p className="fg-caption">{formatDate(n.releasedAt, lang)}</p> : null}
          {n.name ? <p className="fg-body font-semibold">{n.name}</p> : null}
          {n.lines.map((line) => (
            <p key={line} className="fg-body-sm break-words">
              {line}
            </p>
          ))}
        </li>
      ))}
    </ul>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <PageSection className="mb-6">
      <PageSectionHeader>
        <PageSectionTitle>{title}</PageSectionTitle>
      </PageSectionHeader>
      {children}
    </PageSection>
  );
}

/** The client seat's page: what waits on them, their requests, what is new (REQ-123 BC-2). */
export function ClientHomePage({ slug, onSignOut }: { slug: string; onSignOut: () => void }) {
  const t = useCopy();
  const home = useClientHome(slug);
  return (
    <main className="min-h-dvh bg-surface">
      <div className="mx-auto w-full max-w-3xl px-4 pb-10">
        <header className="flex items-center justify-between gap-3 border-b border-line-divider py-3">
          <h1 className="fg-h2 min-w-0 truncate">{home.data?.project.name ?? ""}</h1>
          <Button size="sm" variant="ghost" onClick={onSignOut}>
            {t("clientSeat.signOut")}
          </Button>
        </header>
        {home.isError ? (
          <ErrorState title={t("clientSeat.failed")} message={formatApiError(home.error)} onRetry={() => void home.refetch()} />
        ) : !home.data ? (
          <LoadingState label={t("clientSeat.loading")} />
        ) : (
          <>
            <Overview home={home.data} />
            <Block title={t("clientSeat.waiting")}>
              <ClientWaiting slug={slug} waiting={home.data.waiting} />
            </Block>
            <Block title={t("clientSeat.requests")}>
              <ClientRequests requests={home.data.requests} />
            </Block>
            <Block title={t("clientSeat.news")}>
              <News news={home.data.news} />
            </Block>
          </>
        )}
      </div>
    </main>
  );
}
