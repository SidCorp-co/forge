// ISS-2334: a release carrying a cleanup run's landings lists them in its Technical drawer, past the
// commit the release before it shipped, and says so where its run has not reported them yet.
// @direct-test-of packages/web-v2/src/features/releases/components/release-cleanup.tsx

import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithQuery } from "@/test/render";
import type { ReleaseDetail } from "../types";
import { ReleaseCleanupLandings } from "./release-cleanup";

const HEAD = `9bcff6a7${"0".repeat(32)}`;
const cleanup = (landings: NonNullable<ReleaseDetail["cleanup"]>["landings"]): Pick<ReleaseDetail, "cleanup"> => ({
  cleanup: { run: "f1", branch: "main", head: HEAD, landings },
});

describe("the cleanup landings a release carries (ISS-2334)", () => {
  it("lists each landing with its subject, past the commit the release before shipped", () => {
    const commits = [
      { sha: `5a6b126f${"0".repeat(32)}`, subject: "fix: oversized attachments say why" },
      { sha: HEAD, subject: "fix: conclusions render as markdown" },
    ];
    renderWithQuery(<ReleaseCleanupLandings r={cleanup({ state: "read", since: "e1".repeat(20), commits })} />);
    expect(screen.getByTestId("release-cleanup")).toHaveTextContent("Cleanup landings 2");
    expect(screen.getAllByTestId("release-cleanup-commit").map((li) => li.textContent)).toEqual(["5a6b126 fix: oversized attachments say why", "9bcff6a fix: conclusions render as markdown"]);
    expect(screen.getByTestId("release-cleanup")).toHaveTextContent("Past e1e1e1e, the release before");
  });

  it("says the landings are not reported yet, with why behind it, and draws nothing on a release with no cleanup run", () => {
    const { unmount } = renderWithQuery(<ReleaseCleanupLandings r={cleanup({ state: "unread", why: "its release run has not reported its range yet" })} />);
    expect(screen.getByText("Landings not reported yet")).toHaveAttribute("title", "its release run has not reported its range yet");
    unmount();
    renderWithQuery(<ReleaseCleanupLandings r={{ cleanup: null }} />);
    expect(screen.queryByTestId("release-cleanup")).toBeNull();
  });
});
