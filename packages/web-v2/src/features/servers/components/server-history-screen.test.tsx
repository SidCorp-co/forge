// @direct-test-of packages/web-v2/src/features/servers/components/server-sessions.tsx
// @direct-test-of packages/web-v2/src/features/servers/session-rows.ts
// @direct-test-of packages/web-v2/src/features/servers/index.ts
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
const LAN = "33333333-3333-4333-8333-333333333333";
const GONE = "44444444-4444-4444-8444-444444444444";

const command = (id: string, over: Record<string, unknown>) => ({
  id,
  projectId: P,
  server: "hub",
  service: "api",
  environment: "prod",
  serviceEnvironment: "unknown",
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
  exitCode: null,
  read: null,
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

const TOKEN_GRANTS = [{ ...grant, kind: "app_token", scope: { apps: ["sidpeak-staging"] } }, { ...grant, id: "g2", kind: "app_token", scope: { apps: ["sidpeak-prod"] } }];

const session = (id: string, over: Record<string, unknown>) => ({
  id,
  projectId: P,
  server: "hub",
  environment: "prod",
  grantId: "g1",
  level: "shell",
  actor: { id: "u", name: "Ana" },
  state: "closed",
  entryCount: 2,
  startedAt: "2026-12-01T10:00:00.000Z",
  endedAt: "2026-12-01T10:30:00.000Z",
  endReason: null,
  ...over,
});

function core(commands: unknown[], grants: unknown[], metrics: unknown = null, sessions: unknown[] = [], reason?: string, owed?: string) {
  return fakeCore((c) => {
    if (c.path.startsWith(`/projects/${P}/servers/sessions/`)) {
      const id = c.path.split("/").pop()?.split("?")[0];
      const found = (sessions as { id: string }[]).find((x) => x.id === id);
      return { body: { session: found, entries: [{ seq: 0, kind: "command", text: "uptime", at: "2026-12-01T10:01:00.000Z" }, { seq: 1, kind: "output", text: "up 12 days", at: "2026-12-01T10:01:01.000Z" }] } };
    }
    if (c.path.startsWith(`/projects/${P}/servers/sessions`)) return { body: { sessions } };
    if (c.path.startsWith(`/projects/${P}/servers/commands`)) return { body: { commands } };
    if (c.path === `/projects/${P}/servers/access-grants`) return { body: { grants } };
    if (c.path === `/projects/${P}/members`) return { body: [{ userId: LAN, displayName: "Lan", email: "l@x.io" }] };
    if (c.path === `/projects/${P}/servers/hub/metrics`) return { body: { metrics, reason, owed } };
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
    expect(detail.textContent).toContain("Replicas: 2");
    expect(detail.textContent).not.toContain("{");
  });

  it("reads a change of approvers by name and under its own title, never as ids or JSON", async () => {
    core([command("c1", { action: "set_approvers", mode: "approved", approver: null, before: { approverIds: [] }, after: { approverIds: [LAN, GONE] }, result: "approver set is now 2 user(s)" })], []);
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    fireEvent.click(await screen.findByRole("button", { name: /Approvers changed/ }));
    const detail = await screen.findByTestId("server-event-detail");
    expect(detail.textContent).toContain("Approvers: None");
    expect(detail.textContent).toContain("Approvers: Lan, Unknown");
    expect(detail.textContent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
    expect(detail.textContent).not.toContain("{");
    // the drawer's header is the short title, so a date never runs off its edge
    expect(screen.getAllByRole("heading").some((h) => h.textContent === "Approvers changed")).toBe(true);
  });

  it("an Auto run reads Auto, not Approved, and a broker call names the token grant it ran under", async () => {
    core(
      [
        command("c1", { mode: "auto", approver: null, state: "approved", result: null, after: null }),
        command("c2", { action: "broker_deploy", params: { grantId: "g1" }, approver: null, createdAt: "2026-12-01T09:00:00.000Z" }),
      ],
      TOKEN_GRANTS,
    );
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    const rows = await screen.findAllByTestId("server-event");
    const auto = rows.find((r) => r.textContent?.includes("Restart"));
    expect(within(auto as HTMLElement).getByText("Auto")).toBeTruthy();
    expect(within(auto as HTMLElement).queryByText("Approved")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: /Deploy by token/ }));
    expect((await screen.findByTestId("token-grant")).textContent).toMatch(/^App token · Bo · sidpeak-staging · (?!.*sidpeak-prod)/);
  });

  it("reads a rejected order as rejected, by whom, and not run; an Auto run as Auto with no approver", async () => {
    core([command("c1", { state: "rejected", result: null, after: null, approver: { id: "a", name: "Lan" }, decisionNote: "not now" }), command("c2", { mode: "auto", approver: null, state: "succeeded", createdAt: "2026-12-01T09:00:00.000Z" })], []);
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    const lines = await screen.findAllByRole("button", { name: /Restart/ });
    fireEvent.click(lines[0]);
    const rejected = (await screen.findByTestId("server-event-detail")).textContent ?? "";
    expect(rejected).toContain("Rejected by");
    expect(rejected).toContain("Lan");
    expect(rejected).not.toContain("Approved by");
    expect(rejected).toContain("Not run");
    fireEvent.click(lines[1]);
    const auto = (await screen.findAllByTestId("server-event-detail")).map((d) => d.textContent ?? "").find((x) => x.includes("Auto grant")) ?? "";
    expect(auto).toContain("Auto grant");
    expect(auto).not.toContain("Approved by");
  });

  it("says so on a machine nothing was done on", async () => {
    core([], []);
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    expect(await screen.findByText("No history")).toBeTruthy();
  });

  it("says in a few words why a machine has no figures", async () => {
    core([], [], null, [], "not_connected");
    const { unmount } = renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    expect((await screen.findByTestId("server-metrics-reason")).textContent).toBe("Monitoring not connected");
    unmount();
    core([], [], { cpu: null, memory: null, disk: null }, [], "no_figures", "whoever runs its Prometheus declares the label");
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    expect((await screen.findByTestId("server-metrics-reason")).textContent).toBe("No figures");
    expect(screen.getByTestId("server-metrics-reason").getAttribute("title")).toBe("whoever runs its Prometheus declares the label");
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

  it("reads a refused monitoring credential as lost permission, not as figures the machine lacks", async () => {
    core([], [], { cpu: null, memory: null, disk: null, unreadable: { kind: "permission_lost", detail: "answered 403" } });
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    expect((await screen.findAllByText("Permission lost")).length).toBe(3);
  });

  it("lists an SSH certificate with its signed line in the drawer, ended after its hour", async () => {
    const cert = "ssh-ed25519-cert-v01@openssh.com AAAAIHNzaC1lZDI1NTE5LWNlcnQ";
    core([], [{ ...grant, id: "g2", kind: "ssh_cert", scope: { principal: "deploy" }, certificate: cert, state: "expired" }]);
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    fireEvent.click(await screen.findByRole("button", { name: /SSH certificate/ }));
    expect((await screen.findByTestId("server-event-detail")).textContent).toContain(cert);
    expect(screen.getAllByText("Expired").length).toBeGreaterThan(0);
  });

  it("lists recorded sessions newest first and reads one's entries only when it is opened (BC-15)", async () => {
    const calls = core([], [], null, [session("s1", { state: "cut", endReason: "the grant was revoked", level: "root" }), session("s2", { startedAt: "2026-11-30T10:00:00.000Z" }), session("other", { server: "elsewhere" })]);
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    const rows = await screen.findAllByTestId("server-session");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("Root");
    expect(within(rows[0]).getByText("Cut")).toBeTruthy();
    expect(calls.some((c) => c.path.startsWith(`/projects/${P}/servers/sessions/`))).toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: /Root/ }));
    const detail = await screen.findByTestId("server-session-entries");
    expect(detail.textContent).toContain("uptime");
    expect(detail.textContent).toContain("up 12 days");
    expect(screen.getByText("the grant was revoked")).toBeTruthy();
  });

  it("says so, in one line, where no session was recorded", async () => {
    core([], []);
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    expect(await screen.findByTestId("server-sessions-empty")).toBeTruthy();
  });

  it("loads older rows past the first hundred by cursor until the oldest", async () => {
    const stamp = (n: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, 0) - n * 60_000).toISOString();
    const first = Array.from({ length: 100 }, (_, i) => command(`a${i}`, { createdAt: stamp(i) }));
    const rest = Array.from({ length: 50 }, (_, i) => command(`b${i}`, { createdAt: stamp(100 + i) }));
    const calls = fakeCore((c) => {
      if (c.path.startsWith(`/projects/${P}/servers/commands`)) return { body: c.path.includes("before=CURSOR1") ? { commands: rest, nextCursor: null } : { commands: first, nextCursor: "CURSOR1" } };
      if (c.path.startsWith(`/projects/${P}/servers/sessions`)) return { body: { sessions: [] } };
      if (c.path === `/projects/${P}/servers/access-grants`) return { body: { grants: [] } };
      if (c.path === `/projects/${P}/members`) return { body: [{ userId: LAN, displayName: "Lan", email: "l@x.io" }] };
    if (c.path === `/projects/${P}/servers/hub/metrics`) return { body: { metrics: null } };
      return undefined;
    });
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    fireEvent.click(await screen.findByRole("button", { name: /Show all 100/ }));
    expect(await screen.findAllByTestId("server-event")).toHaveLength(100);
    fireEvent.click(await screen.findByTestId("server-history-older"));
    await vi.waitFor(() => expect(screen.getAllByTestId("server-event")).toHaveLength(150));
    expect(calls.some((c) => c.path.includes("before=CURSOR1"))).toBe(true);
    expect(screen.queryByTestId("server-history-older")).toBeNull();
  });
});

