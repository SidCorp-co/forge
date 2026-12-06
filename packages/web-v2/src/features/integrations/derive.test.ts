/**
 * A card's key names its provider, and its status reads as one directory state (the capability
 * defaults lost `structuredRollback` with the rollback paths, ISS-1638).
 *
 * @direct-test-of packages/web-v2/src/features/integrations/derive.ts
 */

import { describe, expect, it } from "vitest";
import { cardProvider, deriveDirectoryStatus } from "./derive";

describe("integration card derivation", () => {
  it("maps an environment-suffixed key and a bare one to the same provider", () => {
    expect(cardProvider("coolify:production")).toBe("coolify");
    expect(cardProvider("coolify")).toBe("coolify");
  });

  it("reads a reauth health as needs_reauth whatever the status, and an open breaker as degraded", () => {
    expect(deriveDirectoryStatus({ status: "connected", meta: { lastHealthStatus: "needs_reauth" } } as never)).toBe("needs_reauth");
    expect(deriveDirectoryStatus({ status: "connected", meta: { breakerOpen: true } } as never)).toBe("degraded");
    expect(deriveDirectoryStatus({ status: "connected" } as never)).toBe("connected");
  });
});
