// ISS-2279 (FB-1550): the release page says where the release job stands, with no id in its row.

// @direct-test-of packages/web-v2/src/features/releases/components/release-job.tsx
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReleaseJobLine } from "./release-job";

const JOB = "be2b0a09-1111-4222-8333-444455556666";
const SESSION = "9f8e7d6c-1111-4222-8333-444455556666";
const since = new Date(Date.now() - 4 * 60_000).toISOString();
const working = { state: "working" as const, jobId: JOB, status: "dispatched", sessionId: SESSION, since };

describe("the release job on a running release's page", () => {
  it("reads its role and how long ago, no id in the row, both ids on hover and in the opened detail", () => {
    render(<ReleaseJobLine r={{ releaseJob: working }} />);
    const row = screen.getByTestId("release-job-row");
    expect(row.textContent).toMatch(/^Release job, started .*4.*ago$/);
    expect(screen.getByTestId("release-job").textContent).not.toMatch(/be2b0a09|9f8e7d6c/);
    expect(row.getAttribute("title")).toBe("Job be2b0a09, session 9f8e7d6c");
    fireEvent.click(screen.getByTestId("release-job-toggle"));
    expect(screen.getByTestId("release-job-detail").textContent).toContain("Job be2b0a09, session 9f8e7d6c");
  });

  it("says a queued job waits for a slot, and a run with none says so", () => {
    render(<ReleaseJobLine r={{ releaseJob: { ...working, state: "queued", sessionId: null } }} />);
    expect(screen.getByTestId("release-job-row").textContent).toContain("waiting for a slot");
    const none = render(<ReleaseJobLine r={{ releaseJob: { state: "none" } }} />);
    expect(none.container.textContent).toBe("No job");
  });

  it("says a queued job's place in line on its box and the box's pane ceiling (ISS-2244)", () => {
    const wait = { box: "sid-xeon-1", inUse: 4, max: 4, position: 1, queued: 2 };
    render(<ReleaseJobLine r={{ releaseJob: { ...working, state: "queued", sessionId: null, wait } }} />);
    expect(screen.getByTestId("release-job-row").textContent).toMatch(
      /^Release job, 1 of 2 in line on sid-xeon-1, 4 of 4 panes held, queued /,
    );
    fireEvent.click(screen.getByTestId("release-job-toggle"));
    expect(screen.getByTestId("release-job-detail").textContent).toContain("starts on the next one freed");
  });
});
