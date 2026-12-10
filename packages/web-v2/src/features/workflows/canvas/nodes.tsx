
import type { NodeProvenance } from "@forge/contracts/workflow-health";
import type { TemplateNodeType } from "@forge/contracts/workflow-templates";
import { Handle, type NodeProps, Position } from "@xyflow/react";
import { Link } from "@/lib/navigation/router";
import { memo } from "react";
import { Button, PageSectionTitle, TemplateIcon, Icon, useRecordView } from "@/design";
import { HealthMark } from "../components/health-parts";
import type { StepMark } from "../design-diff";
import { type NodeHealthView, rewriteWords } from "../health";
import { useCopy, useInterfaceLanguage } from "@/lib/i18n/interface-language";
import { said } from "@/lib/i18n/said";
import type { WorkflowStep } from "../types";
import type { BandSummary } from "./model";
import { plainPurposeOf, purposeOf, titleOf } from "./model";
import { hue, tint } from "./style";
import { WireframeThumb } from "./wireframe-thumb";

export interface StepNodeData extends Record<string, unknown> {
  step: WorkflowStep;
  type: TemplateNodeType;
  lane: string | null;
  full: boolean;
  contract: boolean;
  on: boolean;
  rel: boolean;
  /** A step the page highlights (`CanvasHighlight`). */
  traced: boolean;
  hit: boolean;
  visited: boolean;
  mark: StepMark | null;
  /** The node's markers while the Health overlay is on; null draws none. */
  health: NodeHealthView | null;
  hrefOf: ((m: NodeHealthView["markers"][number]) => string | null) | null;
  /** Its provenance once the code has been observed: matched solid, planned (upcoming) dashed, observed-only in the observed style. */
  provenance: NodeProvenance | null;
}

export interface BandNodeData extends Record<string, unknown> {
  label: string;
  summary: BandSummary;
  hits: number;
  /** The steps it folds that the diff marks, while Changes is on: a proposal's changes show before the band opens. */
  changed: number;
  rel: boolean;
}

export interface BandRowData extends Record<string, unknown> {
  label: string;
  tooltip: string;
  colour: string;
  odd: boolean;
  open: boolean;
  onToggle: () => void;
}

const ends = (
  <>
    <Handle type="target" position={Position.Top} isConnectable={false} />
    <Handle type="source" position={Position.Bottom} isConnectable={false} />
  </>
);

export function TypeChip({ type }: { type: TemplateNodeType }) {
  return (
    <span className="wfc-chip" style={{ ["--tc" as string]: hue(type.colour) }}>
      <TemplateIcon icon={type.icon} size={13} />
      {type.label}
    </span>
  );
}

/** A node's markers: one dot per kind zoomed out, a chip per kind on a full card, each opening its source; then its rewrite reading. */
function NodeHealth({ h, full, hrefOf }: { h: NodeHealthView; full: boolean; hrefOf: StepNodeData["hrefOf"] }) {
  const t = useCopy();
  const language = useInterfaceLanguage();
  if (h.kinds.length === 0 && !h.rewrite) return null;
  return (
    <div className="wfc-health" data-testid="node-health">
      {h.kinds.map((k) => {
        const first = h.markers.find((m) => m.kind === k);
        const href = first && hrefOf ? hrefOf(first) : null;
        const tip = first ? `${k} · ${said(first.says.reason, language)}` : k;
        return href ? (
          <Link key={k} href={href} className="nodrag nopan" onClick={(e) => e.stopPropagation()} data-testid="node-health-link">
            <HealthMark kind={k} dot={!full} title={tip} />
          </Link>
        ) : (
          <HealthMark key={k} kind={k} dot={!full} title={tip} />
        );
      })}
      {h.rewrite ? (
        <span className="wfc-rewrite" data-due={h.rewrite === "due" || undefined} data-testid="node-rewrite">
          {rewriteWords(h.rewrite, t)}
        </span>
      ) : null}
    </div>
  );
}

