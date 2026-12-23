import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeCore, renderWithQuery } from "@/test/render";
import { TokenCreateForm } from "./components/token-create-form";
import { TokenProjects } from "./components/token-projects";
import type { PatMenu, PatToken } from "./types";

// REQ-27 BC-4 (the owner's ruling of 2026-10-08): the token screen says what Full means in one line,
// and a named grant can pick the approvals as well as the route groups, as `GET /api/pat` lists them.

const me = vi.hoisted(() => ({ user: { id: "u-me", hasPassword: true, oauthProviders: [] as string[] } }));
vi.mock("@/providers/auth-provider", () => ({ useAuth: () => me }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  me.user = { ...me.user, hasPassword: true, oauthProviders: [] };
});

const MENU: PatMenu = {
  permissions: ["issues:read", "projects:write"],
  explicit: ["suggestions.approve", "releases.approve"],
  full: "*",
};

function renderForm() {
  const calls = fakeCore((call) => {
    if (call.method === "GET" && call.path === "/projects") return { body: [] };
    if (call.method === "POST" && call.path === "/pat") return { status: 201, body: { ...(call.body as object), id: "t-1", plaintext: "x" } };
    return undefined;
  });
  renderWithQuery(<TokenCreateForm tokens={[]} menu={MENU} onCreated={() => {}} />);
  return calls;
}

describe("the token screen says what Full means (REQ-27 BC-4)", () => {
  it("names Full as everything the role can do, approvals included", () => {
    renderForm();
    expect(screen.getByRole("radio", { name: "Full access" })).toBeTruthy();
  });

  it("lets a named grant pick an approval beside a route group, and sends both", async () => {
    const calls = renderForm();
    fireEvent.change(screen.getByPlaceholderText("e.g. CI deploy token"), { target: { value: "approver" } });
    fireEvent.click(screen.getByRole("radio", { name: "Only the permissions I pick" }));
    expect(screen.getByText("Approvals and other named acts")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "projects:write" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "suggestions.approve" }));
    fireEvent.click(screen.getByRole("button", { name: /Create token/ }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/pat")).toBe(true));
    const sent = calls.find((c) => c.method === "POST" && c.path === "/pat")?.body as { permissions: string[] };
    expect(sent.permissions).toEqual(["projects:write", "suggestions.approve"]);
  });

  it("sends Full alone when Full is chosen", async () => {
    const calls = renderForm();
    fireEvent.change(screen.getByPlaceholderText("e.g. CI deploy token"), { target: { value: "full" } });
    fireEvent.click(screen.getByRole("radio", { name: "Full access" }));
    expect(screen.queryByRole("checkbox", { name: "suggestions.approve" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Create token/ }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/pat")).toBe(true));
    const sent = calls.find((c) => c.method === "POST" && c.path === "/pat")?.body as { permissions: string[] };
    expect(sent.permissions).toEqual(["*"]);
  });
});

const STALE = { status: 403, body: { code: "FRESH_AUTH_REQUIRED", message: "sign in again" } };
const TOKEN = { id: "t-1", name: "ci", boundProjectId: null, projectIds: ["p-1", "p-2"] } as PatToken;

function askToCreate() {
  fakeCore((call) => (call.method === "POST" ? STALE : { body: [] }));
  renderWithQuery(<TokenCreateForm tokens={[]} menu={MENU} onCreated={() => {}} />);
  fireEvent.change(screen.getByPlaceholderText("e.g. CI deploy token"), { target: { value: "ci" } });
  fireEvent.click(screen.getByRole("radio", { name: "Full access" }));
  fireEvent.click(screen.getByRole("button", { name: /Create token/ }));
}

function askToRemoveAProject() {
  fakeCore((call) => (call.method === "PATCH" ? STALE : { body: [] }));
  renderWithQuery(<TokenProjects token={TOKEN} projects={[]} />);
  const [first] = screen.getAllByRole("button", { name: "Remove" });
  if (first) fireEvent.click(first);
}

describe.each([
  { form: "creating a token", ask: askToCreate },
  { form: "changing a token's projects", ask: askToRemoveAProject },
])("$form after the sign-in went stale (ISS-2106)", ({ ask }) => {
  const password = () => screen.queryByPlaceholderText("Your account password");
  const sso = () => screen.queryByRole("button", { name: "Continue with SSO" });

  it("offers the linked provider beside the password to a user holding both", async () => {
    me.user = { ...me.user, hasPassword: true, oauthProviders: ["oidc"] };
    ask();
    await waitFor(() => expect(password()).toBeTruthy());
    expect(sso()).toBeTruthy();
  });

  it("offers the password alone to a user with no linked provider", async () => {
    ask();
    await waitFor(() => expect(password()).toBeTruthy());
    expect(screen.queryByText("Re-authenticate")).toBeNull();
  });

  it("offers the provider alone to a user with no password", async () => {
    me.user = { ...me.user, hasPassword: false, oauthProviders: ["oidc"] };
    ask();
    await waitFor(() => expect(sso()).toBeTruthy());
    expect(password()).toBeNull();
  });
});
