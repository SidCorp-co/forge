// ISS-2094 criterion 16 as a person reads it on a run's row: the work in words, cut by the row with the
// whole title and every issue behind its hover, and never blank.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { RunWorkLine } from "./run-work";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble({}));

const issue = (n: number, title = `Work ${n}`) => ({ key: `ISS-${n}`, title, parent: null });

describe("a run's line", () => {
  it("cuts a long title by the row and holds the whole of it, with its key a link, in the hover", async () => {
    const long = "A very long title ".repeat(20).trim();
    render(<RunWorkLine work={[issue(1, long)]} slug="hop" otherwise="Run" />);
    const title = screen.getByText(long);
    expect(title.className.split(" ")).toEqual(expect.arrayContaining(["truncate", "min-w-0"]));
    await userEvent.setup().hover(title);
    const card = await screen.findByTestId("run-work-issues");
    expect(card.textContent).toContain(long);
    expect(card.querySelector("a")?.getAttribute("href")).toBe("/projects/hop/issues/ISS-1");
  });

  it("opens the issue pressed in the hover, never the row it stands in", async () => {
    const onRow = vi.fn();
    const user = userEvent.setup();
    render(
      <button type="button" onClick={onRow}>
        <RunWorkLine work={[issue(1), issue(2)]} slug="hop" otherwise="Run" />
      </button>,
    );
    await user.hover(screen.getByText("Work 1"));
    await screen.findByTestId("run-work-issues");
    await user.click(screen.getByRole("link", { name: "ISS-2" }));
    expect(onRow).not.toHaveBeenCalled();
  });

  it("says what a run over no issue is", () => {
    render(<RunWorkLine work={[]} slug="hop" otherwise="Judge" />);
    expect(screen.getByText("Judge")).toBeInTheDocument();
  });
});
