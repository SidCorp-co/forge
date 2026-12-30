// The Technical view's addition to a release page (BC-9): the build, the range the release run read,
// and the migrations, contracts, dependencies and settings it ships, with what it changes behind a
// fold. Never drawn from a page that carries no technical notes (the Overview and every share).

import type { ReleasePage, ReleaseReplayShape, ReleaseReplayView } from "@forge/contracts/release-page";
import { useState } from "react";
import { Section, Table, TBody, TD, TH, THead, TR } from "@/design";
import { useCopy, useLabel } from "@/lib/i18n/interface-language";
import { DisclosureToggle, shortSha } from "./release-bits";
import { ANCHOR, GROUP_TITLE } from "./release-anchors";
import { changesSentence, WhatChanges } from "./release-changes";

function List({ title, items, testId }: { title: string; items: string[]; testId: string }) {
  const t = useCopy();
  return (
    <div data-testid={testId}>
      <h3 className="mb-1 text-12-5 font-medium text-muted">{title}</h3>
      {items.length === 0 ? (
        <p className="text-13 text-muted">{t("releases.page.technical.none")}</p>
      ) : (
        <ul className="divide-y divide-line-subtle border-y border-line-subtle">
          {items.map((i) => (
            <li key={i} className="break-all py-1.5 font-mono text-13">
              {i}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const SHAPE_FIGURES: readonly Exclude<keyof ReleaseReplayShape, "pictures">[] = [
  "replies",
  "questions",
  "questionsInShape",
  "medianLines",
  "longestLines",
];

const PICTURE_FIGURES = [
  ["screensPictured", "screens", "screensPictured"],
  ["flowsPictured", "flowsAndChoices", "flowsAndChoicesPictured"],
] as const;

function ReplayShape({ shape }: { shape: NonNullable<ReleaseReplayView["shape"]> }) {
  const t = useCopy();
  return (
    <div data-testid="page-technical-replay-shape">
      <h3 className="mb-1 text-12-5 font-medium text-muted">{t("releases.page.technical.replayShape")}</h3>
      <Table aria-label={t("releases.page.technical.replayShape")}>
        <THead>
          <TR>
            <TH />
            <TH className="text-right">{t("releases.page.technical.replayShape.before")}</TH>
            <TH className="text-right">{t("releases.page.technical.replayShape.after")}</TH>
          </TR>
        </THead>
        <TBody>
          {SHAPE_FIGURES.map((k) => (
            <TR key={k} data-figure={k}>
              <TD>{t(`releases.page.technical.replayShape.${k}`)}</TD>
              <TD className="text-right tabular-nums">{shape.before[k]}</TD>
              <TD className="text-right tabular-nums">{shape.after[k]}</TD>
            </TR>
          ))}
          {shape.before.pictures && shape.after.pictures
            ? PICTURE_FIGURES.map(([k, of, pictured]) => (
                <TR key={k} data-figure={k}>
                  <TD>{t(`releases.page.technical.replayShape.${k}`)}</TD>
                  <TD className="text-right tabular-nums">{`${shape.before.pictures?.[pictured]}/${shape.before.pictures?.[of]}`}</TD>
                  <TD className="text-right tabular-nums">{`${shape.after.pictures?.[pictured]}/${shape.after.pictures?.[of]}`}</TD>
                </TR>
              ))
            : null}
        </TBody>
      </Table>
    </div>
  );
}

/** How the release's going out was proved, and where it runs: the deploy check its run recorded. */
function DeployCheck({ page }: { page: ReleasePage }) {
  const t = useCopy();
  const { check, provider } = page.header.verified;
  const where = page.header.environment?.url ?? null;
  if (check === null && !where) return null;
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-0.5 text-13 text-muted">
      {check !== null ? (
        <span data-testid="release-verified-by">
          {t("releases.verifiedBy")}: {t(`releases.verifiedBy.${check}`, { provider: provider ?? "" })}
        </span>
      ) : null}
      {where ? (
        <a className="text-link hover:underline" href={where} target="_blank" rel="noreferrer" data-testid="release-address">
          {where.replace(/^https?:\/\//, "")}
        </a>
      ) : null}
    </p>
  );
}

/** The Technical view's addition (BC-9): the build, the range, and what it ships; never drawn from a page that carries none. */
export function Technical({ page, slug }: { page: ReleasePage; slug?: string | undefined }) {
  const t = useCopy();
  const label = useLabel();
  const [open, setOpen] = useState(false);
  const tech = page.technical;
  if (!tech) return null;
  return (
    <Section id={ANCHOR.technical} title={t(GROUP_TITLE.technical)} testId="page-technical">
      <div className="grid gap-5">
        <p className="text-13 text-muted" data-testid="page-technical-range" data-read={page.shipped.state}>
          {page.header.build ? <span className="mr-2 font-mono text-fg">{shortSha(page.header.build)}</span> : null}
          {page.shipped.state === "read"
            ? t("releases.page.technical.range", { base: shortSha(page.shipped.base), head: shortSha(page.shipped.head) })
            : t("releases.page.technical.unread", { why: page.shipped.why })}
        </p>
        <DeployCheck page={page} />
        {tech.replay ? (
          <List
            title={t("releases.page.technical.replay")}
            items={[
              `${tech.replay.verdict}: ${tech.replay.reason}`,
              ...tech.replay.findings.map((f) => `${f.thread}: ${f.rule}`),
            ]}
            testId="page-technical-replay"
          />
        ) : null}
        {tech.replay?.shape ? <ReplayShape shape={tech.replay.shape} /> : null}
        <List title={t("releases.page.technical.migrations")} items={tech.migrations} testId="page-technical-migrations" />
        <List title={t("releases.page.technical.contracts")} items={tech.contracts} testId="page-technical-contracts" />
        <List title={t("releases.page.technical.dependencies")} items={tech.dependencies} testId="page-technical-dependencies" />
        <List title={t("releases.page.technical.settings")} items={tech.settings} testId="page-technical-settings" />
        {/* gate issues outside the roster the range could not be placed against, named, never assumed absent (ISS-962) */}
        {page.shipped.state === "read" && page.shipped.unchecked?.length ? (
          <List
            title={t("releases.page.technical.unchecked")}
            items={page.shipped.unchecked.map((u) => `${u.issueKey}: ${u.why}`)}
            testId="page-technical-unchecked"
          />
        ) : null}
        <div data-testid="release-technical">
          <DisclosureToggle open={open} onToggle={() => setOpen((o) => !o)} className="text-13" testId="release-technical-toggle">
            {t("releases.page.technical.changes")}
          </DisclosureToggle>
          <span className="ml-2 text-13 text-muted">{changesSentence(tech.changes, t, label)}</span>
          {open ? (
            <div className="mt-3">
              <WhatChanges changes={tech.changes} headed={false} {...(slug ? { slug } : {})} />
            </div>
          ) : null}
        </div>
      </div>
    </Section>
  );
}
