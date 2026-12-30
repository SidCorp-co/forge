// Ask for host root on one machine (REQ-126 BC-26): one reason, one button. The request waits for a
// holder of servers.approve and ends within the hour; a machine that is not the project's, or a project
// with no machine, is refused by core by name and the refusal is shown as it came.

import { SERVER_ACCESS_LIMITS } from "@forge/contracts/servers";
import { useState } from "react";
import { Banner, Button, Field, Input, PageTitle, Textarea } from "@/design";
import { formatApiError } from "@/lib/api/error";
import { useCopy } from "@/lib/i18n/interface-language";
import { Link } from "@/lib/navigation/router";
import { useAskRoot } from "../hooks";

export function RootRequestScreen({ projectId, slug, server }: { projectId: string; slug: string; server: string }) {
  const t = useCopy();
  const [reason, setReason] = useState("");
  const [service, setService] = useState("");
  const ask = useAskRoot(projectId, server);
  const sent = ask.isSuccess;
  return (
    <div className="grid min-h-full content-start gap-4 bg-app" data-testid="root-request">
      <PageTitle>{t("servers.root.title")}</PageTitle>
      <div className="px-5 text-13 max-md:px-3">
        <Link href={`/projects/${slug}/servers/${encodeURIComponent(server)}`} className="text-link">
          {server}
        </Link>
      </div>
      <form
        className="grid max-w-xl gap-4 px-5 pb-6 max-md:px-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (reason.trim() && !ask.isPending) ask.mutate({ reason: reason.trim(), ...(service.trim() ? { service: service.trim() } : {}) });
        }}
      >
        <Field label={t("servers.root.service")}>
          <Input value={service} maxLength={64} onChange={(e) => setService(e.target.value)} disabled={sent} />
        </Field>
        <Field label={t("servers.root.reason")} required>
          <Textarea rows={3} value={reason} maxLength={SERVER_ACCESS_LIMITS.reason} onChange={(e) => setReason(e.target.value)} disabled={sent} />
        </Field>
        {ask.isError ? <Banner tone="danger">{formatApiError(ask.error)}</Banner> : null}
        {sent ? <Banner tone="success">{t("servers.root.sent")}</Banner> : null}
        <div className="flex gap-2">
          {sent ? (
            <Button type="button" variant="ghost" onClick={() => { ask.reset(); setReason(""); setService(""); }}>
              {t("servers.root.again")}
            </Button>
          ) : (
            <Button type="submit" disabled={!reason.trim() || ask.isPending}>
              {t("servers.root.send")}
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
