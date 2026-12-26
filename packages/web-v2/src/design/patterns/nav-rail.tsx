
import { cn } from "@/lib/utils/cn";
import { assetPath } from "@/lib/asset";
import { Icon, type IconName } from "@/design/icons/icon";
import { Kicker } from "@/design/primitives/kicker";
import { Tooltip } from "@/design/primitives/tooltip";
import { Menu, type MenuItem } from "./menu";
import { type GroupChoice, useNavAccordion } from "./nav-rail-groups";
import { useCopy, useNavLabel } from "@/lib/i18n/interface-language";

export interface NavItem {
  key: string;
  label: string;
  icon: IconName;
  /** A count pill; falsy or 0 hides it. */
  badge?: number;
  /** What the count means, for its tooltip: "Requirements · waiting on you 3: accept r2 (2), …". */
  badgeHint?: string;
  /** A short code shown in a tinted square in place of the icon (an ecosystem's document code). */
  mark?: string;
}

/** Rows folded under one head. Closed, the head carries `badge`, or else the sum of its rows' counts. */
export interface NavItemGroup {
  key: string;
  label: string;
  icon: IconName;
  items: NavItem[];
  badge?: number;
  /** Open where the reader chose nothing in its tier yet; the group holding the current page opens on arrival. */
  defaultOpen?: boolean;
}

export type NavEntry = NavItem | NavItemGroup;

export const isNavGroup = <E extends NavEntry>(e: E): e is Extract<E, NavItemGroup> => "items" in e;

interface NavRailProps {
  /** The 88px rail of icons, each named on hover; otherwise the 280px labelled rail. Both draw the same entries. */
  compact?: boolean;
  workspaceItems: NavEntry[];
  /** The project tier, drawn above the workspace tier; absent or empty hides it. */
  projectItems?: NavEntry[];
  activeKey: string;
  onNavigate?: (key: string) => void;
  /** The reader's open/closed choice per group key; one group per tier is open (ISS-1331). */
  groupOpen?: GroupChoice;
  /** The choices to merge over `groupOpen`: opening a group writes it open and its siblings closed. */
  onChooseGroups?: (patch: GroupChoice) => void;
  projectSwitcher?: React.ReactNode;
  orgSwitcher?: React.ReactNode;
  search?: React.ReactNode;
  bell?: React.ReactNode;
  /** Rows of the account menu between Account and Sign out: What's new, Help, the guides. */
  menu?: MenuItem[];
  /** Something in the account menu is new: a dot on its chip, these words its name to a screen reader. */
  menuDot?: string;
  /** The account menu's last line, muted: the product's version. */
  version?: React.ReactNode;
  user?: { initials: string };
  onAccount?: () => void;
  onSignOut?: () => void;
  onToggleCollapsed?: () => void;
}

const countOf = (n: number | undefined) => (n && n > 0 ? n : 0);
const shown = (n: number) => (n > 99 ? "99+" : String(n));
const FOCUS = "focus-visible:outline-none focus-visible:shadow-focus";

function Count({ n, compact }: { n: number; compact: boolean }) {
  if (n <= 0) return null;
  return compact ? (
    <span
      className="absolute right-2 top-3px inline-flex h-[15px] min-w-[15px] items-center justify-center rounded-pill px-[3px] font-mono text-9 font-bold text-white"
      style={{ background: "var(--accent)", border: "1.5px solid var(--bg-shell)" }}
    >
      {shown(n)}
    </span>
  ) : (
    <span
      className="inline-flex min-w-[18px] items-center justify-center rounded-pill px-1.5 font-semibold"
      style={{ fontSize: "var(--text-11)", lineHeight: "16px", color: "var(--flame-700)", background: "var(--flame-50)" }}
    >
      {shown(n)}
    </span>
  );
}

function Leading({ item, active, size }: { item: NavItem; active: boolean; size: number }) {
  if (item.mark) {
    return (
      <span
        aria-hidden
        className="grid h-[18px] min-w-[18px] flex-none place-items-center rounded-[5px] px-0.5 font-bold"
        style={{ fontSize: "var(--text-8-5)", background: "var(--cobalt-50)", color: "var(--cobalt-700)" }}
      >
        {item.mark}
      </span>
    );
  }
  return <Icon name={item.icon} size={size} style={active ? { color: "var(--accent-text)" } : undefined} />;
}

