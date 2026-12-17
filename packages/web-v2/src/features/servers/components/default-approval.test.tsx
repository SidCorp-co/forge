// @direct-test-of packages/web-v2/src/features/servers/components/servers-screen.tsx
// @direct-test-of packages/web-v2/src/features/servers/components/default-approval.tsx
// @direct-test-of packages/web-v2/src/features/servers/api.ts
// @direct-test-of packages/web-v2/src/features/servers/hooks.ts
// The default-approval switch on the servers page (REQ-126 BC-26, ISS-1847 c21): a member and an action
// are chosen and POSTed to auto-grants as a prod grant; a standing grant revokes; a refusal shows as it came.

import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { fakeCore, renderWithQuery } from "@/test/render";
import { ServersScreen } from "./servers-screen";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble());

const P = "11111111-1111-4111-8111-111111111111";
const ANA = "22222222-2222-4222-8222-222222222222";
const grant = { id: "g1", projectId: P, environment: "prod", action: "restart", grantee: { id: ANA, name: "Ana" }, grantedBy: null, expiresAt: "2027-01-10T00:00:00.000Z", state: "active", revokedAt: null, createdAt: "2026-12-17T00:00:00.000Z" };

describe("the default approval switch", () => {
  it("grants a member one write on prod until a date, and revokes a standing grant", async () => {
    const calls = fakeCore((c) => {
      if (c.path.endsWith("/members")) return { status: 200, body: [{ userId: ANA, displayName: "Ana", email: "a@x.io" }] };
      if (c.path.endsWith("/servers")) return { status: 200, body: { servers: [] } };
      if (c.path.endsWith("/auto-grants")) return c.method === "POST" ? { status: 201, body: { grant } } : { status: 200, body: { grants: [grant] } };
      return { status: 200, body: {} };
    });
    renderWithQuery(<ServersScreen projectId={P} slug="forge" />);
    expect(await screen.findByText("Default approval")).toBeTruthy();
    expect(await screen.findByTestId("auto-grant-row")).toBeTruthy();
    const who = await screen.findByRole("combobox", { name: "Who" });
    await screen.findByRole("option", { name: "Ana" });
    fireEvent.change(who, { target: { value: ANA } });
    fireEvent.click(screen.getByRole("button", { name: "Grant" }));
    await screen.findByTestId("auto-grants");
    const post = await vi.waitFor(() => {
      const hit = calls.find((c) => c.method === "POST");
      if (!hit) throw new Error("no POST yet");
      return hit;
    });
    expect(post.path).toBe(`/projects/${P}/servers/auto-grants`);
    expect(post.body).toMatchObject({ environment: "prod", action: "set_env", granteeId: ANA });
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    await vi.waitFor(() => expect(calls.find((c) => c.method === "DELETE")?.path).toBe(`/projects/${P}/servers/auto-grants/g1`));
  });

  it("shows a refusal by name", async () => {
    fakeCore((c) => {
      if (c.path.endsWith("/members")) return { status: 200, body: [{ userId: ANA, displayName: "Ana", email: "a@x.io" }] };
      if (c.path.endsWith("/servers")) return { status: 200, body: { servers: [] } };
      if (c.method === "POST") return { status: 403, body: { error: { code: "SERVER_REFUSED", message: "refused", refusals: [{ code: "SERVER_AUTO_GRANT_NOT_AUTO", detail: "this action is never Auto" }] } } };
      return { status: 200, body: { grants: [] } };
    });
    renderWithQuery(<ServersScreen projectId={P} slug="forge" />);
    await screen.findByRole("option", { name: "Ana" });
    fireEvent.change(screen.getByRole("combobox", { name: "Who" }), { target: { value: ANA } });
    fireEvent.click(screen.getByRole("button", { name: "Grant" }));
    expect(await screen.findByText(/never Auto/)).toBeTruthy();
  });
});
