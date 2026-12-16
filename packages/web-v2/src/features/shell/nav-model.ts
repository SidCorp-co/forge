import { type BottomTabItem, type NavEntry, type NavItem, type NavItemGroup, isNavGroup } from "@/design";
import { needsMe } from "@/features/ecosystem";
import type { WorkspaceRead } from "@/features/ecosystem";
import { needsYouHint } from "@/features/needs-you";
import type { NeedsYouAreaKey, NeedsYouResponse } from "@/features/needs-you";
import { labelCopy } from "@/lib/i18n/labels";
import { productCopy } from "@/lib/i18n/product-copy";

// each entry's fallback label is its `nav.<key>` copy in English; the rail and drawer read the
// interface language's through useNavLabel, and only a project's or ecosystem's own name is not copy
const en = productCopy();

export const WORKSPACE_ITEMS: Array<NavItem & { href: string }> = [
  // Overview = the all-projects home; the Attention queue is folded in here
  // (its live count rides on this row's badge).
  { key: "overview", label: en("nav.overview"), icon: "grid", href: "/" },
  // what each project's master works now and next, across the workspace (ISS-951)
  { key: "activity", label: en("nav.activity"), icon: "activity", href: "/activity" },
  // a device is paired on Runners; `/pair` is only the page a runner's login opens with its code (ISS-1073)
  { key: "runners", label: en("nav.runners"), icon: "server", href: "/runners" },
  { key: "integrations", label: en("nav.integrations"), icon: "link", href: "/integrations" },
];

/** Destinations dropped from the rail to keep it minimal — still reachable via
 *  ⌘K. Settings also lives in the rail's account menu; Attention is folded into
 *  Overview. They are NOT rendered as rail rows. */
export const SECONDARY_DESTINATIONS: Array<NavItem & { href: string }> = [
  { key: "attention", label: en("nav.attention"), icon: "inbox", href: "/attention" },
  { key: "settings", label: en("nav.settings"), icon: "settings", href: "/settings" },
];

/** A project-tier nav item. `sub` is appended to `/projects/[slug]`. The rail
 *  renders these inline (Concept C) and ⌘K mirrors them for deep-nav. */
interface ProjItem extends NavItem {
  sub: string;
}

interface ProjGroup extends NavItemGroup {
  items: ProjItem[];
}

type ProjEntry = ProjItem | ProjGroup;

const PRODUCT_GROUP_KEY = "product";
const DELIVERY_GROUP_KEY = "delivery";

// what a project is for comes first, under Product, open as its rows were before they were grouped;
// the machinery that builds it sits under Delivery (REQ-34 BC-23, after ISS-65 and FB-6). Decisions,
// the roadmap and memory have no row of their own (REQ-33): each is read on the item it is about.
// A person works in Feedback, Requirements and Releases, so Product leads with those three; Delivery
// stays one fold away for agents and masters, every route still reachable (ISS-1001). The decisions a
// person owes are read under the Dashboard's Needs you, not a row of their own: routine approval is a
// defect (owner, 2026-11-06), so what is left for a person is too little to be a page in the rail (ISS-1071).
const PROJECT_MENU: ProjEntry[] = [
  { key: "proj-overview", label: en("nav.proj-overview"), icon: "grid", sub: "" },
  {
    key: PRODUCT_GROUP_KEY,
    label: en("nav.product"),
    icon: "folder",
    defaultOpen: true,
    items: [
      { key: "proj-feedback", label: en("nav.proj-feedback"), icon: "chat", sub: "/feedback" },
      { key: "proj-requirements", label: en("nav.proj-requirements"), icon: "book", sub: "/requirements" },
      { key: "proj-releases", label: en("nav.proj-releases"), icon: "rocket", sub: "/releases" },
      { key: "proj-workflows", label: en("nav.proj-workflows"), icon: "flow", sub: "/workflows" },
      // the rules the project's agents work under: Forge's defaults, the project's changes, what agents get (REQ-90)
      { key: "proj-agreements", label: en("nav.proj-agreements"), icon: "shield", sub: "/agreements" },
      // each bound chat group's members, rules, common issues and routes (REQ-75 r6 BC-30)
      { key: "proj-channels", label: en("nav.proj-channels"), icon: "mail", sub: "/channels" },
    ],
  },
  {
    key: DELIVERY_GROUP_KEY,
    label: en("nav.delivery"),
    icon: "code",
    items: [
      { key: "proj-dev-overview", label: en("nav.proj-dev-overview"), icon: "activity", sub: "/overview" },
      { key: "proj-issues", label: en("nav.proj-issues"), icon: "list", sub: "/issues" },
      { key: "proj-modules", label: en("nav.proj-modules"), icon: "rows", sub: "/modules" },
      { key: "proj-agents", label: en("nav.proj-agents"), icon: "agent", sub: "/agents" },
      // the screens agents test UI in, live, and a box to test by hand (ISS-1276)
      { key: "proj-boxes", label: en("nav.proj-boxes"), icon: "monitor", sub: "/boxes" },
      // the machines a project's agents work on, and what was done on each (REQ-126 BC-15)
      { key: "proj-servers", label: en("nav.proj-servers"), icon: "server", sub: "/servers" },
      // the conversations a master, the room agent and the owner hold inside Forge (ISS-1536)
      { key: "proj-cases", label: en("nav.proj-cases"), icon: "chat", sub: "/cases" },
      { key: "proj-contracts", label: en("nav.proj-contracts"), icon: "link", sub: "/contracts" },
      { key: "proj-automation", label: en("nav.proj-automation"), icon: "calendar", sub: "/automation" },
    ],
  },
];

