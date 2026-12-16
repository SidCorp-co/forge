// @direct-test-of packages/web-v2/src/features/servers/api.ts
// @direct-test-of packages/web-v2/src/features/servers/hooks.ts
// A server's page (REQ-126 BC-15): the figures and the newest events, one line each; who approved it, the
// result and what changed open in a drawer, never on the line.

import { fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeCore, renderWithQuery } from "@/test/render";
import { ServerHistoryScreen } from "./server-history-screen";

vi.mock("@/lib/navigation/router", async () => (await import("@/test/navigation")).navigationDouble());

const P = "11111111-1111-4111-8111-111111111111";

const command = (id: string, over: Record<string, unknown>) => ({
  id,
  projectId: P,
  server: "hub",
  service: "api",
  environment: "prod",
  action: "restart",
  params: {},
  state: "succeeded",
  mode: "approved",
  actor: { id: "u", name: "Ana", agency: "human" },
  approver: { id: "a", name: "Lan" },
  decisionNote: null,
  grantId: null,
  before: null,
  after: { replicas: 2 },
  result: "restarted api",
  createdAt: "2026-12-01T10:00:00.000Z",
  decidedAt: null,
  finishedAt: null,
  ...over,
});

const grant = {
  id: "g1",
  projectId: P,
  server: "hub",
  environment: "prod",
  kind: "db_readonly",
  scope: {},
  grantee: { id: "u", name: "Bo" },
  approver: null,
  decisionNote: null,
  state: "active",
  handle: null,
  handoffPath: null,
  certificate: null,
  result: null,
  expiresAt: "2026-12-01T12:00:00.000Z",
  issuedAt: null,
  revokedAt: null,
  droppedAt: null,
  createdAt: "2026-12-01T11:00:00.000Z",
};

function core(commands: unknown[], grants: unknown[], metrics: unknown = null) {
  return fakeCore((c) => {
    if (c.path.startsWith(`/projects/${P}/servers/commands`)) return { body: { commands } };
    if (c.path === `/projects/${P}/servers/access-grants`) return { body: { grants } };
    if (c.path === `/projects/${P}/servers/hub/metrics`) return { body: { metrics } };
    return undefined;
  });
}

beforeEach(() => window.history.replaceState(null, "", "/projects/forge/servers/hub"));

describe("the server history page (BC-15)", () => {
  it("lists commands and credentials newest first, each with who, what and how it ended, and keeps the result off the line", async () => {
    core([command("c1", {}), command("c2", { state: "failed", createdAt: "2026-12-01T09:00:00.000Z", result: "boom" })], [grant]);
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    const rows = await screen.findAllByTestId("server-event");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("Read-only DB"),
      expect.stringContaining("Restart"),
      expect.stringContaining("Restart"),
    ]);
    expect(within(rows[0]).getByText("Active")).toBeTruthy();
    expect(within(rows[1]).getByText("Succeeded")).toBeTruthy();
    expect(within(rows[2]).getByText("Failed")).toBeTruthy();
    expect(rows[1]?.textContent).toContain("Ana");
    expect(screen.queryByText("restarted api")).toBeNull();
  });

  it("opens the approver, the result and what changed on a click", async () => {
    core([command("c1", {})], []);
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    fireEvent.click(await screen.findByRole("button", { name: /Restart/ }));
    const detail = await screen.findByTestId("server-event-detail");
    expect(detail.textContent).toContain("Lan");
    expect(detail.textContent).toContain("restarted api");
    expect(detail.textContent).toContain('"replicas": 2');
  });

  it("says so on a machine nothing was done on", async () => {
    core([], []);
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    expect(await screen.findByText("No history")).toBeTruthy();
  });

  it("shows the machine's figures where monitoring is bound, a dash for a series the server lacks, and none where it is not", async () => {
    core([], [], { cpu: 12, memory: 64, disk: null });
    const { unmount } = renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    expect(await screen.findByText("12%")).toBeTruthy();
    expect(screen.getByText("64%")).toBeTruthy();
    expect(screen.getByText("Disk")).toBeTruthy();
    unmount();
    core([], [], null);
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    await screen.findByText("No history");
    expect(screen.queryByText("CPU")).toBeNull();
  });

  it("lists an SSH certificate with its signed line in the drawer, ended after its hour", async () => {
    const cert = "ssh-ed25519-cert-v01@openssh.com AAAAIHNzaC1lZDI1NTE5LWNlcnQ";
    core([], [{ ...grant, id: "g2", kind: "ssh_cert", scope: { principal: "deploy" }, certificate: cert, state: "expired" }]);
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    fireEvent.click(await screen.findByRole("button", { name: /SSH certificate/ }));
    expect((await screen.findByTestId("server-event-detail")).textContent).toContain(cert);
    expect(screen.getByText("Expired")).toBeTruthy();
  });
});
