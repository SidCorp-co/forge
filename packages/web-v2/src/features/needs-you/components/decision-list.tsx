
// The decisions only the viewer can make (REQ-41 BC-1, BC-2), as core's needs-me read answers them:
// each with its question, what it changes and its impact (REQ-68 BC-1), the recommended answer and
// why, and the buttons that answer it. A button
// posts its own body to the route the record's page calls, as the person who presses it (BC-9);
// nothing is decided here. Flat rows under hairlines, one heading per group; the project home and
// the chat draw the same list. `dense` (the project home) draws each as its question and its buttons
// only: the item's title is the question's tooltip, what it changes, its impact and the recommendation's
// why sit behind the question, and each answer's effect behind its button, a hover away, and what the read left out is its "more" line's hover.

import {
  capDecisions,
  type DecisionAnswer,
  NEEDS_YOU_DECISION_GROUP_LABELS,
  NEEDS_YOU_DECISION_GROUPS,
  type NeedsYouDecision,
  type NeedsYouDecisions,
  type NotDecisionItem,
} from "@forge/contracts/needs-you-decisions";
import { decisionLineOf } from "@forge/contracts/plain-decision";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@/lib/navigation/router";
import { useState } from "react";
import { Button, Icon, Textarea, Tooltip } from "@/design";
import { formatApiError } from "@/lib/api/error";
import { useCopy } from "@/lib/i18n/interface-language";
import { needsYouApi, prefillOf, pressBody, wordsAsItStands } from "../api";
import { NEEDS_YOU_ROOT } from "../hooks";
import { decisionHref } from "../routes";

/** What a press came to, for a surface that answers it: the chat posts the item read back, or why it failed (REQ-41 BC-24). */
export type DecisionSettled = { decision: NeedsYouDecision; ok: true } | { decision: NeedsYouDecision; ok: false; error: unknown };

/** A dense decision's question, what it changes, its impact and the recommendation's why, one line each, for its hover. */
const hoverOf = (d: NeedsYouDecision, t: ReturnType<typeof useCopy>): string =>
  [d.question, `${t("needsYou.decisions.changes")}: ${d.changes}`, `${t("needsYou.decisions.impact")}: ${d.impact}`, d.recommended?.why ?? d.noRecommendation].filter(Boolean).join("\n");

/** What deciding changes, its impact, and the recommended answer and why, or why there is none (REQ-68 BC-1). */
function Stakes({ d }: { d: NeedsYouDecision }) {
  const t = useCopy();
  const recommended = d.recommended ? d.answers.find((a) => a.id === d.recommended?.answerId) : undefined;
  return (
    <>
      <dl className="fg-caption flex flex-col gap-0.5 text-muted" data-testid="needs-you-decision-stakes">
        <div className="flex gap-2">
          <dt className="flex-none">{t("needsYou.decisions.changes")}</dt>
          <dd className="min-w-0 text-fg">{d.changes}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="flex-none">{t("needsYou.decisions.impact")}</dt>
          <dd className="min-w-0 text-fg">{d.impact}</dd>
        </div>
      </dl>
      {d.recommended && recommended ? (
        <p className="fg-caption text-muted" data-testid="needs-you-decision-recommended">
          {d.recommended.by === "assistant" ? (
            <>
              <span className="font-semibold text-fg">{t("needsYou.decisions.suggested")}:</span> {d.recommended.why}
            </>
          ) : (
            <>
              {/* the recommended answer is the star on its button: the line says why, never its label again (ISS-686) */}
              <span className="font-semibold text-fg">{t("needsYou.decisions.recommended")}:</span> {d.recommended.why}
            </>
          )}
        </p>
      ) : (
        <p className="fg-caption text-subtle" data-testid="needs-you-decision-no-recommendation">
          {t("needsYou.decisions.noRecommendation")}: {d.noRecommendation}
        </p>
      )}
    </>
  );
}

/**
 * What the row's link names: for a question, titled by its own prompt, the requirement it opens, by
 * the title its evidence gives, so a line saying "the requirement" reads whole beside it (ISS-680);
 * else the decision's title, else the key it opens.
 */
const itemNameOf = (d: NeedsYouDecision): string => {
  const r = d.evidence?.requirement;
  if (r && d.entity === "question" && d.opens?.kind === "requirement" && d.opens.key === r.key) return r.title;
  return d.title || (d.opens?.key ?? d.key);
};

