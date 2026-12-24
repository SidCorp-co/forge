
// ISS-609 — One binding per project: the org-shared bot credential (server URL + bot PAT + bot user
// id) lives on the connection; the rooms this project listens on (`rids`, 1..20) are binding-tier.
// Saving any of it hot-reloads the live bot socket server-side — no core restart.

import { Badge, Button, Field, Input } from "@/design";
import { formatApiError } from "@/lib/api/error";
import { useCopy } from "@/lib/i18n/interface-language";
import { noAutofill } from "@/lib/no-autofill";
import { useMemo, useState } from "react";
import { AgentAccessControl } from "../../components/agent-access-control";
import { useIntegrationsList, useOrgConnectionLocked, useUpdateProviderIntegration } from "../../hooks";
import type { IntegrationSummary } from "../../types";
import { BindingRowActions, healthBadge, OrgLockedNote, TestOutcome, useBindingTest } from "../shared";
import { AddRocketchatForm } from "./add-form";
import type { RocketchatReadConfig } from "./config";
import { RoomsField } from "./rooms-field";
import { EditSupportRoomForm, NewSupportRoomForm } from "./support-room-form";
import { SupportRoomsTable } from "./support-rooms-table";

export function RocketchatSettings({ projectId }: { projectId: string }) {
  const list = useIntegrationsList(projectId);
  const binding = useMemo(() => (list.data?.items ?? []).find((i) => i.provider === "rocketchat"), [list.data]);
  const [newBot, setNewBot] = useState(false);
  const t = useCopy();

  if (list.isLoading) return <p className="fg-body-sm text-muted">{t("integrations.provider.loading")}</p>;
  if (!binding) {
    return (
      <div className="flex flex-col gap-6">
        {newBot ? (
          <div className="flex flex-col gap-2">
            <AddRocketchatForm projectId={projectId} />
            <div>
              <Button variant="ghost" size="sm" onClick={() => setNewBot(false)}>
                {t("integrations.support.useBot")}
              </Button>
            </div>
          </div>
        ) : (
          <NewSupportRoomForm projectId={projectId} onNewBot={() => setNewBot(true)} />
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-6 divide-y divide-line">
      <RocketchatBinding projectId={projectId} binding={binding} />
      <div className="pt-6">
        <EditSupportRoomForm projectId={projectId} binding={binding} />
      </div>
      <div className="pt-6">
        <SupportRoomsTable projectId={projectId} />
      </div>
    </div>
  );
}

function RocketchatBinding({ projectId, binding }: { projectId: string; binding: IntegrationSummary }) {
  const update = useUpdateProviderIntegration(projectId);
  const list = useIntegrationsList(projectId);
  const test = useBindingTest(projectId, () => void list.refetch());
  const orgLocked = useOrgConnectionLocked(projectId, binding.connectionId);
  const cfg = binding.config as RocketchatReadConfig;
  const savedRids = useMemo(() => cfg.rids ?? [], [cfg.rids]);
  // a support room's one group is edited with the rest of the room, in the support-room form
  const isSupportRoom = Boolean((binding.bindingConfig as { support?: unknown }).support);
  const [authToken, setAuthToken] = useState("");
  const [botUserId, setBotUserId] = useState("");
  const [showRotate, setShowRotate] = useState(false);
  const t = useCopy();
  const badge = healthBadge(binding, t, { needsReauth: t("integrations.rocket.rejected") });

  async function write(body: { config?: { rids: string[] }; secrets?: Record<string, string> }) {
    test.setError(null);
    try {
      await update.mutateAsync({ id: binding.id, body });
      return true;
    } catch (err) {
      test.setError(formatApiError(err));
      return false;
    }
  }

  async function saveCredential() {
    const secrets: Record<string, string> = {};
    if (authToken.trim()) secrets.authToken = authToken.trim();
    if (botUserId.trim()) secrets.userId = botUserId.trim();
    if (Object.keys(secrets).length === 0 || !(await write({ secrets }))) return;
    setAuthToken("");
    setBotUserId("");
    setShowRotate(false);
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="fg-body-sm font-semibold">{cfg.serverUrl ?? "Rocket.Chat"}</span>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </div>
      <TestOutcome error={test.error} result={test.result} okFallback={t("integrations.rocket.ok")} />
      {!isSupportRoom && (
        <RoomsField
          projectId={projectId}
          bindingId={binding.id}
          savedRids={savedRids}
          saving={update.isPending}
          onSave={(rids) => write({ config: { rids } })}
        />
      )}
      {showRotate && !orgLocked && (
        <RotateFields authToken={authToken} onAuthToken={setAuthToken} botUserId={botUserId} onBotUserId={setBotUserId} />
      )}
      {orgLocked && <OrgLockedNote />}
      <BindingRowActions
        projectId={projectId}
        binding={binding}
        orgLocked={orgLocked}
        rotating={showRotate}
        setRotating={setShowRotate}
        rotateLabel={t("integrations.rocket.rotate")}
        saveLabel={t("integrations.rocket.save")}
        onSave={() => void saveCredential()}
        saving={update.isPending}
        saveDisabled={!authToken.trim() && !botUserId.trim()}
        onTest={() => void test.run(binding.id)}
        testing={test.pending}
        confirmDelete={t("integrations.rocket.confirmDisconnect")}
        deleteLabel={t("integrations.rocket.disconnect")}
      />
      <AgentAccessControl
        projectId={projectId}
        binding={binding}
        canEdit={!orgLocked}
        disabledReason="integrations.access.deniedOrgShared"
      />
    </div>
  );
}

function RotateFields(p: {
  authToken: string;
  onAuthToken: (v: string) => void;
  botUserId: string;
  onBotUserId: (v: string) => void;
}) {
  const t = useCopy();
  return (
    <>
      <Field label={t("integrations.rocket.newToken")}>
        <Input
          type="password"
          autoComplete="new-password"
          placeholder={t("integrations.rocket.patPlaceholder")}
          value={p.authToken}
          onChange={(e) => p.onAuthToken(e.target.value)}
        />
      </Field>
      <Field label={t("integrations.rocket.userId")}>
        <Input {...noAutofill("rocketchat-bot-user-id")} placeholder={t("integrations.rocket.userIdPlaceholder")} value={p.botUserId} onChange={(e) => p.onBotUserId(e.target.value)} />
      </Field>
    </>
  );
}
