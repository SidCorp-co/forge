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
const grant = { id: "g1", projectId: P, environment: "prod", action: "restart", server: null, service: null, grantee: { id: ANA, name: "Ana" }, grantedBy: null, expiresAt: "2027-01-10T00:00:00.000Z", state: "active", revokedAt: null, createdAt: "2026-12-17T00:00:00.000Z" };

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

  it("says what an Auto row covers and that no row means every prod write waits", async () => {
    const calls = fakeCore((c) => {
      if (c.path.endsWith("/members")) return { status: 200, body: [{ userId: ANA, displayName: "Ana", email: "a@x.io" }] };
      if (c.path.endsWith("/servers")) return { status: 200, body: { servers: [] } };
      return { status: 200, body: { grants: [grant] } };
    });
    renderWithQuery(<ServersScreen projectId={P} slug="forge" />);
    const row = await screen.findByTestId("auto-grant-row");
    expect(row.textContent).toContain("prod, all machines");
    expect(row.textContent).toContain("Runs without approval");
    // the form's cells: this cell is Waiting until a grant makes it Auto
    const cells = await screen.findByTestId("auto-cells");
    expect(cells.textContent).toBe("WaitingAuto");
    fireEvent.change(await screen.findByRole("combobox", { name: "Who" }), { target: { value: ANA } });
    fireEvent.change(screen.getByRole("combobox", { name: "Action" }), { target: { value: "restart" } });
    expect(screen.getByText("Auto").getAttribute("data-tone") ?? screen.getByText("Auto").className).toBeTruthy();
    expect(calls.length).toBeGreaterThan(0);
  });

  it("holds a grant to one service of one machine, and a grant for another service leaves the cell waiting", async () => {
    const machine = { id: "m1", projectId: "other", projectSlug: "infra", name: "rke2", kind: "k8s", environment: "prod", holder: null, services: [{ id: "s1", name: "hub-cnw", projectId: P, projectSlug: "forge" }, { id: "s2", name: "hub-lsm", projectId: P, projectSlug: "forge" }] };
    const held = { ...grant, server: "rke2", service: "hub-lsm" };
    const calls = fakeCore((c) => {
      if (c.path.endsWith("/members")) return { status: 200, body: [{ userId: ANA, displayName: "Ana", email: "a@x.io" }] };
      if (c.path.endsWith("/servers")) return { status: 200, body: { servers: [machine, { ...machine, id: "m2", name: "stg-box", environment: "stg", services: [{ id: "s3", name: "stg", projectId: P, projectSlug: "forge" }] }] } };
      if (c.path.endsWith("/auto-grants")) return c.method === "POST" ? { status: 201, body: { grant: held } } : { status: 200, body: { grants: [held] } };
      return { status: 200, body: {} };
    });
    renderWithQuery(<ServersScreen projectId={P} slug="forge" />);
    expect((await screen.findByTestId("auto-grant-row")).textContent).toContain("prod, rke2 · hub-lsm");
    await screen.findByRole("option", { name: "rke2 · hub-cnw" });
    expect(screen.queryByRole("option", { name: /stg-box/ })).toBeNull();
    await screen.findByRole("option", { name: "Ana" });
    fireEvent.change(screen.getByRole("combobox", { name: "Who" }), { target: { value: ANA } });
    fireEvent.change(screen.getByRole("combobox", { name: "Action" }), { target: { value: "restart" } });
    const tones = () => screen.getByTestId("auto-cells").innerHTML;
    const everywhere = tones();
    fireEvent.change(screen.getByRole("combobox", { name: "Where" }), { target: { value: "s1" } });
    expect(tones()).toBe(everywhere);
    fireEvent.change(screen.getByRole("combobox", { name: "Where" }), { target: { value: "s2" } });
    expect(tones()).not.toBe(everywhere);
    fireEvent.change(screen.getByRole("combobox", { name: "Where" }), { target: { value: "s1" } });
    fireEvent.click(screen.getByRole("button", { name: "Grant" }));
    const post = await vi.waitFor(() => {
      const hit = calls.find((c) => c.method === "POST");
      if (!hit) throw new Error("no POST yet");
      return hit;
    });
    expect(post.body).toMatchObject({ server: "rke2", service: "hub-cnw" });
  });

  it("answers a member who cannot approve with one short line, and keeps the refusal for a hover", async () => {
    fakeCore((c) => {
      if (c.path.endsWith("/members")) return { status: 200, body: [{ userId: ANA, displayName: "Ana", email: "a@x.io" }] };
      if (c.path.endsWith("/servers")) return { status: 200, body: { servers: [] } };
      if (c.method === "POST") return { status: 403, body: { error: { code: "PERMISSION_FORBIDDEN", message: "refused", refusals: [{ code: "PERMISSION_FORBIDDEN", detail: "needs servers.approve on project 11111111-1111-4111-8111-111111111111 and a long explanation" }] } } };
      return { status: 200, body: { grants: [] } };
    });
    renderWithQuery(<ServersScreen projectId={P} slug="forge" />);
    expect((await screen.findByText("None")).textContent).toBeTruthy();
    await screen.findByRole("option", { name: "Ana" });
    fireEvent.change(screen.getByRole("combobox", { name: "Who" }), { target: { value: ANA } });
    fireEvent.click(screen.getByRole("button", { name: "Grant" }));
    const line = await screen.findByTestId("auto-denied");
    expect(line.textContent).toBe("Only approvers change this");
    expect(line.getAttribute("title")).toContain("servers.approve");
    expect(screen.queryByRole("button", { name: "Grant" })).toBeNull();
  });
});
