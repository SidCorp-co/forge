// A project's taught texts as core answers them (REQ-140), for the teaching views' test and the page's
// witness: a shipped guide the project reworded twice, a tier policy it set, and one edit awaiting.

import type { TeachingEdit, TeachingEditRead, TeachingEntry, TeachingOverview, TeachingText } from "@/features/teaching/types";

const entry = (slug: string, title: string, version: number, body: string): TeachingEntry => ({ slug, title, version, body, doors: [], locked: false });

const REPLY_1 = "### A reply\n\nOpen with the outcome, in one short line.\n\nWrite in the language the person writes.\n\nName the site and the order as the person sees them.\n\nEnd there.";
const REPLY_2 = "### A reply\n\nOpen with the outcome, in one short line and a picture where one shows it better.\n\nWrite in the language the person writes.\n\nName the site and the order as the person sees them.\n\nNever ask twice for an answer already given.\n\nEnd there.";
const POLICY = JSON.stringify({ declared: { "server:shop-staging": "staging" }, allows: { staging: { write: "allow" } } });
const POLICY_2 = JSON.stringify({ declared: { "server:shop-staging": "staging" }, allows: { staging: { write: "approval" } } });

const first = [entry("guide-room-reply", "Room reply", 1, REPLY_1)];
const second = [entry("guide-room-reply", "Room reply", 2, REPLY_2), entry("tier-policy", "Tier policy", 1, POLICY)];
const third = [...second.slice(0, 1), entry("tier-policy", "Tier policy", 2, POLICY_2)];

const SETS: Record<string, TeachingEntry[]> = { s1: first, s2: second, s3: third };

function edit(id: string, over: Partial<TeachingEdit>): TeachingEdit {
  return {
    id,
    scope: "project",
    orgId: "o1",
    projectId: "p1",
    state: "superseded",
    previousId: null,
    baseId: null,
    slugs: (SETS[id] ?? []).map((e) => ({ slug: e.slug, version: e.version, bytes: e.body.length })),
    reason: "",
    createdBy: "u1",
    createdByName: "Lan",
    createdAt: "2026-12-20T08:00:00.000Z",
    activatedAt: "2026-12-20T08:05:00.000Z",
    activatedBy: "u1",
    activatedByName: "Lan",
    endedBy: null,
    endedByName: null,
    endedReason: null,
    ...over,
  };
}

export const EDITS: TeachingEdit[] = [
  edit("s3", { state: "candidate", baseId: "s2", createdByName: "Room agent", createdAt: "2026-12-22T09:00:00.000Z", activatedAt: null, activatedBy: null, activatedByName: null, reason: "A staging write waits for a person this week." }),
  edit("s2", { state: "active", baseId: "s1", previousId: "s1", createdByName: "Room agent", createdAt: "2026-12-21T10:30:00.000Z", activatedAt: "2026-12-21T10:32:00.000Z", reason: "A person was asked twice for an answer already given." }),
  edit("s1", { reason: "Replies opened with greetings, not the outcome." }),
];

const shipped = (slug: string, title: string, version = 1) => ({ slug, title, version, from: "platform" as const, bytes: 4000, locked: false });

export const TEACHING: TeachingOverview = {
  effective: [
    { slug: "guide-room-reply", title: "Room reply", version: 2, from: "project", bytes: 300, locked: false },
    { slug: "tier-policy", title: "Tier policy", version: 1, from: "project", bytes: 90, locked: false },
    { slug: "guide-release-tags", title: "Release tags", version: 3, from: "org", bytes: 6100, locked: true },
    shipped("guide-channel-tree", "Channel tree"),
    shipped("guide-cleanup-audit", "Cleanup audit"),
    shipped("guide-dispatch", "Dispatch", 4),
  ],
  snapshots: EDITS,
};

export const editRead = (id: string): TeachingEditRead => ({ ...(EDITS.find((e) => e.id === id) as TeachingEdit), entries: SETS[id] ?? [] });
export const taughtText = (slug: string): TeachingText => ({ ...(second.find((e) => e.slug === slug) ?? entry(slug, slug, 1, "## Text\n\nBody")), from: "project", snapshotId: "s2" });
