import type { McpConsentView } from "@forge/contracts/mcp-auth";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { fakeCore, renderWithQuery } from "@/test/render";
import { ConsentForm } from "./components/consent-form";

vi.mock("@/providers/auth-provider", () => ({
  useAuth: () => ({ user: { id: "u-me", email: "me@forge.test", hasPassword: true, oauthProviders: ["oidc"] } }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const view: McpConsentView = {
  client: { id: "c1", name: "Claude Code", redirectHost: "127.0.0.1:43123", registeredAt: "2026-10-16T00:00:00Z" },
  requestedScopes: ["read"],
  menu: { permissions: ["issues:read"], accountOnly: [], explicit: [], full: "*" },
};

it("offers the linked provider beside the password to a user holding both (ISS-2106)", async () => {
  fakeCore((call) =>
    call.method === "POST" ? { status: 403, body: { code: "FRESH_AUTH_REQUIRED", message: "sign in again" } } : { body: [] },
  );
  renderWithQuery(<ConsentForm view={view} request={{ client_id: "c1" }} returnPath="/oauth/authorize" />);
  fireEvent.click(screen.getByRole("radio", { name: "All projects" }));
  fireEvent.click(screen.getByRole("radio", { name: "Full access" }));
  fireEvent.click(screen.getByRole("button", { name: "Allow" }));
  await waitFor(() => expect(screen.queryByLabelText(/password/i)).toBeTruthy());
  expect(screen.queryByRole("button", { name: "Continue with SSO" })).toBeTruthy();
});
