
import { Link } from "@/lib/navigation/router";
import type { ReactNode } from "react";
import { Button, IconButton, Kicker, SectionTitle, useRecordView } from "@/design";
import { usePersonText } from "@/lib/use-person-text";
import type { WorkflowStep } from "../types";
import { type Canvas, type CanvasEdge, edgeText, plainPurposeOf, purposeOf, titleOf } from "./model";
import { HealthMark } from "../components/health-parts";
import { rewriteWords } from "../health";
import { useCopy, useInterfaceLanguage } from "@/lib/i18n/interface-language";
import { said } from "@/lib/i18n/said";
import { TypeChip } from "./nodes";
import type { CanvasHealth } from "./workflow-canvas";
import { WireframeThumb } from "./wireframe-thumb";

export type Selection = { step: string } | { edge: string } | null;

interface PanelProps {
  canvas: Canvas;
  selection: Selection;
  walk: { order: string[]; at: number } | null;
  /** The decision the approver can take here, when there is one to take. */
  decision: ReactNode;
  onClose: () => void;
  onWalk: (at: number) => void;
  onStep: (id: string) => void;
  onEdge: (id: string) => void;
  /** The health overlay; the selected step's markers are listed while it is on. */
  health?: CanvasHealth | null | undefined;
}

/** The selected step's markers, each with its reason, opening its source record. */
function StepHealth({ health, id }: { health: CanvasHealth; id: string }) {
  const t = useCopy();
  const language = useInterfaceLanguage();
  const h = health.nodes.get(id);
  if (!h || (h.markers.length === 0 && !h.rewrite)) return null;
  return (
    <Sec title={t("workflows.col.health")}>
      {h.rewrite ? <p className="mb-1.5 text-13 font-semibold">{rewriteWords(h.rewrite, t)}</p> : null}
      <ul className="m-0 grid list-none p-0" data-testid="panel-health">
        {h.markers.map((m) => {
          const href = health.hrefOf(m);
          return (
            <li key={`${m.kind}:${m.source.type}:${m.source.key}`} className="grid gap-1 border-t border-line-subtle py-2 first:border-t-0">
              <span className="flex items-center gap-2">
                <HealthMark kind={m.kind} title={`${m.kind} · ${m.rule}`} />
                {href ? (
                  <Link href={href} className="font-mono text-12 font-semibold text-link hover:underline">
                    {m.source.key}
                  </Link>
                ) : (
                  <span className="font-mono text-12 text-subtle">{m.source.key}</span>
                )}
              </span>
              <span className="text-13 text-muted">{said(m.says.reason, language)}</span>
            </li>
          );
        })}
      </ul>
    </Sec>
  );
}