describe("what a drawer shows of a change (ISS-1847 c7)", () => {
  it("a set_command line shows the command ordered, and a deploy with nothing recorded says so (ISS-1847 c7)", async () => {
    core([
      command("c1", { action: "set_command", params: { target: "deployment/worker", command: ["php", "artisan", "queue:work", "--tries=3"] }, result: "[withheld: k8s set_command result, too long]", before: null, after: null }),
    ], []);
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    fireEvent.click(await screen.findByRole("button", { name: /Set command/ }));
    expect((await screen.findByTestId("ordered-command")).textContent).toBe("php artisan queue:work --tries=3");
  });

  it("a finished deploy with no before or after says Not recorded (ISS-1847 c7)", async () => {
    core([command("c2", { action: "deploy", before: null, after: null })], []);
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    fireEvent.click(await screen.findByRole("button", { name: /Deploy/ }));
    expect((await screen.findByTestId("not-recorded")).textContent).toBe("Not recorded");
  });
});

describe("the environment a command names (ISS-2245)", () => {
  it("labels each command with its service's environment, and says by name when nobody declared one", async () => {
    core([command("c1", { service: "stg-hub-api", serviceEnvironment: "stg" }), command("c2", { createdAt: "2026-12-01T09:00:00.000Z" })], []);
    renderWithQuery(<ServerHistoryScreen projectId={P} slug="forge" server="hub" />);
    const rows = await screen.findAllByTestId("server-event");
    expect(rows[0]?.textContent).toContain("stg-hub-api · stg");
    expect(rows[0]?.textContent).not.toContain("prod");
    expect(rows[1]?.textContent).toContain("api · Unknown (machine prod)");
  });
});
