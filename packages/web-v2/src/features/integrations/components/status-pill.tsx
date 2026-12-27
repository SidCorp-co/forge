

import { Icon, type IconName, Tooltip } from "@/design";
import { DIRECTORY_STATUS_META, type DirectoryStatus, deriveDirectoryStatus } from "../derive";
import { useCopy, useTimeFormat } from "@/lib/i18n/interface-language";
import type { Copy } from "@/lib/i18n/product-copy";
import type { BindingRole, StatusCard } from "../types";
type Breaker = { openedAt: string; failures: number; failure: string };

/** A deploy binding reads as the project-document environment that names it, where one does. */
export function scopeLabel(role: BindingRole, t: Copy, environment?: string | null): string {
  if (role === "service") return t("integrations.role.service");
  if (role === "source") return t("integrations.role.source");
  return environment ?? t("integrations.role.deploy");
}

/** The bare icon + text + tinted pill; feed it any `{icon,label,fg,bg}` meta. */
export function Pill({ icon, label, fg, bg }: { icon: IconName; label: string; fg: string; bg: string }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-pill px-2 py-0.5 text-12 font-semibold"
      style={{ color: fg, background: bg }}
    >
      <Icon name={icon} size={13} />
      {label}
    </span>
  );
}

export function DirectoryStatusPill({ status }: { status: DirectoryStatus }) {
  const t = useCopy();
  return <Pill {...DIRECTORY_STATUS_META[status]} label={t(`integrations.status.${status}`)} />;
}

/** Why core stopped deploying through a binding, as its status card carries an open breaker. */
function BreakerPill({ breaker }: { breaker: Breaker }) {
  const t = useCopy();
  const time = useTimeFormat();
  const why = t("integrations.coolify.breakerWhy", {
    failures: breaker.failures,
    opened: time.dateTime(breaker.openedAt),
    failure: breaker.failure,
  });
  return (
    <Tooltip label={why} multiline focusable>
      <Pill {...DIRECTORY_STATUS_META.error} label={t("integrations.coolify.breakerOpen")} />
    </Tooltip>
  );
}

/** Pill for a composed status card (directory state derived from the card). */
export function StatusPill({ card }: { card: StatusCard }) {
  const breaker = card.meta?.breaker as Breaker | null | undefined;
  if (breaker) return <BreakerPill breaker={breaker} />;
  return <DirectoryStatusPill status={deriveDirectoryStatus(card)} />;
}
