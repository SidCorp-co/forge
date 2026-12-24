
import { Badge, Button, ChoiceChips, FilterChip, Icon, Input, ListToolbar, Popover, SlideOver, useMediaQuery } from "@/design";
import { useAssistantSetFilter } from "@/features/chat-dock";
import { useCopy, useLabel } from "@/lib/i18n/interface-language";
import { cn } from "@/lib/utils/cn";
import { type ReactNode, useRef, useState } from "react";
import { ATTENTION, type Attention, WAITING_ON, type WaitingOn } from "../attention-filter";
import { presetCount, type StatusPreset, type StatusSelection, statusCounts, visibleChips } from "../status-filter";
import type { IssueStatus } from "../types";

export interface ToolbarOption {
  value: string;
  label: string;
}

/** One filter the popover sets, read from and written to one URL param. */
interface ToolbarField {
  param: string;
  title: string;
  value: string;
  options: ToolbarOption[];
}

/** A multi-choice filter whose values the server reads from the standing: Waiting on, Needs attention. */
interface StandingFilter<T extends string> {
  value: readonly T[];
  onChange: (next: T[]) => void;
}

interface IssuesToolbarProps {
  waiting: StandingFilter<WaitingOn>;
  attention: StandingFilter<Attention>;
  /** The status chips: what is chosen, the search's own counts (null until it answers), and the two acts. */
  status: {
    selection: StatusSelection;
    counts: ReturnType<typeof statusCounts>;
    onPreset: (p: StatusPreset) => void;
    onToggle: (s: IssueStatus) => void;
  };
  query: string;
  onQuery: (v: string) => void;
  fields: ToolbarField[];
  /** A filter set outside the popover (the assistant's explicit statuses), shown only as a chip. */
  extraChips: { param: string; label: string; value: string }[];
  onParam: (param: string, value: string) => void;
  onClear?: () => void;
  trailing?: ReactNode;
}

const PRESETS: readonly StatusPreset[] = ["default", "unfinished", "all"];

function StatusChips({ status }: { status: IssuesToolbarProps["status"] }) {
  const t = useCopy();
  const L = useLabel();
  const { selection, counts } = status;
  return (
    <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5" role="group" aria-label={t("issues.field.status")} data-testid="issues-status-chips">
      {PRESETS.map((p) => (
        <FilterChip key={p} on={selection.preset === p} onToggle={() => status.onPreset(p)} count={counts ? presetCount(counts, p) : null} testId={`status-preset-${p}`}>
          {t(`issues.preset.${p}`)}
        </FilterChip>
      ))}
      <span aria-hidden className="mx-1 h-4 w-px flex-none bg-line" />
      {(counts ? visibleChips(counts, selection.preset === null ? selection.statuses : []) : []).map((s) => (
        <FilterChip key={s} on={selection.preset === null && selection.statuses.includes(s)} onToggle={() => status.onToggle(s)} count={counts?.by[s] ?? null} testId={`status-chip-${s}`}>
          {L("issueStatus", s)}
        </FilterChip>
      ))}
    </div>
  );
}