function Row({
  item,
  active,
  compact,
  nested = false,
  onClick,
}: {
  item: NavItem;
  active: boolean;
  compact: boolean;
  nested?: boolean;
  onClick: () => void;
}) {
  const count = countOf(item.badge);
  const hint = count > 0 ? item.badgeHint : undefined;
  const text = useNavLabel()(item.key, item.label);
  if (compact) {
    // the row's name leads what its count means, so a count never stands for the row it is on (ISS-1330)
    const name = hint ? `${text}, ${hint}` : text;
    return (
      <button
        type="button"
        onClick={onClick}
        aria-current={active ? "page" : undefined}
        aria-label={name}
        title={name}
        className={cn(
          // icons only: the label is the row's name and its hover title, never text the rail clips (ISS-1073);
          // 36px rows, so the Workspace tier stands in a 900px window under any one open group (ISS-1331)
          "relative grid h-9 place-items-center rounded-md transition-colors duration-[120ms]",
          nested ? "w-[56px]" : "w-[64px]",
          FOCUS,
          active ? "bg-accent-tint" : "text-subtle hover:bg-hover",
        )}
      >
        {active && (
          <span
            aria-hidden
            className="absolute bottom-[7px] left-[-6px] top-[7px] w-[3px] rounded-r-3"
            style={{ background: "var(--accent)" }}
          />
        )}
        <Leading item={item} active={active} size={20} />
        <Count n={count} compact />
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      title={hint}
      className={cn(
        "flex w-full items-center rounded-md transition-colors duration-[120ms] max-md:min-h-[44px]",
        nested ? "gap-2 px-2 py-1.5 text-13 font-medium" : "gap-2.5 px-2.5 py-2 text-13-5 font-semibold",
        FOCUS,
        active ? "bg-accent-tint text-accent-text" : "text-muted hover:bg-hover hover:text-fg",
      )}
    >
      <Leading item={item} active={active} size={nested ? 15 : 17} />
      <span className="min-w-0 flex-1 truncate text-left">{text}</span>
      <Count n={count} compact={false} />
    </button>
  );
}

function Group({
  group,
  compact,
  activeKey,
  open,
  onToggle,
  onNavigate,
}: {
  group: NavItemGroup;
  compact: boolean;
  activeKey: string;
  open: boolean;
  onToggle: () => void;
  onNavigate: (key: string) => void;
}) {
  const groupText = useNavLabel()(group.key, group.label);
  const within = group.items.some((it) => it.key === activeKey);
  const folded = open ? 0 : group.items.reduce((n, it) => n + countOf(it.badge), 0);
  const count = group.badge ?? folded;
  const chevron = (size: number) => (
    <Icon name="chevronDown" size={size} className={cn("text-subtle transition-transform", !open && "-rotate-90")} />
  );
  const rows = group.items.map((it) => (
    <Row key={it.key} item={it} active={it.key === activeKey} compact={compact} nested onClick={() => onNavigate(it.key)} />
  ));
  if (compact) {
    return (
      <div className="flex w-[64px] flex-col items-center" data-testid={`rail-group-${group.key}`}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-label={groupText}
          title={groupText}
          className={cn(
            "relative grid h-9 w-[64px] place-items-center rounded-md text-subtle transition-colors duration-[120ms] hover:bg-hover",
            FOCUS,
          )}
        >
          <span className="flex items-center gap-0.5">
            <Icon name={group.icon} size={18} style={within ? { color: "var(--accent)" } : undefined} />
            {chevron(11)}
          </span>
          <Count n={count} compact />
        </button>
        {/* the rows sit inside the group's width, under a rule at its left, so nothing runs past the rail */}
        {open && <div className="ml-1.5 flex flex-col items-center gap-3px border-l border-line-subtle pl-px">{rows}</div>}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-0.5" data-testid={`rail-group-${group.key}`}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={cn(
          "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-13-5 font-semibold transition-colors duration-[120ms] max-md:min-h-[44px]",
          FOCUS,
          within ? "text-fg" : "text-muted hover:bg-hover hover:text-fg",
        )}
      >
        <Icon name={group.icon} size={17} style={within ? { color: "var(--accent)" } : undefined} />
        <span className="flex-1 text-left">{groupText}</span>
        <Count n={count} compact={false} />
        {chevron(14)}
      </button>
      {open && <div className="ml-[19px] flex flex-col gap-0.5 border-l border-line-subtle pl-2">{rows}</div>}
    </div>
  );
}