export const PROJECT_ITEMS: ProjItem[] = PROJECT_MENU.flatMap((e) => (isNavGroup(e) ? e.items : [e]));

// the waiting-on-you counts come from core's one needs-you read, each the size of its list's
// own waiting-on-you group, so a menu number never disagrees with the list it opens (REQ-11 BC-10)
export interface ProjectBadges {
  needsYou?: NeedsYouResponse | undefined;
}

const AREA_OF: Record<string, NeedsYouAreaKey> = {
  "proj-requirements": "requirements",
  "proj-releases": "releases",
  "proj-feedback": "feedback",
  "proj-contracts": "contracts",
  "proj-automation": "automation",
  "proj-workflows": "designs",
  "proj-agents": "questions",
};

function badgeOf(key: string, badges: ProjectBadges, language: string): Pick<NavItem, "badge" | "badgeHint"> {
  const area = AREA_OF[key];
  if (area) {
    const read = badges.needsYou?.areas[area];
    return read ? { badge: read.you, badgeHint: needsYouHint(labelCopy(language)("needsYouArea", area), read, language) } : {};
  }
  return {};
}

/** The project tier with each row's waiting-on-you count, its tooltip worded in `language`. */
export function projectMenu(badges: ProjectBadges, language = "en"): ProjEntry[] {
  const withBadge = (it: ProjItem): ProjItem => ({ ...it, ...badgeOf(it.key, badges, language) });
  return PROJECT_MENU.map((e) => (isNavGroup(e) ? { ...e, items: e.items.map(withBadge) } : withBadge(e)));
}

// The Ecosystem is one row (ISS-1073): its page lists the ecosystems the person is in, a new one, and
// Threads while a thread exists; its count is every thread waiting on the person.
const ECOSYSTEM_ITEM: NavItem & { href: string } = { key: "ecosystem", label: en("nav.ecosystem"), icon: "ecosystem", href: "/ecosystems" };

/** The one Ecosystem row, its count every thread waiting on the person once their ecosystems are read. */
export function ecosystemRow(read: WorkspaceRead | undefined): NavItem & { href: string } {
  return { ...ECOSYSTEM_ITEM, badge: read ? needsMe(read) : undefined };
}

/** Where the Ecosystem row leads, or null when the key is not it. */
export function ecosystemHref(key: string): string | null {
  return key === ECOSYSTEM_ITEM.key ? ECOSYSTEM_ITEM.href : null;
}

/** Parse the active project slug out of the (basePath-stripped) pathname. */
export function activeSlug(pathname: string): string | null {
  const m = pathname.match(/^\/projects\/([^/]+)/);
  return m ? m[1] : null;
}

export function resolveRailSlug(opts: {
  slug: string | null;
  lastSlug: string | null;
  stickySlug: string | null;
  scopedProjects: Array<{ id: string; slug: string }>;
  pinnedIds: ReadonlySet<string>;
}): string | null {
  const { slug, lastSlug, stickySlug, scopedProjects: list, pinnedIds } = opts;
  if (slug) return slug;
  const inScope = (s: string | null) => !!s && list.some((p) => p.slug === s);
  if (inScope(lastSlug)) return lastSlug;
  if (inScope(stickySlug)) return stickySlug;
  const pinnedFirst = list.find((p) => pinnedIds.has(p.id));
  return pinnedFirst?.slug ?? list[0]?.slug ?? null;
}

/** Project items by descending sub-length so the longest match wins (e.g.
 *  "/issues" beats "" for Overview). Sorted once — the list is a module const. */
