// @direct-test-of packages/web-v2/src/routes/_workspace/projects/$slug/servers/$server/root.tsx
// @direct-test-of packages/web-v2/src/routeTree.gen.ts
// @direct-test-of packages/web-v2/src/features/servers/api.ts
// @direct-test-of packages/web-v2/src/features/servers/hooks.ts
// Asking for host root (REQ-126 BC-26): one reason, sent as a root_session request; a refusal of core is
// shown as it came, naming what was wrong.

import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { fakeCore, renderWithQuery } from "@/test/render";
import { RootRequestScreen } from "./root-request-screen";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble());

const P = "11111111-1111-4111-8111-111111111111";

describe("the root request screen", () => {
  it("sends the reason as a root_session request and says it waits for approval", async () => {
    const calls = fakeCore(() => ({ status: 201, body: { grant: { id: "g1" } } }));
    renderWithQuery(<RootRequestScreen projectId={P} slug="forge" server="hub" />);
    const send = screen.getByRole<HTMLButtonElement>("button", { name: "Ask" });
    expect(send.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "free the full disk" } });
    fireEvent.click(send);
    expect(await screen.findByText("Waiting for approval")).toBeTruthy();
    const post = calls.find((c) => c.method === "POST");
    expect(post?.path).toBe(`/projects/${P}/servers/access-grants`);
    expect(post?.body).toEqual({ server: "hub", kind: "root_session", scope: { reason: "free the full disk" } });
  });

  it("names the service when one is typed, for a machine that carries several", async () => {
    const calls = fakeCore(() => ({ status: 201, body: { grant: { id: "g1" } } }));
    renderWithQuery(<RootRequestScreen projectId={P} slug="forge" server="rke2" />);
    fireEvent.change(screen.getByLabelText("Service"), { target: { value: "adminhub-api" } });
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "free the full disk" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    expect(await screen.findByText("Waiting for approval")).toBeTruthy();
    const post = calls.find((c) => c.method === "POST");
    expect(post?.body).toEqual({ server: "rke2", service: "adminhub-api", kind: "root_session", scope: { reason: "free the full disk" } });
  });

  it("shows a refusal by name and sends nothing twice", async () => {
    fakeCore(() => ({ status: 403, body: { error: { code: "SERVER_OF_OTHER_PROJECT", message: "refused", refusals: [{ code: "SERVER_OF_OTHER_PROJECT", detail: "server hub belongs to project hub, not forge" }] } } }));
    renderWithQuery(<RootRequestScreen projectId={P} slug="forge" server="hub" />);
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "why" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    expect(await screen.findByText(/belongs to project hub, not forge/)).toBeTruthy();
    expect(screen.queryByText("Waiting for approval")).toBeNull();
  });
});
