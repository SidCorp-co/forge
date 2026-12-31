// The sections of project settings, in the order a person comes to them: what the project is, who is
// on it, how its work is organised, how it ships, how tightly its agents are gated, how a change is
// previewed, which accounts it is tested with, every value it stores (ISS-2407: variables, secrets and
// what agents asked for, in one section), what it connects to, what its
// agents remember (ISS-1067: read here on demand, never on the Dashboard), and the raw documents.

export const SETTINGS_SECTIONS = ["general", "people", "work", "delivery", "gates", "preview", "testing", "variables", "connections", "memory", "advanced"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** Every tab the page had before it was grouped, and where that content now stands, so a link
 *  written with the old `?tab=` still lands on it. */
export const LEGACY_TABS: Record<string, { section: SettingsSection; anchor?: string }> = {
	basics: { section: "general" },
	repo: { section: "delivery", anchor: "repository" },
	config: { section: "advanced", anchor: "documents" },
	runners: { section: "connections", anchor: "runners" },
	pipeline: { section: "delivery", anchor: "release-state" },
	labels: { section: "work", anchor: "labels" },
	modules: { section: "work", anchor: "modules" },
	members: { section: "people" },
	integrations: { section: "connections", anchor: "integrations" },
	secrets: { section: "variables" },
};

/** The link to a section, and a place inside it. */
export function settingsHref(slug: string, section: SettingsSection, anchor?: string): string {
	return `/projects/${encodeURIComponent(slug)}/settings${section === "general" ? "" : `?tab=${section}`}${anchor ? `#${anchor}` : ""}`;
}
