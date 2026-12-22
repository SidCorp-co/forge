
// Project settings → Integrations: one flush table of what this project is connected to — the
// declared repository first, then one row per binding of every provider core presents, then the
// providers it could connect. Each row opens the provider's drawer (create / Test / Rotate /
// Disconnect + delivery log); connecting the repository is its provider row's act alone. Core health (runners, database, MCP mount) is not listed: nothing
// here can connect it, and the screens that own it already show it.

import { Link } from "@/lib/navigation/router";
import { useMemo, useState } from "react";
import {
  Button,
  ErrorState,
  Icon,
  type IconName,
  PageSection,
  PageSectionHeader,
  PageSectionTitle,
  Skeleton,
  TBody,
  TD,
  TH,
  THead,
  TR,
  Table,
} from "@/design";
import { formatApiError } from "@/lib/api/error";
import { useCopy, useInterfaceLanguage, useTimeFormat } from "@/lib/i18n/interface-language";
import type { Copy } from "@/lib/i18n/product-copy";
import { said, saysKey } from "@/lib/i18n/said";
import { useIntegrationsList, useIntegrationsStatus } from "../hooks";
import { cardProvider, deriveDirectoryStatus, isProviderCard } from "../derive";
import { connectionTargetFor, connectionTargetKeyFor, providerIcon, providerLabel } from "../providers/registry";
import type { BindingSummary, StatusCard } from "../types";
import { ConnectionDetailDrawer } from "./connection-detail-drawer";
import { McpServers } from "./mcp-servers-panel";
import { StatusPill } from "./status-pill";

const ROLE_WORDS = new Set(["Service", "Source", "Deploy"]);

function isRepositoryCard(card: Pick<StatusCard, "key">): boolean {
  return card.key === "repository" || card.key.endsWith(":repository");
}

function metaText(card: StatusCard, key: string): string | null {
  const value = card.meta?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** The provider's own name on a card, without the binding parenthetical core appends. */
function providerName(card: StatusCard): string {
  return card.label.replace(/\s*\(.*\)$/, "");
}

/** What tells this binding apart, as core named it; a bare role word tells nothing and is not shown. */
function bindingName(card: StatusCard): string | null {
  const name = metaText(card, "name");
  return name && !ROLE_WORDS.has(name) ? name : null;
}

/** Core's sentence on the binding's health in the reader's words, then when it last synced. */
function healthText(card: StatusCard, words: RowWords): string | null {
  if (!card.configured && !isRepositoryCard(card)) return null;
  // the status pill already reads Disabled: the detail would say it again
  const detail = saysKey(card.says.detail, "integrations.detail.disabled") ? null : said(card.says.detail, words.language);
  const synced = words.relative(card.lastSyncAt);
  return detail && synced ? `${detail} · ${synced}` : (detail ?? synced);
}

interface RowWords {
  t: Copy;
  language: string;
  relative: (iso: string | null | undefined) => string;
}

interface Row {
  card: StatusCard;
  icon: IconName;
  name: string;
  sub: string | null;
  target: string | null;
  targetHref: string | null;
  targetKey?: string | null;
  health: string | null;
}

function rowsOf(cards: StatusCard[], bindings: Map<string, BindingSummary>, words: RowWords): Row[] {
  const repository = cards.filter(isRepositoryCard);
  const providers = cards.filter((c) => !isRepositoryCard(c));
  const connected = providers.filter((c) => c.configured);
  const open = providers.filter((c) => !c.configured);
  return [
    ...repository.map((card): Row => {
      const provider = metaText(card, "provider");
      const remoteUrl = metaText(card, "remoteUrl");
      return {
        card,
        icon: "branch",
        name: words.t("integrations.github.repository"),
        sub: provider ? providerLabel(provider, words.language) : null,
        target: metaText(card, "repository"),
        targetHref: remoteUrl?.startsWith("https://") ? remoteUrl : null,
        health: healthText(card, words),
      };
    }),
    ...[...connected, ...open].map((card) => {
      const provider = cardProvider(card.key);
      const bindingId = metaText(card, "bindingId");
      const binding = bindingId ? bindings.get(bindingId) : undefined;
      return {
        card,
        icon: providerIcon(provider),
        name: providerName(card),
        sub: bindingName(card),
        target: binding ? connectionTargetFor(provider, binding.config) : null,
        targetKey: binding ? connectionTargetKeyFor(provider, binding.config) : null,
        targetHref: null,
        health: healthText(card, words),
      };
    }),
  ];
}

/** The anchor a row is reached by: the repository row links to the provider row that connects it. */
function rowAnchor(card: Pick<StatusCard, "key">): string {
  return `integration-${card.key.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

/** The provider row that owns connecting the declared repository, where core names one. */
function connectOwner(cards: StatusCard[]): StatusCard | null {
  const repository = cards.find(isRepositoryCard);
  const provider = repository && deriveDirectoryStatus(repository) !== "connected" ? metaText(repository, "connectProvider") : null;
  return provider ? (cards.find((c) => !isRepositoryCard(c) && cardProvider(c.key) === provider) ?? null) : null;
}

/**
 * The repository row reads its state and never connects anything itself: where a provider row owns
 * the connect act, it links there (one act, one place), and focuses that row's own button.
 */
function RepositoryAction({
  card,
  canEdit,
  owner,
}: {
  card: StatusCard;
  canEdit: boolean;
  owner: StatusCard | null;
}) {
  const t = useCopy();
  const remote = metaText(card, "remoteUrl");
  if (deriveDirectoryStatus(card) === "connected") {
    return remote?.startsWith("https://") ? (
      <a
        href={remote}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 text-13 font-semibold text-accent-text hover:underline"
      >
        {t("integrations.panel.openRepo")}
        <Icon name="arrowRight" size={13} />
      </a>
    ) : null;
  }
  if (!canEdit) return null;
  if (owner) {
    const provider = providerName(owner);
    const anchor = rowAnchor(owner);
    return (
      <a
        href={`#${anchor}`}
        aria-label={t("integrations.repository.connectOn.label", {
          provider,
          repository: metaText(card, "repository") ?? t("integrations.repository.theRepository"),
        })}
        onClick={(e) => {
          const row = document.getElementById(anchor);
          if (!row) return;
          e.preventDefault();
          row.scrollIntoView?.({ block: "center" });
          row.querySelector<HTMLButtonElement>("button")?.focus();
        }}
        className="inline-flex items-center gap-1 text-13 font-semibold text-accent-text hover:underline"
      >
        {t("integrations.repository.connectOn", { provider })}
        <Icon name="arrowDown" size={13} />
      </a>
    );
  }
  return (
    <Link href="?tab=delivery#repository" className="text-13 font-semibold text-accent-text hover:underline">
      {t("integrations.panel.setRepo")}
    </Link>
  );
}

