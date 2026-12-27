// @direct-test-of packages/web-v2/src/features/teaching/api.ts
// @direct-test-of packages/web-v2/src/features/teaching/hooks.ts
// @direct-test-of packages/web-v2/src/features/teaching/components/edit-drawer.tsx
// @direct-test-of packages/web-v2/src/routes/_workspace/projects/$slug/agreements/index.tsx

import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeCore, renderWithQuery } from "@/test/render";
import { EDITS, editRead, TEACHING } from "@/test/teaching.fixture";
import type { TeachingEdit, TeachingOverview } from "../types";
import { TaughtTexts } from "./taught-texts";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble());

const state = (over: (e: TeachingEdit) => Partial<TeachingEdit>): TeachingOverview => ({ ...TEACHING, snapshots: EDITS.map((e) => ({ ...e, ...over(e) })) });

function serve(refuse = false) {
  let now = TEACHING;
  return fakeCore((call) => {
    if (call.method === "POST") {
      if (refuse) return { status: 409, body: { code: "TEACHING_REFUSED", message: "That edit is built on a set no longer in force.", error: { code: "TEACHING_REFUSED", message: "That edit is built on a set no longer in force." } } };
      if (call.path.endsWith("/activate")) now = state((e) => (e.id === "s3" ? { state: "active" } : e.id === "s2" ? { state: "superseded" } : {}));
      else now = state((e) => (e.id === "s2" ? { state: "rolled_back", endedReason: "It asked too much." } : e.id === "s1" ? { state: "active" } : {}));
      return { body: {} };
    }
    const one = call.path.match(/teaching-snapshots\/(\w+)$/)?.[1];
    if (one) return { body: { ...editRead(one), ...now.snapshots.find((e) => e.id === one) } };
    if (call.path.endsWith("/teaching")) return { body: now };
    return undefined;
  });
}

const open = (edit: string, canManage = true) => {
  window.history.replaceState(null, "", `/projects/p/agreements?edit=${edit}`);
  renderWithQuery(<TaughtTexts projectId="p1" canManage={canManage} />);
  return screen.findByTestId("edit-detail");
};

afterEach(() => vi.unstubAllGlobals());

describe("the edit drawer's acts", () => {
  it("activates a waiting edit and shows it in force in the drawer and the list", async () => {
    const calls = serve();
    const drawer = await open("s3");
    await userEvent.click(within(drawer).getByRole("button", { name: "Activate" }));
    await waitFor(() => expect(within(screen.getByTestId("edit-detail")).getByRole("button", { name: "Roll back" })).toBeTruthy());
    expect(screen.getAllByTestId("teaching-edit")[0]?.textContent).toContain("In force");
    expect(calls.find((c) => c.method === "POST")?.path).toBe("/projects/p1/teaching-snapshots/s3/activate");
  });

  it("rolls the one in force back with its reason, and both show it rolled back with it", async () => {
    const calls = serve();
    const drawer = await open("s2");
    await userEvent.click(within(drawer).getByRole("button", { name: "Roll back" }));
    await userEvent.type(within(drawer).getByRole("textbox", { name: "Why" }), "It asked too much.");
    await userEvent.click(within(drawer).getByRole("button", { name: "Roll back" }));
    await waitFor(() => expect(screen.getByTestId("edit-detail").textContent).toContain("Rolled back"));
    expect(screen.getByTestId("edit-detail").textContent).toContain("It asked too much.");
    expect(screen.getByTestId("teaching-edits").textContent).toContain("It asked too much.");
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ reason: "It asked too much." });
  });

  it("offers neither act on a replaced edit, or to a member who is not a project admin", async () => {
    serve();
    const drawer = await open("s1");
    expect(within(drawer).queryByRole("button", { name: /Activate|Roll back/ })).toBeNull();
  });

  it("offers neither act to a member", async () => {
    serve();
    const drawer = await open("s3", false);
    expect(within(drawer).queryByRole("button", { name: /Activate|Roll back/ })).toBeNull();
  });

  it("shows the refusal and leaves the edit waiting", async () => {
    serve(true);
    const drawer = await open("s3");
    await userEvent.click(within(drawer).getByRole("button", { name: "Activate" }));
    expect(await screen.findByText(/no longer in force/)).toBeTruthy();
    expect(within(screen.getByTestId("edit-detail")).getByRole("button", { name: "Activate" })).toBeTruthy();
  });
});