/** The item's title leads; its key sits behind the link and in the tooltip (ui-copy-rule 10). */
function ItemTitle({ d, href }: { d: NeedsYouDecision; href: string | null }) {
  const name = itemNameOf(d);
  return (
    <p className="fg-caption text-muted">
      <Tooltip label={d.opens?.key ?? d.key} className="min-w-0 max-w-full">
        {href ? (
          <Link href={href} className="truncate text-fg underline-offset-2 hover:underline">
            {name}
          </Link>
        ) : (
          <span className="truncate text-fg">{name}</span>
        )}
      </Tooltip>
    </p>
  );
}

/**
 * A dense decision is its line, opening its item (REQ-41 BC-13): the asker's plain text, else the
 * question's own line, read as every list reads it (`decisionLineOf`, ISS-1006). The item's title and key are the
 * question's tooltip, on hover or keyboard focus, and what a screen reader hears after the question
 * (ISS-903); what it changes, its impact and the why stay the question's own hover.
 */
function DenseQuestion({ d, href }: { d: NeedsYouDecision; href: string | null }) {
  const t = useCopy();
  const key = d.opens?.key ?? d.key;
  const title = itemNameOf(d);
  const name = title === key ? key : `${title} · ${key}`;
  const said = (
    <>
      {decisionLineOf(d).line}
      <span className="sr-only"> · {name}</span>
    </>
  );
  return (
    <p className="fg-body-sm flex min-w-0 overflow-hidden text-fg" title={hoverOf(d, t)} data-testid="needs-you-decision-question" data-item={name}>
      <Tooltip label={name} focusable={!href} className="min-w-0 max-w-full">
        {href ? (
          <Link href={href} className="min-w-0 truncate underline-offset-2 hover:underline" data-testid="needs-you-decision-open">
            {said}
          </Link>
        ) : (
          <span className="min-w-0 truncate">{said}</span>
        )}
      </Tooltip>
    </p>
  );
}

/**
 * A decision's answers. Where any answer says what it does, each is a button with its effect as text
 * beside it, so a phone reads it and the label is said once (ISS-686: a card named an option four
 * times, in the question, its button, a "label: effect" line and the recommendation); else one row of
 * buttons. A row's answers are never the page's primary, the recommended one included: the page has
 * one primary and it is the page's own next act (ISS-903); the recommendation is the star.
 */
