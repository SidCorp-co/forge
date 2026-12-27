// ISS-2094 criteria 16 and 17 as a person reads them on a run's row.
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

  it("reads by the name its master gave it, its issues and their keys behind the hover", async () => {
    render(<RunWorkLine name="Room chat goes through the receiver" work={[issue(1), issue(2)]} slug="hop" otherwise="Run" />);
    const line = screen.getByTestId("run-work");
    expect(line.textContent).toBe("Room chat goes through the receiver");
    await userEvent.setup().hover(screen.getByText("Room chat goes through the receiver"));
    const card = await screen.findByTestId("run-work-issues");
    expect([...card.querySelectorAll("a")].map((a) => a.textContent)).toEqual(["ISS-1", "ISS-2"]);
  });

  it("reads by its work where its master gave it no name", () => {
    render(<RunWorkLine name={null} work={[issue(1), issue(2)]} slug="hop" otherwise="Run" />);
    expect(screen.getByTestId("run-work").textContent).toBe("Work 1+1 more");
  });

  it("says what a run over no issue is", () => {
    render(<RunWorkLine work={[]} slug="hop" otherwise="Judge" />);
    expect(screen.getByText("Judge")).toBeInTheDocument();
  });

  it("lists every requirement a run over requirements carries, each a link (criterion 22)", async () => {
    render(<RunWorkLine work={[]} requirements={["REQ-1", "REQ-2"]} slug="hop" otherwise="Run" />);
    await userEvent.setup().hover(screen.getByText("Run"));
    const card = await screen.findByTestId("run-work-issues");
    expect([...card.querySelectorAll("a")].map((a) => a.textContent)).toEqual(["REQ-1", "REQ-2"]);
  });
});
