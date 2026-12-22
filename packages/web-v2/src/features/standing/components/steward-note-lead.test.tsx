// A note drawn under a banner that says what its first line says draws its second line alone, where
// what is next and by when is written (REQ-43 BC-5, ISS-496).
// @direct-test-of packages/web-v2/src/features/standing/components/steward-note.tsx

import type { StewardNote } from "@forge/contracts/steward";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StewardNoteLines } from "./steward-note";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble());
afterEach(() => cleanup());

const note = {
  subject: { kind: "issue", id: "i1", key: "ISS-1" },
  lines: ["ISS-1 remains in progress, but no active job or run is carrying the work forward.", "Check on 24 December 2026 whether work has resumed."],
  cites: [{ ref: "ISS-1", kind: "issue" }],
  claims: { ref: null, dueAt: null, group: "stuck", stuck: true, stuckCode: "nobody_serves", waitingKind: "none" },
  basis: "b",
  stale: false,
} as unknown as StewardNote;

describe("a steward note under a banner that says what its first line says", () => {
  it("draws both lines by default and the second alone with lead off", () => {
    render(<StewardNoteLines note={note} slug="hop" />);
    expect(screen.getByTestId("steward-note")).toHaveTextContent("carrying the work forward");
    cleanup();
    render(<StewardNoteLines note={note} slug="hop" lead={false} />);
    expect(screen.getByTestId("steward-note")).not.toHaveTextContent("carrying the work forward");
    expect(screen.getByTestId("steward-note")).toHaveTextContent("Check on 24 December 2026");
  });
});
