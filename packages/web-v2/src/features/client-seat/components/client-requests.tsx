import type { ClientRequest, ClientRequestStatus } from "@forge/contracts/client-seat";
import { Badge, type BadgeProps } from "@/design";
import { formatDate } from "@/lib/i18n/format";
import { useCopy, useInterfaceLanguage } from "@/lib/i18n/interface-language";

const TONES: Record<ClientRequestStatus, BadgeProps["tone"]> = {
  received: "neutral",
  in_progress: "cobalt",
  testing: "amber",
  live: "green",
  answered: "green",
  declined: "neutral",
};

export function useStatusWord() {
  const t = useCopy();
  return (s: ClientRequestStatus) => t(`clientSeat.status.${s}`);
}

/** The date a request reads: the delivery record's likely one, its latest on hover. */
function When({ r }: { r: ClientRequest }) {
  const t = useCopy();
  const lang = useInterfaceLanguage();
  const day = (at: string) => formatDate(at, lang);
  if (r.status === "declined" || r.status === "answered") return null;
  if (r.status === "live") return r.liveAt ? <span className="fg-caption shrink-0">{t("clientSeat.since", { date: day(r.liveAt) })}</span> : null;
  if (!r.expectedAt) return <span className="fg-caption shrink-0">{t("clientSeat.noDate")}</span>;
  return (
    <span className="fg-caption shrink-0" title={r.latestAt ? t("clientSeat.latest", { date: day(r.latestAt) }) : undefined} data-expected={r.expectedAt}>
      {t("clientSeat.expected", { date: day(r.expectedAt) })}
    </span>
  );
}

export function ClientRequests({ requests }: { requests: ClientRequest[] }) {
  const t = useCopy();
  const word = useStatusWord();
  if (requests.length === 0) return <p className="fg-body-sm py-3">{t("clientSeat.noRequests")}</p>;
  return (
    <ul className="divide-y divide-line-divider">
      {requests.map((r) => (
        <li key={r.id} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:gap-3">
          <div className="min-w-0 flex-1">
            <p className="fg-body break-words">{r.title}</p>
            {r.answer ? <p className="fg-body-sm break-words">{r.answer}</p> : null}
          </div>
          <div className="flex items-center gap-3">
            <Badge tone={TONES[r.status]}>{word(r.status)}</Badge>
            <When r={r} />
          </div>
        </li>
      ))}
    </ul>
  );
}