export function IssuesToolbar({
  waiting,
  attention,
  status,
  query,
  onQuery,
  fields,
  extraChips,
  onParam,
  onClear,
  trailing,
}: IssuesToolbarProps) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const assistantSet = useAssistantSetFilter();
  const t = useCopy();
  const phone = useMediaQuery("(max-width: 767px)");
  const active = fields.filter((f) => f.value !== "");
  const standingActive = waiting.value.length + attention.value.length;
  const filterBody = (
    <div className="flex flex-col gap-3">
      <fieldset className="m-0 border-0 p-0">
        <legend className="fg-caption mb-1.5 font-semibold text-muted">{t("issues.field.waitingOn")}</legend>
        <ChoiceChips
          label={t("issues.field.waitingOn")}
          multiple
          options={WAITING_ON.map((w) => ({ value: w, label: t(`issues.waiting.${w}`) }))}
          value={[...waiting.value]}
          onChange={(next) => waiting.onChange(WAITING_ON.filter((w) => next.includes(w)))}
        />
      </fieldset>
      <fieldset className="m-0 border-0 p-0">
        <legend className="fg-caption mb-1.5 font-semibold text-muted">{t("issues.field.attention")}</legend>
        <ChoiceChips
          label={t("issues.field.attention")}
          multiple
          options={ATTENTION.map((a) => ({ value: a, label: t(`issues.attention.${a}`) }))}
          value={[...attention.value]}
          onChange={(next) => attention.onChange(ATTENTION.filter((a) => next.includes(a)))}
        />
      </fieldset>
      {fields.map((f) => (
        <fieldset key={f.param} className="m-0 border-0 p-0">
          <legend className="fg-caption mb-1.5 font-semibold text-muted">{f.title}</legend>
          <ChoiceChips
            label={f.title}
            options={f.options.map((o) => ({ value: o.value, label: o.label }))}
            value={[f.value]}
            onChange={(next) => onParam(f.param, next[0] ?? "")}
            className="max-h-32 overflow-y-auto"
          />
        </fieldset>
      ))}
    </div>
  );
  const chips = [
    ...extraChips,
    ...waiting.value.map((w) => ({ param: `waiting:${w}`, value: w, label: `${t("issues.field.waitingOn")}: ${t(`issues.waiting.${w}`)}` })),
    ...attention.value.map((a) => ({ param: `attention:${a}`, value: a, label: t(`issues.attention.${a}`) })),
    ...active.map((f) => ({
      param: f.param,
      value: f.value,
      label: `${f.title}: ${f.options.find((o) => o.value === f.value)?.label ?? f.value}`,
    })),
  ];

  return (
    <ListToolbar testId="issues-table-toolbar">
      <Input
        icon="search"
        placeholder={t("issues.toolbar.search")}
        aria-label={t("issues.toolbar.searchLabel")}
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        className="w-full sm:w-56"
      />
      <div ref={anchorRef} className="relative">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          icon="filter"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {t("issues.toolbar.filter")}
          {active.length + standingActive > 0 && <Badge tone="accent">{active.length + standingActive}</Badge>}
        </Button>
        {phone ? (
          <SlideOver open={open} onClose={() => setOpen(false)} title={t("issues.toolbar.filterLabel")} width="100%">
            <div className="p-4" data-testid="issues-filter-sheet">{filterBody}</div>
          </SlideOver>
        ) : (
        <Popover
          open={open}
          anchor={anchorRef}
          onDismiss={() => setOpen(false)}
          placement="bottom-start"
          gap={6}
          role="dialog"
          aria-label={t("issues.toolbar.filterLabel")}
          className="w-72 overflow-y-auto rounded-md p-3"
        >
          {filterBody}
        </Popover>
        )}
      </div>
      {chips.map((c) => (
        <span
          key={c.param}
          data-testid="issues-filter-chip"
          // a filter the assistant set reads as the agent's
          className={cn(
            "inline-flex items-center gap-1 rounded-pill border px-2 py-0.5 text-13 font-semibold",
            assistantSet(c.param, c.value) ? "border-ai-9 bg-ai-bg text-ai" : "border-line bg-sunken text-fg",
          )}
        >
          {c.label}
          <button
            type="button"
            aria-label={t("issues.toolbar.removeChip", { label: c.label })}
            onClick={() => (c.param.startsWith("waiting:") ? waiting.onChange(waiting.value.filter((w) => w !== c.value)) : c.param.startsWith("attention:") ? attention.onChange(attention.value.filter((a) => a !== c.value)) : onParam(c.param, ""))}
            className="leading-none"
          >
            <Icon name="x" size={11} />
          </button>
        </span>
      ))}
      {onClear && (
        <button type="button" onClick={onClear} className="fg-body-sm font-semibold text-link hover:underline">
          {t("issues.toolbar.reset")}
        </button>
      )}
      {trailing ? <div className="ml-auto">{trailing}</div> : null}
      <StatusChips status={status} />
    </ListToolbar>
  );
}