/** A provider row's act: manage what is configured; connect what is not, the repository where this row owns it. */
function ProviderAction({
  card,
  label,
  canEdit,
  ownsRepositoryConnect,
  onOpen,
}: {
  card: StatusCard;
  label: string;
  canEdit: boolean;
  ownsRepositoryConnect: boolean;
  onOpen: (card: StatusCard) => void;
}) {
  const t = useCopy();
  if (!isProviderCard(card.key)) return null;
  if (card.configured) {
    return (
      <Button variant="ghost" size="sm" aria-label={t("integrations.panel.manageLabel", { name: label })} onClick={() => onOpen(card)}>
        {t("integrations.panel.manage")}
      </Button>
    );
  }
  if (!canEdit) return null;
  return ownsRepositoryConnect ? (
    <Button variant="primary" size="sm" aria-label={t("integrations.panel.connectRepositoryLabel", { provider: label })} onClick={() => onOpen(card)}>
      {t("integrations.panel.connectRepository")}
    </Button>
  ) : (
    <Button variant="secondary" size="sm" aria-label={t("integrations.mcp.connect", { provider: label })} onClick={() => onOpen(card)}>
      {t("integrations.panel.connect")}
    </Button>
  );
}

/**
 * A path that breaks only at its slashes: each segment is one atomic piece, so `SidCorp-co` never
 * splits at its hyphen or mid-word, and a segment wider than the cell alone wraps inside itself.
 */
function SlashBreaks({ text }: { text: string }) {
  // each segment keyed by the path up to and including it: unique, and stable for one path
  const parts = text.split(/(?<=\/)/).map((part, i, all) => ({ part, upTo: all.slice(0, i + 1).join("") }));
  return (
    <>
      {parts.map(({ part, upTo }) => (
        <span key={upTo} className="inline-block max-w-full wrap-break-word">
          {part}
          {upTo !== text && <wbr />}
        </span>
      ))}
    </>
  );
}

