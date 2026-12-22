// A contract nobody waits on draws no Waiting on cell: "Nobody · No consumer" is two empties in a row,
// and the facts line already says how many consumers there are (REQ-43 BC-6, ISS-496).
// @direct-test-of packages/web-v2/src/features/contracts/components/contracts-screen.tsx

import { waitingOn } from "@forge/contracts/standing";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Seeded } from "@/test/vi-chrome-requirements";
import { RULE, say } from "@/test/said";
import type { ContractStandingRow } from "../types";
import { ContractsScreen } from "./contracts-screen";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => "/", useParams: () => ({ slug: "hop" }) }));
vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
afterEach(() => cleanup());

const P = "p-contract";
const AT = "2026-10-07T08:00:00.000Z";
const row = (slug: string, waits: ContractStandingRow["waitingOn"]) =>
  ({
    ref: `hop/${slug}`,
    slug,
    provider: { id: P, slug: "hop", name: "Hop" },
    direction: "provided",
    title: slug,
    summary: "",
    kind: "openapi",
    lifecycle: "active",
    current: { version: "1.0.0", recordedAt: AT, classification: "additive", approval: "approved", decidedAt: AT, previous: null, changes: [], decisionReason: null },
    pending: null,
    queued: [],
    ours: null,
    window: null,
    noticeDays: 14,
    consumers: { total: 0, current: 0, behind: 0 },
    state: "published",
    touchedAt: AT,
    attentionGroup: "steady",
    waitingOn: waits,
  }) as unknown as ContractStandingRow;

describe("the contracts list's Waiting on cell", () => {
  it("is drawn for a contract that waits on somebody and left out for one that waits on nobody", () => {
    const list = {
      generatedAt: AT,
      project: { id: P, slug: "hop", name: "Hop" },
      declared: true,
      contracts: [
        row("quiet", waitingOn("none", { who: say("standing.who.nobody"), act: say("contracts.act.noConsumer"), rule: RULE })),
        row("owed", waitingOn("you", { who: say("standing.who.you"), act: say("contracts.act.approveOrReturn", { v: "2.0.0" }), rule: RULE }, { ref: "2.0.0" })),
      ],
    };
    render(
      <Seeded data={[[["issues", "standing", "contracts", P, "list"], list]]}>
        <ContractsScreen projectId={P} slug="hop" />
      </Seeded>,
    );
    const cells = screen.getAllByTestId("waiting-on");
    expect(cells, "a contract that waits on nobody still draws its Waiting on cell").toHaveLength(1);
    expect(cells[0]).toHaveAttribute("data-kind", "you");
  });
});