const PROJECT_ITEMS_BY_SPECIFICITY = [...PROJECT_ITEMS].sort(
  (a, b) => b.sub.length - a.sub.length,
);

/** Match a project-relative path remainder against a project-tier `sub`
 *  (mirrors the project tab bar's logic so the rail lights the right row). */
function matchesSub(rest: string, sub: string): boolean {
  return sub === "" ? rest === "" : rest === sub || rest.startsWith(`${sub}/`);
}

/** Active rail row for a pathname. Inside a project the rail carries the
 *  project tier, so we light the matching `proj-*` key by matching the
 *  project-relative remainder (mirrors the old tab bar's matchesSub). Docs is
 *  lit on its own route. */
export function buildActiveKey(pathname: string, slug: string | null): string {
  if (pathname.startsWith("/docs")) return "docs";
  if (matchesSub(pathname, "/ecosystems")) return ECOSYSTEM_ITEM.key;
  if (matchesSub(pathname, "/pair")) return "runners";
  if (slug) {
    const base = `/projects/${slug}`;
    const rest = pathname.startsWith(base) ? pathname.slice(base.length) : "";
    // the board Pipeline drew is Issues › Waves now, where its route sends an old link (ISS-1073)
    if (matchesSub(rest, "/pipeline")) return "proj-issues";
    // a project's Approvals is Needs you for that project, which the workspace Overview row counts; it
    // has no row of its own since ISS-1071, and lit Dashboard, a page it is not (ISS-1073)
    if (matchesSub(rest, "/approvals")) return "overview";
    const hit = PROJECT_ITEMS_BY_SPECIFICITY.find((it) => matchesSub(rest, it.sub));
    return hit?.key ?? "proj-overview";
  }
  const ws = WORKSPACE_ITEMS.find((it) =>
    it.href === "/" ? pathname === "/" : pathname.startsWith(it.href),
  );
  return ws?.key ?? "overview";
}

// More and Chat are lit by state because each opens a sheet over the page and is no route of its own; the other tabs follow the route.
// A project's Approvals is the decisions the Attention tab's badge counts, so it lights Attention (REQ-48 r3 BC-13).
const ATTENTION_ROUTE = /^\/(?:attention|projects\/[^/]+\/approvals)(?:\/|$)/;

export function buildBottomActiveKey(pathname: string, moreOpen: boolean, chatOpen: boolean): string {
  if (moreOpen) return "more";
  if (chatOpen) return "chat";
  if (ATTENTION_ROUTE.test(pathname)) return "attention";
  return "home";
}

/**
 * What the Activity page says waits on the person: `n` the sum of its You column, `projects` its Waiting
 * on you chip. The workspace route reads it from the page's own query and hands it down, so the shell
 * never reads the Activity feature itself (ISS-1330).
 */
export interface ActivityWaiting {
  n: number;
  projects: number;
}

/** The Activity row's count and tooltip: the page's own Waiting on you, none until core has answered (ISS-1330). */
export function activityBadge(waiting: ActivityWaiting | undefined): Pick<NavItem, "badge" | "badgeHint"> {
  if (!waiting) return {};
  const { n, projects: m } = waiting;
  return { badge: n, badgeHint: en(m === 1 ? "shell.activityWaiting.one" : "shell.activityWaiting.many", { n, m }) };
}

/** The rail's workspace tier: Overview carries the attention count, Activity its page's Waiting on you, then the one Ecosystem row. */
export function workspaceNavItems(attentionCount: number, ecosystems: WorkspaceRead | undefined, activity?: ActivityWaiting): NavEntry[] {
  return [
    ...WORKSPACE_ITEMS.map((it) => {
      if (it.key === "overview") return { ...it, badge: attentionCount, badgeHint: en("shell.waitingAcross", { n: attentionCount }) };
      if (it.key === "activity") return { ...it, ...activityBadge(activity) };
      return it;
    }),
    ecosystemRow(ecosystems),
  ];
}

/** The phone's tabs: Attention its count, and More the Activity row's count, which only More's sheet shows (ISS-1330). */
export function bottomTabItems(attentionCount: number, activity?: ActivityWaiting): BottomTabItem[] {
  return [
    { key: "home", label: en("nav.home"), icon: "grid" },
    { key: "chat", label: en("nav.chat"), icon: "chat" },
    { key: "attention", label: en("nav.attention"), icon: "inbox", badge: attentionCount, badgeHint: en("shell.waitingAcross", { n: attentionCount }) },
    { key: "more", label: en("nav.more"), icon: "menu", ...activityBadge(activity) },
  ];
}
