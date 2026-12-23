// The default-approval switch (REQ-126 BC-26): a holder of servers.approve lets one member's named
// write on prod run without waiting, until a date, on one service of a machine or on every machine. One
// line per standing grant, one row to add; a refusal of core is shown as it came.

import { SERVER_WRITE_ACTIONS } from "@forge/contracts/servers";
import { useState } from "react";
import { Banner, Button, Field, NativeSelect, RowItem, RowList, ToneBadge } from "@/design";
import { ApiError } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import { useCopy } from "@/lib/i18n/interface-language";
import { useAutoGrants, useGrantAuto, useRevokeAuto, useServerMembers, useServers } from "../hooks";

const DAYS = [1, 7, 30, 90] as const;
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

export function DefaultApproval({ projectId }: { projectId: string }) {
  const t = useCopy();
  const grants = useAutoGrants(projectId);
  const members = useServerMembers(projectId);
  const servers = useServers(projectId);
  const grant = useGrantAuto(projectId);
  const revoke = useRevokeAuto(projectId);
  const [who, setWho] = useState("");
  const [action, setAction] = useState<string>(SERVER_WRITE_ACTIONS[0]);
  const [where, setWhere] = useState("");
  const [days, setDays] = useState<string>("7");
  const people = new Map((members.data ?? []).map((m) => [m.userId, m.displayName ?? m.email]));
  // one choice per service of this project on a prod machine; none chosen is every machine of the cell
  const places = (servers.data?.servers ?? [])
    .filter((s) => s.environment === "prod")
    .flatMap((s) => s.services.filter((v) => v.projectId === projectId).map((v) => ({ value: v.id, label: `${s.name} · ${v.name}`, server: s.name, service: v.name })));
  const place = places.find((p) => p.value === where);
  const error = grant.error ?? revoke.error;
  // core refuses a write to anyone but an approver; the form then gives way to one short line, the
  // refusal's own words kept for a hover
  const denied = error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_FORBIDDEN";
  const live = (grants.data?.grants ?? []).some((g) => g.grantee.id === who && g.action === action && (!g.server || (g.server === place?.server && g.service === place.service)));
  return (
    <section className="grid grid-cols-1 gap-3 px-5 pb-6 max-md:px-3" data-testid="auto-grants" aria-label={t("servers.auto.title")}>
      <h2 className="text-14 font-medium">{t("servers.auto.title")}</h2>
      {(grants.data?.grants ?? []).length === 0 ? (
        <p className="text-13 text-subtle">{t("servers.auto.empty")}</p>
      ) : (
        <RowList label={t("servers.auto.title")}>
          {(grants.data?.grants ?? []).map((g) => (
            <RowItem
              key={g.id}
              title={g.grantee.name}
              facts={[g.action, g.server ? null : t("servers.auto.scope", { env: g.environment }), t("servers.auto.runs"), t("servers.auto.until", { date: day(g.expiresAt) })].filter((f) => f !== null)}
              // a named place wraps on a line of its own: at phone width a cut fact would hide which service it is
              note={g.server ? t("servers.auto.scopeOne", { env: g.environment, server: g.server, service: g.service ?? "" }) : undefined}
              trailing={
                denied ? null : (
                  <Button type="button" variant="ghost" disabled={revoke.isPending} onClick={() => revoke.mutate(g.id)}>
                    {t("servers.auto.revoke")}
                  </Button>
                )
              }
              testId="auto-grant-row"
            />
          ))}
        </RowList>
      )}
      {denied ? null : (
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!who || grant.isPending) return;
          grant.mutate({
            environment: "prod",
            action: action as (typeof SERVER_WRITE_ACTIONS)[number],
            granteeId: who,
            expiresAt: new Date(Date.now() + Number(days) * 86_400_000).toISOString(),
            ...(place ? { server: place.server, service: place.service } : {}),
          });
        }}
      >
        <Field label={t("servers.auto.who")}>
          <NativeSelect value={who} onChange={(e) => setWho(e.target.value)} aria-label={t("servers.auto.who")} options={[{ value: "", label: "" }, ...[...people].map(([value, label]) => ({ value, label }))]} />
        </Field>
        <Field label={t("servers.auto.action")}>
          <NativeSelect value={action} onChange={(e) => setAction(e.target.value)} aria-label={t("servers.auto.action")} options={SERVER_WRITE_ACTIONS.map((value) => ({ value, label: value }))} />
        </Field>
        <Field label={t("servers.auto.where")}>
          <NativeSelect value={where} onChange={(e) => setWhere(e.target.value)} aria-label={t("servers.auto.where")} options={[{ value: "", label: t("servers.auto.everywhere") }, ...places.map(({ value, label }) => ({ value, label }))]} />
        </Field>
        <Field label={t("servers.auto.days")}>
          <NativeSelect value={days} onChange={(e) => setDays(e.target.value)} aria-label={t("servers.auto.days")} options={DAYS.map((d) => ({ value: String(d), label: String(d) }))} />
        </Field>
        <Field label={t("servers.auto.cell")}>
          <span className="flex items-center gap-1.5" data-testid="auto-cells">
            <ToneBadge tone={live ? "neutral" : "you"} label={t("servers.auto.waiting")} title={t("servers.auto.waiting")} />
            <ToneBadge tone={live ? "done" : "neutral"} label={t("servers.auto.auto")} title={t("servers.auto.auto")} />
          </span>
        </Field>
        <Button type="submit" disabled={!who || grant.isPending}>
          {t("servers.auto.grant")}
        </Button>
      </form>
      )}
      {denied ? (
        <p className="text-13 text-subtle" data-testid="auto-denied" title={formatApiError(error)}>
          {t("servers.auto.denied")}
        </p>
      ) : error ? (
        <Banner tone="danger">{formatApiError(error)}</Banner>
      ) : null}
    </section>
  );
}