function IntegrationItem({
  row,
  canEdit,
  onOpen,
  owner,
}: {
  row: Row;
  canEdit: boolean;
  onOpen: (card: StatusCard) => void;
  /** The provider row that connects the declared repository, where one does. */
  owner: StatusCard | null;
}) {
  const { card } = row;
  const label = row.sub ? `${row.name} ${row.sub}` : row.name;
  const target = row.target ? (
    row.targetHref ? (
      <a href={row.targetHref} target="_blank" rel="noreferrer" className="font-mono text-muted hover:underline">
        <SlashBreaks text={row.target} />
      </a>
    ) : (
      <span className={row.targetKey ? "text-muted" : "font-mono text-muted"} title={row.targetKey ?? undefined}>
        <SlashBreaks text={row.target} />
      </span>
    )
  ) : null;
  const ownsRepositoryConnect = owner !== null && owner.key === card.key;
  const tourConnect = isRepositoryCard(card) ? owner === null : ownsRepositoryConnect;
  return (
    <TR id={rowAnchor(card)}>
      <TD className="align-top">
        <span className="flex min-w-0 items-start gap-2">
          <Icon name={row.icon} size={16} className="mt-0.5 shrink-0 text-muted" />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="fg-label text-fg">
              {row.name}
              {row.sub && <span className="font-normal text-muted"> · {row.sub}</span>}
            </span>
            <span className="@3xl/integrations:hidden">
              <StatusPill card={card} />
            </span>
            {target && <span className="min-w-0 @3xl/integrations:hidden">{target}</span>}
            {row.health && <span className="text-subtle @3xl/integrations:hidden">{row.health}</span>}
          </span>
        </span>
      </TD>
      <TD className="hidden align-top @3xl/integrations:table-cell">
        <StatusPill card={card} />
      </TD>
      <TD className="hidden align-top @3xl/integrations:table-cell">{target}</TD>
      <TD className="hidden max-w-prose align-top text-muted @3xl/integrations:table-cell">{row.health}</TD>
      <TD className="text-right align-top whitespace-nowrap" data-tour={tourConnect ? "int-connect" : undefined}>
        {isRepositoryCard(card) ? (
          <RepositoryAction card={card} canEdit={canEdit} owner={owner} />
        ) : (
          <ProviderAction card={card} label={label} canEdit={canEdit} ownsRepositoryConnect={ownsRepositoryConnect} onOpen={onOpen} />
        )}
      </TD>
    </TR>
  );
}

/**
 * Full integrations management for ONE project: the flush table (a row's action opens the provider
 * drawer) and the Agent MCP servers preview. Used by project settings → Integrations.
 */
export function ProjectIntegrations({
  projectId,
  canEdit = true,
}: {
  projectId: string;
  canEdit?: boolean;
}) {
  const status = useIntegrationsStatus(projectId);
  const list = useIntegrationsList(projectId);
  const [selectedCard, setSelectedCard] = useState<StatusCard | null>(null);
  const t = useCopy();
  const language = useInterfaceLanguage();
  const time = useTimeFormat();
  const cards = useMemo(() => status.data?.cards ?? [], [status.data]);
  const bindings = useMemo(
    () => new Map((list.data?.items ?? []).map((b) => [b.id, b])),
    [list.data],
  );
  const rows = useMemo(
    () => rowsOf(cards, bindings, { t, language, relative: (iso) => time.relative(iso) }),
    [cards, bindings, t, language, time],
  );
  const owner = useMemo(() => connectOwner(cards), [cards]);
  const connectedCount = rows.filter((r) => deriveDirectoryStatus(r.card) === "connected").length;

  const connectProvider = (provider: string) => {
    const card = cards.find((c) => !isRepositoryCard(c) && cardProvider(c.key) === provider);
    if (card) setSelectedCard(card);
  };

  return (
    <div className="flex flex-col gap-10">
      <PageSection>
        <PageSectionHeader className="border-b-0 pt-0">
          <span className="flex items-baseline gap-3">
            <PageSectionTitle className="text-accent-text!">{t("integrations.title")}</PageSectionTitle>
            {status.data && (
              <span className="fg-body-sm text-subtle">
                {t("integrations.panel.connectedOf", { n: connectedCount, total: rows.length })}
              </span>
            )}
          </span>
          <Button variant="ghost" size="sm" icon="rerun" onClick={() => void status.refetch()}>
            {t("integrations.panel.refresh")}
          </Button>
        </PageSectionHeader>
        {status.isLoading ? (
          <div className="flex flex-col gap-2">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-11 w-full" />
            ))}
          </div>
        ) : status.isError ? (
          <ErrorState message={formatApiError(status.error)} onRetry={() => void status.refetch()} />
        ) : (
          // the columns follow the width the table is given, not the screen's: beside a settings rail at
          // 1024px it has about 550px, where the five columns clipped the act and crushed the target
          <div className="@container/integrations" data-testid="integrations-table">
            <Table aria-label={t("integrations.title")} data-tour="int-status">
              <THead>
                <TR>
                  <TH>{t("integrations.panel.integration")}</TH>
                  <TH className="hidden @3xl/integrations:table-cell">{t("integrations.panel.status")}</TH>
                  <TH className="hidden @3xl/integrations:table-cell">{t("integrations.panel.target")}</TH>
                  <TH className="hidden @3xl/integrations:table-cell">{t("integrations.panel.health")}</TH>
                  <TH className="text-right">
                    <span className="sr-only">{t("integrations.panel.action")}</span>
                  </TH>
                </TR>
              </THead>
              <TBody>
                {rows.map((row) => (
                  <IntegrationItem
                    key={row.card.key}
                    row={row}
                    canEdit={canEdit}
                    onOpen={setSelectedCard}
                    owner={owner}
                  />
                ))}
              </TBody>
            </Table>
          </div>
        )}
      </PageSection>

      <McpServers projectId={projectId} canEdit={canEdit} onConnect={connectProvider} />

      <ConnectionDetailDrawer
        projectId={projectId}
        card={selectedCard}
        onClose={() => setSelectedCard(null)}
        canEdit={canEdit}
      />
    </div>
  );
}
