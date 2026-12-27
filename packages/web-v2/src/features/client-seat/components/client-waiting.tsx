import type { ClientHome, ClientQuestion, ClientTest } from "@forge/contracts/client-seat";
import { useState } from "react";
import { Button, Textarea } from "@/design";
import { formatApiError } from "@/lib/api/error";
import { useCopy } from "@/lib/i18n/interface-language";
import { useClientAnswer, useClientSettle } from "../hooks";

function Question({ slug, q }: { slug: string; q: ClientQuestion }) {
  const t = useCopy();
  const [text, setText] = useState("");
  const answer = useClientAnswer(slug);
  return (
    <li className="space-y-2 py-3">
      <p className="fg-caption break-words">{q.request}</p>
      <p className="fg-body break-words">{q.prompt}</p>
      <Textarea rows={2} aria-label={t("clientSeat.answer")} placeholder={t("clientSeat.answer")} value={text} onChange={(e) => setText(e.target.value)} />
      <Button size="sm" variant="primary" disabled={!text.trim()} loading={answer.isPending} onClick={() => answer.mutate({ id: q.id, round: q.round, text: text.trim() })}>
        {t("clientSeat.send")}
      </Button>
      {answer.error ? <p className="fg-body-sm text-danger-11" role="alert">{formatApiError(answer.error)}</p> : null}
    </li>
  );
}

function Test({ slug, item }: { slug: string; item: ClientTest }) {
  const t = useCopy();
  const [wrong, setWrong] = useState(false);
  const [note, setNote] = useState("");
  const settle = useClientSettle(slug);
  return (
    <li className="space-y-2 py-3">
      <p className="fg-caption">{t("clientSeat.test")}</p>
      <p className="fg-body break-words">{item.title}</p>
      {wrong ? (
        <>
          <Textarea rows={2} aria-label={t("clientSeat.whatIsWrong")} placeholder={t("clientSeat.whatIsWrong")} value={note} onChange={(e) => setNote(e.target.value)} />
          <Button size="sm" variant="primary" disabled={!note.trim()} loading={settle.isPending} onClick={() => settle.mutate({ id: item.id, body: { verdict: "not_yet", note: note.trim() } })}>
            {t("clientSeat.send")}
          </Button>
        </>
      ) : (
        <div className="flex gap-2">
          <Button size="sm" variant="primary" loading={settle.isPending} onClick={() => settle.mutate({ id: item.id, body: { verdict: "works" } })}>
            {t("clientSeat.works")}
          </Button>
          <Button size="sm" onClick={() => setWrong(true)}>
            {t("clientSeat.notYet")}
          </Button>
        </div>
      )}
      {settle.error ? <p className="fg-body-sm text-danger-11" role="alert">{formatApiError(settle.error)}</p> : null}
    </li>
  );
}

export function ClientWaiting({ slug, waiting }: { slug: string; waiting: ClientHome["waiting"] }) {
  const t = useCopy();
  if (waiting.questions.length + waiting.tests.length === 0) return <p className="fg-body-sm py-3">{t("clientSeat.nothingWaiting")}</p>;
  return (
    <ul className="divide-y divide-line-divider">
      {waiting.questions.map((q) => (
        <Question key={q.id} slug={slug} q={q} />
      ))}
      {waiting.tests.map((item) => (
        <Test key={item.id} slug={slug} item={item} />
      ))}
    </ul>
  );
}