function StepNode({ data }: NodeProps & { data: StepNodeData }) {
  const t = useCopy();
  const { step, type, full, contract } = data;
  const [view] = useRecordView();
  const n = step.node;
  // a card's sentence is its plain purpose; the contract sentence naming files and codes is the Developer view's (REQ-43 BC-7)
  const purpose = view === "developer" ? purposeOf(step) : plainPurposeOf(step);
  return (
    <div
      className="wfc-card"
      style={{ ["--tc" as string]: hue(type.colour) }}
      data-compact={!full}
      data-on={data.on}
      data-rel={data.rel}
      data-traced={data.traced}
      data-hit={data.hit}
      data-visited={data.visited}
      data-mark={data.mark ?? undefined}
      data-provenance={data.provenance ?? undefined}
      data-testid="workflow-node"
      data-step={step.id}
      title={full ? undefined : (purpose ?? undefined)}
    >
      {ends}
      <TypeChip type={type} />
      {contract ? (
        <span className="wfc-mono">
          {step.id}
          {data.lane ? ` · ${data.lane}` : ""}
        </span>
      ) : null}
      <PageSectionTitle className="fg-h4">{titleOf(step)}</PageSectionTitle>
      {data.health ? <NodeHealth h={data.health} full={full} hrefOf={data.hrefOf} /> : null}
      {full ? (
        <>
          {purpose ? <p>{purpose}</p> : null}
          {n?.wireframe?.svg ? <WireframeThumb attachment={n.wireframe.svg} title={titleOf(step)} /> : null}
          {n?.conditions?.length ? (
            <ul>
              {n.conditions.map((r) => (
                <li key={`${r.when}>${r.result}`}>
                  {r.when} → <b>{r.result}</b>
                </li>
              ))}
            </ul>
          ) : null}
          {n?.owner || n?.sla ? (
            <div className="wfc-badges">
              {n.owner ? (
                <span className="wfc-badge">
                  <Icon name="user" size={12} />
                  {n.owner}
                </span>
              ) : null}
              {n.sla ? (
                <span className="wfc-badge" data-tone="sla">
                  <Icon name="clock" size={12} />
                  {n.sla}
                </span>
              ) : null}
            </div>
          ) : null}
          {contract && n?.outputs?.length ? (
            <span className="wfc-mono" data-rule="true">
              {t("workflows.node.out")} {n.outputs.join(" · ")}
            </span>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function BandNode({ data }: NodeProps & { data: BandNodeData }) {
  const t = useCopy();
  const { summary } = data;
  return (
    <div className="wfc-card" data-summary="true" data-rel={data.rel} data-hit={data.hits > 0} data-mark={data.changed > 0 ? "changed" : undefined} data-testid="workflow-band">
      {ends}
      <div className="wfc-sum">
        <PageSectionTitle className="fg-h4">{data.label}</PageSectionTitle>
        <span className="wfc-count">
          {t(summary.count === 1 ? "workflows.count.step.one" : "workflows.count.step.many", { n: summary.count })}
        </span>
      </div>
      <div className="wfc-types">
        {summary.types.map(({ type, count }) => (
          <span key={type.id} style={{ ["--tc" as string]: hue(type.colour) }}>
            <TemplateIcon icon={type.icon} size={13} />
            {type.label}
            {count > 1 ? ` ×${count}` : ""}
          </span>
        ))}
      </div>
      <div className="wfc-badges">
        <span className="wfc-badge">
          <Icon name="user" size={12} />
          {summary.owners === 0 ? t("workflows.node.noOwner") : t(summary.owners === 1 ? "workflows.count.owner.one" : "workflows.count.owner.many", { n: summary.owners })}
        </span>
        {summary.deadlines > 0 ? (
          <span className="wfc-badge" data-tone="sla">
            <Icon name="clock" size={12} />
            {t(summary.deadlines === 1 ? "workflows.count.deadline.one" : "workflows.count.deadline.many", { n: summary.deadlines })}
          </span>
        ) : null}
        {data.hits > 0 ? (
          <span className="wfc-badge" data-tone="hits">
            {t("workflows.node.found", { n: data.hits })}
          </span>
        ) : null}
        {data.changed > 0 ? (
          <span className="wfc-badge" data-tone="mark" data-testid="workflow-band-changed">
            {t("workflows.node.changed", { n: data.changed })}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function BandLane({ data }: NodeProps & { data: BandRowData }) {
  const t = useCopy();
  return (
    <div className="wfc-row" style={{ background: tint(data.colour, data.odd ? 4 : 7) }}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="wfc-row-label nodrag nopan"
        aria-expanded={data.open}
        title={`${data.tooltip} — ${t(data.open ? "workflows.node.clickFold" : "workflows.node.clickOpen")}`}
        onClick={(e) => {
          e.stopPropagation();
          data.onToggle();
        }}
      >
        <Icon name="chevronRight" size={12} />
        {data.label}
      </Button>
    </div>
  );
}

export const NODE_TYPES = { step: memo(StepNode), band: memo(BandNode), bandRow: memo(BandLane) };