function Sec({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mt-3.5">
      <Kicker className="mb-1.5 block">{title}</Kicker>
      {children}
    </div>
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  const person = usePersonText();
  // text an agent wrote reads as plain words in a person's view; a code or path in it is the Developer view's (REQ-43 BC-7)
  const shown = rows
    .map(([k, v]): [string, ReactNode] => [k, typeof v === "string" ? person(v) : v])
    .filter(([, v]) => v !== undefined && v !== null && v !== "");
  if (shown.length === 0) return null;
  return (
    <dl className="grid gap-y-1.5 text-13">
      {shown.map(([k, v]) => (
        <div key={k} className="flex gap-x-2.5">
          <dt className="w-27.5 flex-none text-subtle max-sm:w-22.5">{k}</dt>
          <dd className="m-0 min-w-0 flex-1 wrap-anywhere">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function List({ items, mono = false }: { items?: string[]; mono?: boolean }) {
  const person = usePersonText();
  const shown = (items ?? []).flatMap((x) => (mono ? [x] : person(x) ? [person(x) as string] : []));
  if (!shown.length) return null;
  return (
    <ul className={`m-0 grid gap-0.5 pl-4.5 text-13 ${mono ? "font-mono text-12" : ""}`}>
      {shown.map((x) => (
        <li key={x}>{x}</li>
      ))}
    </ul>
  );
}

function Close({ onClose }: { onClose: () => void }) {
  const t = useCopy();
  return <IconButton icon="x" size="sm" type="button" onClick={onClose} aria-label={t("workflows.panel.close")} />;
}

function Rules({ step }: { step: WorkflowStep }) {
  const person = usePersonText();
  const rows = step.node?.conditions?.flatMap((r) => {
    const when = person(r.when);
    const result = person(r.result);
    return when && result ? [{ when, result }] : [];
  });
  if (!rows?.length) return null;
  return (
    <ul className="m-0 grid gap-0.5 pl-4.5 text-13">
      {rows.map((r) => (
        <li key={`${r.when}>${r.result}`}>
          {r.when} → <b>{r.result}</b>
        </li>
      ))}
    </ul>
  );
}

/** What happens next, in the design's own words: each line out of the step and the condition it takes. */
function Next({ c, id, onStep }: { c: Canvas; id: string; onStep: (id: string) => void }) {
  const t = useCopy();
  const out = c.edges.filter((e) => e.from === id);
  if (out.length === 0) return <p className="m-0 text-14">{t("workflows.panel.flowEnds")}</p>;
  return (
    <ul className="m-0 grid gap-1 pl-4.5 text-14">
      {out.map((e) => {
        const to = c.steps.get(e.to);
        return (
          <li key={e.id}>
            {edgeText(e) ? (
              <>
                {t("workflows.panel.if")} <b>{edgeText(e)}</b> →{" "}
              </>
            ) : (
              `${t("workflows.panel.then")} → `
            )}
            <Button type="button" variant="ghost" size="sm" className="h-auto p-0 font-semibold text-link hover:bg-transparent hover:underline" onClick={() => onStep(e.to)}>
              {to ? titleOf(to) : e.to}
            </Button>
            {e.kind.direction === "return" || e.kind.line !== "solid" ? <span className="text-subtle"> ({e.kind.label.toLowerCase()})</span> : null}
          </li>
        );
      })}
    </ul>
  );
}

function Links({ c, id, onEdge }: { c: Canvas; id: string; onEdge: (id: string) => void }) {
  const t = useCopy();
  const link = (e: CanvasEdge, out: boolean) => {
    const other = c.steps.get(out ? e.to : e.from);
    return (
      <Button key={e.id} type="button" variant="secondary" size="sm" onClick={() => onEdge(e.id)} className="h-auto justify-start whitespace-normal rounded-md border-line-subtle bg-app px-2.5 py-1.5 text-left text-13 font-normal hover:border-line-strong">
        {out ? "→ " : "← "}
        {other ? titleOf(other) : out ? e.to : e.from}
        {edgeText(e) ? <span className="text-subtle"> · {edgeText(e)}</span> : null}
      </Button>
    );
  };
  const inn = c.edges.filter((e) => e.to === id);
  const out = c.edges.filter((e) => e.from === id);
  return (
    <>
      {inn.length ? (
        <Sec title={t("workflows.panel.comesFrom")}>
          <div className="grid gap-1">{inn.map((e) => link(e, false))}</div>
        </Sec>
      ) : null}
      {out.length ? (
        <Sec title={t("workflows.panel.leadsTo")}>
          <div className="grid gap-1">{out.map((e) => link(e, true))}</div>
        </Sec>
      ) : null}
    </>
  );
}

/** What the walk says a step does: its plain purpose for a person, the contract's own sentence in the Developer view. */
function WalkPurpose({ step }: { step: WorkflowStep }) {
  const [view] = useRecordView();
  const text = view === "developer" ? purposeOf(step) : plainPurposeOf(step);
  return text ? <p className="mb-2.5 text-14 leading-relaxed-1-6">{text}</p> : null;
}

function StepDetail({ c, step, onEdge }: { c: Canvas; step: WorkflowStep; onEdge: (id: string) => void }) {
  const t = useCopy();
  const [view] = useRecordView();
  const dev = view === "developer";
  const n = step.node;
  const band = c.bands.find((b) => b.steps.includes(step.id));
  const purpose = dev ? purposeOf(step) : plainPurposeOf(step);
  return (
    <>
      <SectionTitle className="fg-h3 mb-1.5 mt-1">{titleOf(step)}</SectionTitle>
      {purpose ? <p className="mb-3 text-14 text-muted">{purpose}</p> : null}
      {n?.wireframe?.svg ? <WireframeThumb attachment={n.wireframe.svg} title={titleOf(step)} /> : null}
      <Facts
        rows={[
          [t("workflows.panel.stage"), band?.label ?? c.laneOf(step.id)],
          [t("workflows.owner"), n?.owner],
          [t("workflows.deadline"), n?.sla],
          [t("workflows.panel.persona"), n?.persona ? (c.doc as { personas?: { id: string; label: string }[] }).personas?.find((p) => p.id === n.persona)?.label ?? n.persona : null],
          [t("workflows.panel.expected"), n?.expectedOutcome],
          [t("workflows.panel.trigger"), n?.trigger],
          [t("workflows.panel.validation"), n?.validation],
          [t("workflows.unit.state"), n?.variant],
          [t("workflows.panel.event"), dev && n?.event ? <span key="event" className="font-mono">{n.event}</span> : null],
          [t("workflows.panel.route"), dev && n?.route ? <span key="route" className="font-mono">{n.route}</span> : null],
          [t("workflows.panel.channel"), n?.channel],
          [t("workflows.panel.carries"), n?.payload?.join(", ")],
          [t("workflows.panel.values"), n?.values?.join(" · ")],
          [t("workflows.panel.mapsTo"), dev ? n?.mapsTo : null],
          [t("workflows.panel.doneOnce"), dev ? n?.idempotency : null],
          [
            t("workflows.panel.linksTo"),
            dev && n?.refs?.length ? (
              <span key="refs" className="font-mono">
                {n.refs.map((r) => `${r.flow}/${r.step}`).join(", ")}
              </span>
            ) : null,
          ],
          [t("workflows.panel.designId"), dev ? <span key="id" className="font-mono">{step.id}</span> : null],
        ]}
      />
      {n?.conditions?.length ? (
        <Sec title={t("workflows.tab.decisions")}>
          <Rules step={step} />
        </Sec>
      ) : null}
      {n?.tests?.length ? (
        <Sec title={t("workflows.panel.checkedAgainst")}>
          <List items={n.tests} />
        </Sec>
      ) : null}
      {n?.dataShown?.length ? (
        <Sec title={t("workflows.panel.shows")}>
          <List items={n.dataShown} />
        </Sec>
      ) : null}
      {n?.actions?.length ? (
        <Sec title={t("workflows.panel.offers")}>
          <List items={n.actions} />
        </Sec>
      ) : null}
      {n?.permissions?.length ? (
        <Sec title={t("workflows.panel.may")}>
          <List items={n.permissions} />
        </Sec>
      ) : null}
      {dev && n?.inputs?.length ? (
        <Sec title={t("workflows.panel.inputs")}>
          <List items={n.inputs} mono />
        </Sec>
      ) : null}
      {dev && n?.outputs?.length ? (
        <Sec title={t("workflows.panel.outputs")}>
          <List items={n.outputs} mono />
        </Sec>
      ) : null}
      {dev ? (
        <Sec title={t("workflows.panel.contract")}>
          <p className="m-0 whitespace-pre-wrap text-13">{step.does}</p>
        </Sec>
      ) : null}
      <Links c={c} id={step.id} onEdge={onEdge} />
    </>
  );
}

function EdgeDetail({ c, edge, onStep }: { c: Canvas; edge: CanvasEdge; onStep: (id: string) => void }) {
  const t = useCopy();
  const k = edge.contract;
  const name = (id: string) => {
    const s = c.steps.get(id);
    return s ? titleOf(s) : id;
  };
  const mapping = Object.entries(k?.mapping ?? {});
  return (
    <>
      <div className="mt-1.5 grid gap-1">
        <Button size="sm" variant="secondary" onClick={() => onStep(edge.from)}>
          {name(edge.from)}
        </Button>
        <span className="text-center text-13 text-subtle">
          {edge.kind.direction === "return" ? "↺" : "↓"} {edgeText(edge) || edge.kind.label}
        </span>
        <Button size="sm" variant="secondary" onClick={() => onStep(edge.to)}>
          {name(edge.to)}
        </Button>
      </div>
      <Facts
        rows={[
          [t("workflows.panel.kind"), edge.kind.label],
          [t("workflows.panel.reevaluates"), k?.reevaluates],
          [t("workflows.panel.condition"), k?.condition],
          [t("workflows.panel.action"), k?.action ? <span key="action" className="font-mono">{k.action}</span> : null],
          [t("workflows.panel.sends"), k?.payload?.join(", ")],
          [t("workflows.panel.over"), k?.protocol],
          [t("workflows.panel.onFailure"), k?.onFailure],
          [t("workflows.panel.idempotency"), k?.idempotency],
        ]}
      />
      <Sec title={t("workflows.panel.dataPassed")}>
        {mapping.length ? (
          <Facts rows={mapping.map(([to, from]) => [to, <span key={to} className="font-mono">← {from}</span>])} />
        ) : (
          <p className="m-0 text-13 text-subtle">{t("workflows.panel.noMapping")}</p>
        )}
      </Sec>
    </>
  );
}

export function CanvasDetail(p: PanelProps) {
  const t = useCopy();
  const { canvas: c, selection, walk } = p;
  const stepId = selection && "step" in selection ? selection.step : null;
  const step = stepId ? c.steps.get(stepId) : undefined;
  const walking = walk && walk.at < walk.order.length && step && walk.order[walk.at] === step.id;
  let body: ReactNode = null;
  if (walk && walk.at >= walk.order.length) {
    body = (
      <>
        <div className="flex items-center justify-between">
          <span className="fg-overline">{t("workflows.walk.finished")}</span>
          <Close onClose={p.onClose} />
        </div>
        <SectionTitle className="fg-h3 mb-1.5 mt-1">{t("workflows.walk.seenAll", { n: walk.order.length })}</SectionTitle>
        <p className="mb-3 text-14 text-muted">{c.doc.summary}</p>
        {p.decision}
      </>
    );
  } else if (walking && step) {
    const last = walk.at === walk.order.length - 1;
    body = (
      <>
        <div className="flex items-center justify-between">
          <span className="fg-overline">
            {t("workflows.walk.progress", { at: walk.at + 1, of: walk.order.length })}
          </span>
          <Close onClose={p.onClose} />
        </div>
        <div className="my-1.5 h-1 overflow-hidden rounded-2 bg-sunken">
          <i className="block h-full rounded-2 bg-accent" style={{ width: `${((walk.at + 1) / walk.order.length) * 100}%` }} />
        </div>
        <div className="mt-2.5">
          <TypeChip type={c.typeOf(step.id)} />
        </div>
        <SectionTitle className="fg-h3 mb-1.5 mt-1">{titleOf(step)}</SectionTitle>
        <WalkPurpose step={step} />
        {step.node?.owner ? (
          <p className="mb-2.5 text-14">
            <b>{step.node.owner}</b>
            {step.node.sla ? (
              <>
                {" "}
                · <b>{step.node.sla}</b>
              </>
            ) : null}
          </p>
        ) : null}
        {step.node?.conditions?.length ? (
          <Sec title={t("workflows.walk.howDecides")}>
            <Rules step={step} />
          </Sec>
        ) : null}
        <Sec title={t("workflows.walk.whatNext")}>
          <Next c={c} id={step.id} onStep={p.onStep} />
        </Sec>
        <div className="mt-4 flex gap-2">
          <Button className="flex-1" variant="secondary" disabled={walk.at === 0} onClick={() => p.onWalk(walk.at - 1)}>
            ‹ {t("workflows.walk.back")}
          </Button>
          <Button className="flex-1" variant="primary" onClick={() => p.onWalk(walk.at + 1)}>
            {last ? `${t("workflows.walk.finish")} ✓` : `${t("workflows.walk.next")} ›`}
          </Button>
        </div>
      </>
    );
  } else if (step) {
    body = (
      <>
        <div className="flex items-center justify-between">
          <TypeChip type={c.typeOf(step.id)} />
          <Close onClose={p.onClose} />
        </div>
        <StepDetail c={c} step={step} onEdge={p.onEdge} />
        {p.health?.on ? <StepHealth health={p.health} id={step.id} /> : null}
      </>
    );
  } else if (selection && "edge" in selection) {
    const edge = c.edges.find((e) => e.id === selection.edge);
    body = edge ? (
      <>
        <div className="flex items-center justify-between">
          <span className="fg-overline">{edge.kind.label}</span>
          <Close onClose={p.onClose} />
        </div>
        <EdgeDetail c={c} edge={edge} onStep={p.onStep} />
      </>
    ) : null;
  }
  // With nothing selected the panel is closed: the page's facts rail carries the design's summary and counts, and the canvas toolbar its walk-through
  if (!body) return null;
  return (
    <aside className="w-92.5 flex-none overflow-y-auto border-l border-line-subtle bg-surface px-4.5 pb-7 pt-4 max-lg:w-full max-lg:border-l-0 max-lg:border-t" aria-live="polite" data-testid="workflow-panel">
      {body}
    </aside>
  );
}
