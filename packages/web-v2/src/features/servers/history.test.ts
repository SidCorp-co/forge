import type { ServerAccessGrantView, ServerCommandView } from "@forge/contracts/servers";
import { SERVER_ACCESS_ACTIONS, SERVER_COMMAND_STATES } from "@forge/contracts/servers";
import { describe, expect, it } from "vitest";
import copy from "@/lib/i18n/copy/servers.json";
import { figuresOf, historyOf } from "./history";

const command = (over: Partial<ServerCommandView>): ServerCommandView => ({
  id: "c1",
  projectId: "p",
  server: "hub",
  service: "api",
  environment: "prod",
  serviceEnvironment: "unknown",
  action: "restart",
  params: {},
  state: "succeeded",
  mode: "approved",
  actor: { id: "u", name: "Ana", agency: "human" },
  approver: null,
  decisionNote: null,
  grantId: null,
  before: null,
  after: null,
  result: "restarted",
  exitCode: null,
  read: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  decidedAt: null,
  finishedAt: null,
  ...over,
});

const grant = (over: Partial<ServerAccessGrantView>): ServerAccessGrantView => ({
  id: "g1",
  projectId: "p",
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
  standing: null,
  use: null,
  ...over,
});

describe("historyOf", () => {
  it("shows a deploy's ordered script and version, and nothing for a deploy that names neither", () => {
    const [named] = historyOf("hub", [command({ action: "deploy", params: { script: "deploy", version: "v0.0.1-c7" }, state: "failed" })], []);
    expect(named?.ordered).toBe("deploy v0.0.1-c7");
    const [bare] = historyOf("hub", [command({ action: "deploy", params: {} })], []);
    expect(bare?.ordered).toBeNull();
  });

  it("merges commands and grants of one machine, newest first, and leaves other machines out", () => {
    const rows = historyOf("hub", [command({}), command({ id: "c2", server: "mail-01" })], [grant({}), grant({ id: "g2", server: "sso" })]);
    expect(rows.map((r) => r.key)).toEqual(["grant:g1", "command:c1"]);
  });

  it("lists a credential once: its issue line in the ledger is left out, its revoke line is not", () => {
    const rows = historyOf(
      "hub",
      [
        command({ id: "i", action: "grant_access", params: { grantId: "g1" } }),
        command({ id: "r", action: "revoke_access", params: { grantId: "g1" } }),
        command({ id: "o", action: "grant_access", params: { grantId: "gone" } }),
      ],
      [grant({})],
    );
    expect(rows.map((r) => r.key).sort()).toEqual(["command:o", "command:r", "grant:g1"]);
  });

  it("counts waiting, failed and open access, and names the last time", () => {
    const rows = historyOf(
      "hub",
      [command({ id: "a", state: "waiting_approval" }), command({ id: "b", state: "failed", createdAt: "2026-12-01T09:00:00.000Z" }), command({ id: "c", state: "rejected", createdAt: "2026-12-01T08:00:00.000Z" })],
      [grant({}), grant({ id: "g2", state: "expired", createdAt: "2026-12-01T07:00:00.000Z" })],
    );
    expect(figuresOf(rows)).toEqual({ total: 5, waiting: 1, failed: 2, open: 1, last: "2026-12-01T11:00:00.000Z" });
  });

  it("an untouched machine has no rows and no last time", () => {
    expect(figuresOf(historyOf("hub", [], []))).toEqual({ total: 0, waiting: 0, failed: 0, open: 0, last: null });
  });
});

describe("the words of a history row (ISS-1960 c6)", () => {
  it("has a label for every action the ledger can hold, the broker and access ones included", () => {
    const en = copy.en as Record<string, string>;
    for (const a of SERVER_ACCESS_ACTIONS) expect(en[`servers.what.${a}`], a).toBeTruthy();
    for (const a of ["broker_deploy", "broker_logs", "broker_denied", "set_approvers"]) expect(en[`servers.what.${a}`], a).toBeTruthy();
  });

  it("has a label for every command state", () => {
    const en = copy.en as Record<string, string>;
    for (const st of SERVER_COMMAND_STATES) expect(en[`servers.state.${st}`], st).toBeTruthy();
  });

  it("reads each order by what its row says, never claiming an Auto grant it cannot show", () => {
    const how = (over: Partial<ServerCommandView>) => historyOf("hub", [command(over)], [])[0]?.mode;
    expect(how({ state: "waiting_approval", mode: "approved", approver: null })).toBe("waiting");
    expect(how({ state: "approved", mode: "approved", approver: { id: "a", name: "Lan" } })).toBe("approved");
    expect(how({ state: "succeeded", mode: "approved", approver: null })).toBeNull();
    expect(how({ state: "succeeded", mode: "auto", approver: null, grantId: "g1" })).toBe("auto");
    expect(how({ state: "succeeded", mode: "immediate" })).toBe("immediate");
    const [named] = historyOf("hub", [command({ mode: "approved", approver: { id: "a", name: "Lan" } })], []);
    expect(named?.approver).toBe("Lan");
  });

  it("has a label for every how a row can read", () => {
    const en = copy.en as Record<string, string>;
    for (const m of ["immediate", "approved", "auto", "waiting"]) expect(en[`servers.mode.${m}`], m).toBeTruthy();
  });
});