function AnswerButtons({ d, dense, pending, onPress }: { d: NeedsYouDecision; dense: boolean; pending: string | null; onPress: (a: DecisionAnswer) => void }) {
  const button = (a: DecisionAnswer) => (
    <Button
      key={a.id}
      size="sm"
      variant="secondary"
      // a long answer wraps inside the column instead of widening the page (ISS-691)
      className="h-auto min-h-8 max-w-full flex-none whitespace-normal py-1 text-left"
      icon={a.recommended ? "star" : undefined}
      data-recommended={a.recommended || undefined}
      title={a.effect ?? undefined}
      loading={pending === a.id}
      data-testid="needs-you-decision-answer"
      data-answer={a.id}
      onClick={() => onPress(a)}
    >
      {a.label}
    </Button>
  );
  if (dense || !d.answers.some((a) => a.effect)) return <div className="flex flex-wrap items-center gap-2">{d.answers.map(button)}</div>;
  return (
    <ul className="flex flex-col gap-1.5" data-testid="needs-you-decision-effects">
      {d.answers.map((a) => (
        <li key={a.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          {button(a)}
          {a.effect ? (
            <span className="fg-caption min-w-0 text-muted" data-testid="needs-you-decision-effect">
              {a.effect}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function OwedDecision({
  d,
  slug,
  dense,
  onSettled,
}: {
  d: NeedsYouDecision;
  slug: string | undefined;
  dense: boolean;
  onSettled: ((s: DecisionSettled) => void) | undefined;
}) {
  const t = useCopy();
  const qc = useQueryClient();
  const [typing, setTyping] = useState<DecisionAnswer | null>(null);
  const [typed, setTyped] = useState("");
  const press = useMutation({
    mutationFn: ({ answer, text }: { answer: DecisionAnswer; text: string | null }) =>
      needsYouApi.press(answer.path, pressBody(answer, text)),
    onSuccess: () => {
      setTyping(null);
      void qc.invalidateQueries({ queryKey: NEEDS_YOU_ROOT });
      onSettled?.({ decision: d, ok: true });
    },
    onError: (error) => onSettled?.({ decision: d, ok: false, error }),
  });
  const href = slug ? decisionHref(slug, d.opens) : null;
  const sent = press.isSuccess ? press.variables?.answer : undefined;
  return (
    <li className={dense ? "flex flex-col gap-1 py-2.5" : "flex flex-col gap-1.5 py-3"} data-testid="needs-you-decision" data-group={d.group} data-key={d.key}>
      {dense ? (
        <DenseQuestion d={d} href={href} />
      ) : (
        <>
          <ItemTitle d={d} href={href} />
          <p className="fg-body-sm whitespace-pre-wrap text-fg" data-testid="needs-you-decision-question">
            {decisionLineOf(d).text}
          </p>
        </>
      )}
      {dense ? null : <Stakes d={d} />}
      {sent ? (
        <p className="fg-caption flex items-center gap-1 text-fg" role="status">
          <Icon name="check" size={12} />
          {t("needsYou.decisions.sent", { label: sent.label })}
        </p>
      ) : typing ? (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed.trim()) press.mutate({ answer: typing, text: typed.trim() });
          }}
        >
          <label className="fg-caption text-muted" htmlFor={`decision-${d.key}-${typing.id}`}>
            {t(typing.act === "question.answer" ? "needsYou.decisions.answerLabel" : "needsYou.decisions.reasonLabel")}
          </label>
          <Textarea
            id={`decision-${d.key}-${typing.id}`}
            rows={2}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            data-testid="needs-you-decision-typed"
          />
          <div className="flex items-center gap-2">
            <Button size="sm" variant="primary" type="submit" loading={press.isPending} disabled={!typed.trim()}>
              {t("needsYou.decisions.send")}
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setTyping(null)}>
              {t("needsYou.decisions.cancel")}
            </Button>
          </div>
        </form>
      ) : (
        <AnswerButtons
          d={d}
          dense={dense}
          pending={press.isPending ? press.variables?.answer.id ?? null : null}
          onPress={(a) => {
            const asItStands = wordsAsItStands(a);
            if (!a.needsReason) press.mutate({ answer: a, text: null });
            else if (asItStands !== null) press.mutate({ answer: a, text: asItStands });
            else {
              setTyped(prefillOf(a));
              setTyping(a);
            }
          }}
        />
      )}
      {press.isError && (
        <p className="fg-caption text-danger" role="alert">
          {formatApiError(press.error)}
        </p>
      )}
    </li>
  );
}

/**
 * A row owed beside the decisions: its title opening its page, the step it waits on beside it, or in
 * a dense list behind the title's hover with why it is no decision.
 */
function OwedWork({ item, why, slug, dense }: { item: NotDecisionItem; why: string; slug?: string | undefined; dense: boolean }) {
  const href = slug ? decisionHref(slug, item.opens) : null;
  const tip = dense ? [why, item.next].filter(Boolean).join(" · ") : why;
  return (
    <li className="flex flex-wrap items-baseline gap-x-2 py-2" data-testid="needs-you-owed-item">
      {href ? (
        <Link href={href} title={tip} className="fg-body-sm font-medium text-fg hover:underline">
          {item.title}
        </Link>
      ) : (
        <span title={tip} className="fg-body-sm font-medium text-fg">
          {item.title}
        </span>
      )}
      {item.need ? (
        <span className="fg-caption w-full text-muted" data-testid="needs-you-owed-need">
          {item.need}
        </span>
      ) : null}
      {item.next && !dense ? <span className="fg-caption text-muted">{item.next}</span> : null}
    </li>
  );
}

/**
 * The decisions, one heading per group in the contract's order, and one line naming what was left out.
 * `cap` shows the first decisions in core's order (a stuck item's first, then the soonest due) and counts
 * the rest as "+n more", linked to `moreHref`, never dropping one (REQ-48 BC-11).
 */
export function DecisionList({
  read,
  slug,
  cap,
  moreHref,
  dense = false,
  listOwed = false,
  onSettled,
}: {
  read: Pick<NeedsYouDecisions, "decisions" | "total" | "notDecisions">;
  slug?: string | undefined;
  cap?: number;
  moreHref?: string;
  /** Each decision as its question and its buttons, the rest behind a hover. */
  dense?: boolean;
  /**
   * Lists the rows owed beside the decisions by name, each opening its page, where a screen's overview
   * counts them as waiting on you (ISS-1198 c3); otherwise they are one "left out" line.
   */
  listOwed?: boolean;
  /** Told when a press settles, either way. */
  onSettled?: ((s: DecisionSettled) => void) | undefined;
}) {
  const t = useCopy();
  // the rest are counted from the read's total, which holds every decision however many it carries
  const shown = cap === undefined ? read.decisions : capDecisions(read.decisions, cap).shown;
  const more = cap === undefined ? 0 : Math.max(0, read.total - shown.length);
  const groups = NEEDS_YOU_DECISION_GROUPS.map((g) => ({ g, rows: shown.filter((d) => d.group === g) }))
    .filter((x) => x.rows.length > 0);
  const owed = listOwed ? read.notDecisions.filter((n) => n.items.length > 0) : [];
  const leftOut = read.notDecisions
    .filter((n) => !owed.includes(n))
    .map((n) => t(`needsYou.decisions.reason.${n.reason}`, { n: n.count }));
  const leftOutSaid = leftOut.length > 0 ? t("needsYou.decisions.leftOut", { list: leftOut.join(", ") }) : undefined;
  // a dense list says what it left out on its "more" line's hover, where it has one (ISS-903)
  const leftOutOnMore = dense && more > 0;
  return (
    <section aria-label={t("needsYou.decisions.aria")} className="flex flex-col gap-3" data-testid="needs-you-decisions">
      {groups.length === 0 && owed.length === 0 && <p className="fg-body-sm text-muted">{t("needsYou.decisions.none")}</p>}
      {groups.map(({ g, rows }) => (
        <div key={g}>
          <h3 className="fg-caption border-b border-line pb-1 font-semibold text-fg">
            {NEEDS_YOU_DECISION_GROUP_LABELS[g]} <span className="font-normal text-muted">· {rows.length}</span>
          </h3>
          <ul className="flex flex-col divide-y divide-line-subtle">
            {rows.map((d) => (
              <OwedDecision key={d.id} d={d} slug={slug} dense={dense} onSettled={onSettled} />
            ))}
          </ul>
        </div>
      ))}
      {owed.length > 0 && (
        <div>
          <h3 className="fg-caption border-b border-line pb-1 font-semibold text-fg">{t("needsYou.decisions.owed")}</h3>
          <ul className="flex flex-col divide-y divide-line-subtle">
            {owed.flatMap((n) => {
              const why = t(`needsYou.decisions.reason.${n.reason}`, { n: n.count });
              const rows = n.items.map((item) => <OwedWork key={item.key} item={item} why={why} slug={slug} dense={dense} />);
              const past = n.count - n.items.length;
              return past > 0 ? [...rows, <li key={`${n.reason}-more`} className="fg-caption py-2 text-subtle" title={why}>{t("needsYou.decisions.capMore", { n: past })}</li>] : rows;
            })}
          </ul>
        </div>
      )}
      {more > 0 &&
        (moreHref ? (
          <Link href={moreHref} className="fg-caption text-fg underline-offset-2 hover:underline" title={leftOutOnMore ? leftOutSaid : undefined} data-testid="needs-you-more">
            {t("needsYou.decisions.capMore", { n: more })}
          </Link>
        ) : (
          <p className="fg-caption text-subtle" title={leftOutOnMore ? leftOutSaid : undefined} data-testid="needs-you-more">
            {t("needsYou.decisions.capMore", { n: more })}
          </p>
        ))}
      {cap === undefined && read.total > read.decisions.length && (
        <p className="fg-caption text-subtle">{t("needsYou.decisions.more", { shown: read.decisions.length, total: read.total })}</p>
      )}
      {leftOutSaid && !leftOutOnMore ? (
        <p className="fg-caption text-subtle" data-testid="needs-you-left-out">
          {leftOutSaid}
        </p>
      ) : null}
    </section>
  );
}