function Footer({
  compact,
  user,
  onAccount,
  onSignOut,
  onToggleCollapsed,
  menu = [],
  menuDot,
  version,
}: Pick<NavRailProps, "user" | "onAccount" | "onSignOut" | "onToggleCollapsed" | "menu" | "menuDot" | "version"> & { compact: boolean }) {
  const t = useCopy();
  const items: MenuItem[] = [];
  if (onAccount) items.push({ label: t("common.nav.account"), icon: "settings", onSelect: onAccount });
  items.push(...menu);
  if (onSignOut) items.push({ label: t("common.nav.signOut"), icon: "logOut", danger: true, onSelect: onSignOut, separatorBefore: items.length > 0 });
  const menuName = menuDot ? `${t("common.nav.accountMenu")}, ${menuDot}` : t("common.nav.accountMenu");
  const chip = (
    <button
      type="button"
      aria-label={menuName}
      aria-haspopup={items.length > 0 ? "menu" : undefined}
      className={cn(
        "flex items-center rounded-md transition-colors hover:bg-hover max-md:min-h-[44px]",
        FOCUS,
        compact ? "p-1" : "w-full gap-2.5 px-1.5 py-1.5",
      )}
    >
      <span
        className="relative inline-flex size-7 flex-none items-center justify-center rounded-pill font-bold"
        style={{ background: "var(--cobalt-100)", color: "var(--cobalt-700)", fontSize: "var(--text-12)" }}
      >
        {user?.initials ?? <Icon name="user" size={15} />}
        {menuDot ? (
          <span
            aria-hidden
            data-testid="account-dot"
            className="absolute -right-0.5 -top-0.5 size-2.5 rounded-pill bg-accent"
            style={{ border: "2px solid var(--bg-shell)" }}
          />
        ) : null}
      </span>
      {!compact && (
        <>
          <span className="fg-body-sm flex-1 text-left text-fg">{t("common.nav.you")}</span>
          <Icon name="more" size={16} className="text-subtle" />
        </>
      )}
    </button>
  );
  const toggle = compact ? t("common.nav.expand") : t("common.nav.collapse");
  // one row, the account chip and the collapse toggle: What's new, Help, the guides and the version are in the chip's menu (ISS-1331)
  return (
    <div data-testid="rail-footer" className={cn("mt-auto flex w-full items-center border-t border-line-subtle pt-2", compact ? "justify-center gap-0.5" : "gap-1")}>
      <div className={cn(!compact && "min-w-0 flex-1")}>
        {items.length > 0 ? (
          <Menu trigger={chip} items={items} side="top" align="left" className="w-full" triggerClassName="block w-full" footnote={version} />
        ) : (
          chip
        )}
      </div>
      {onToggleCollapsed && (
        <Tooltip label={toggle} side="top">
          <button
            type="button"
            onClick={onToggleCollapsed}
            aria-label={toggle}
            className="inline-flex size-8 flex-none items-center justify-center rounded-md text-subtle transition-colors hover:bg-hover hover:text-fg max-md:size-11"
          >
            <Icon name="panelLeft" size={16} />
          </button>
        </Tooltip>
      )}
    </div>
  );
}

/** The left navigation: project tier over workspace tier, labelled or compact. Presentational — open groups and the collapsed choice belong to the caller. */
export function NavRail({
  compact = false,
  workspaceItems,
  projectItems,
  activeKey,
  onNavigate,
  groupOpen = {},
  onChooseGroups,
  projectSwitcher,
  orgSwitcher,
  search,
  bell,
  ...footer
}: NavRailProps) {
  const t = useCopy();
  const go = (key: string) => onNavigate?.(key);
  const hasProject = Boolean(projectItems && projectItems.length > 0);
  const groups = useNavAccordion(hasProject && projectItems ? [projectItems, workspaceItems] : [workspaceItems], activeKey, groupOpen, onChooseGroups);
  const entry = (e: NavEntry) => {
    if (!isNavGroup(e)) {
      return <Row key={e.key} item={e} active={e.key === activeKey} compact={compact} onClick={() => go(e.key)} />;
    }
    return (
      <Group key={e.key} group={e} compact={compact} activeKey={activeKey} open={groups.isOpen(e.key)} onToggle={() => groups.toggle(e.key)} onNavigate={go} />
    );
  };
  // collapsed, a tier is named to a screen reader and set apart by a rule, never by a word the rail draws (ISS-1073)
  const tier = (label: string, entries: NavEntry[], first: boolean) => (
    <div role="group" aria-label={label} className={cn("flex flex-col", compact ? "items-center gap-3px" : "gap-1")}>
      {compact ? (
        first ? null : <span aria-hidden className="mb-1.5 h-px w-10 bg-line-subtle" data-testid="tier-rule" />
      ) : (
        <Kicker className="px-2.5 pb-1">{label}</Kicker>
      )}
      {entries.map(entry)}
    </div>
  );

  return (
    <nav
      data-layer="shell"
      className={cn(
        "flex h-full flex-none flex-col border-r border-line-region bg-shell",
        compact ? "w-[88px] items-center gap-2.5 px-1.5 pb-3 pt-[14px]" : "w-[280px] gap-3.5 px-3 py-4",
      )}
    >
      <div data-testid="brand-row" className={cn("flex items-center gap-1.5", !compact && "px-1")}>
        <img
          src={assetPath("/forge-mark-32.png")}
          fetchPriority="high"
          width={28}
          height={28}
          alt={t("common.brand")}
          className="size-7 flex-none rounded-md"
          draggable={false}
        />
        {!compact && orgSwitcher}
        {!compact && search}
        {bell}
      </div>
      {compact && orgSwitcher}
      {compact && search}
      {projectSwitcher}
      <div
        data-testid="rail-tiers"
        className={cn(
          "flex min-h-0 w-full flex-1 flex-col overflow-y-auto overflow-x-hidden",
          // the collapsed rail scrolls without a bar of its own: a bar and its corner square took its width
          compact ? "items-center gap-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" : "gap-5",
        )}
      >
        {hasProject && projectItems ? tier(t("common.nav.project"), projectItems, true) : null}
        {tier(t("common.nav.workspace"), workspaceItems, !hasProject)}
      </div>
      <Footer compact={compact} {...footer} />
    </nav>
  );
}
