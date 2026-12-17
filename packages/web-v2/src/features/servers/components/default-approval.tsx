// The default-approval switch (REQ-126 BC-26): a holder of servers.approve lets one member's named
// write on prod run without waiting, until a date. One line per standing grant, one row to add; a
// refusal of core is shown as it came.

import { SERVER_WRITE_ACTIONS } from "@forge/contracts/servers";
import { useState } from "react";
import { Banner, Button, Field, NativeSelect, RowItem, RowList } from "@/design";
import { formatApiError } from "@/lib/api/error";
import { useCopy } from "@/lib/i18n/interface-language";
import { useAutoGrants, useGrantAuto, useRevokeAuto, useServerMembers } from "../hooks";

const DAYS = [1, 7, 30, 90] as const;
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

export function DefaultApproval({ projectId }: { projectId: string }) {
  const t = useCopy();
  const grants = useAutoGrants(projectId);
  const members = useServerMembers(projectId);
  const grant = useGrantAuto(projectId);
  const revoke = useRevokeAuto(projectId);
  const [who, setWho] = useState("");
  const [action, setAction] = useState<string>(SERVER_WRITE_ACTIONS[0]);
  const [days, setDays] = useState<string>("7");
  const people = new Map((members.data ?? []).map((m) => [m.userId, m.displayName ?? m.email]));
  const error = grant.error ?? revoke.error;
  return (
    <section className="grid gap-3 px-5 pb-6 max-md:px-3" data-testid="auto-grants" aria-label={t("servers.auto.title")}>
      <h2 className="text-14 font-medium">{t("servers.auto.title")}</h2>
      {(grants.data?.grants ?? []).length === 0 ? (
        <p className="text-13 text-subtle">{t("servers.auto.empty")}</p>
      ) : (
        <RowList label={t("servers.auto.title")}>
          {(grants.data?.grants ?? []).map((g) => (
            <RowItem
              key={g.id}
              title={g.grantee.name}
              facts={[g.action, t("servers.auto.until", { date: day(g.expiresAt) })]}
              trailing={
                <Button type="button" variant="ghost" disabled={revoke.isPending} onClick={() => revoke.mutate(g.id)}>
                  {t("servers.auto.revoke")}
                </Button>
              }
              testId="auto-grant-row"
            />
          ))}
        </RowList>
      )}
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
          });
        }}
      >
        <Field label={t("servers.auto.who")}>
          <NativeSelect value={who} onChange={(e) => setWho(e.target.value)} aria-label={t("servers.auto.who")} options={[{ value: "", label: "" }, ...[...people].map(([value, label]) => ({ value, label }))]} />
        </Field>
        <Field label={t("servers.auto.action")}>
          <NativeSelect value={action} onChange={(e) => setAction(e.target.value)} aria-label={t("servers.auto.action")} options={SERVER_WRITE_ACTIONS.map((value) => ({ value, label: value }))} />
        </Field>
        <Field label={t("servers.auto.days")}>
          <NativeSelect value={days} onChange={(e) => setDays(e.target.value)} aria-label={t("servers.auto.days")} options={DAYS.map((d) => ({ value: String(d), label: String(d) }))} />
        </Field>
        <Button type="submit" disabled={!who || grant.isPending}>
          {t("servers.auto.grant")}
        </Button>
      </form>
      {error ? <Banner tone="danger">{formatApiError(error)}</Banner> : null}
    </section>
  );
}
