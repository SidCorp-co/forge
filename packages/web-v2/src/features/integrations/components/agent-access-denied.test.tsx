// Who may change the agent grant shows on hover; no line of the page says it (REQ-43 BC-4, ISS-496).
// @direct-test-of packages/web-v2/src/features/integrations/components/agent-access-control.tsx
// @direct-test-of packages/web-v2/src/features/integrations/components/release-runner-field.tsx

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AgentAccessChoice } from "./agent-access-control";
import { Editor } from "./release-runner-field";

afterEach(() => cleanup());

describe("the agent access switch for someone who may not change it", () => {
  it("is disabled, says nothing of who may on the page, and keeps it as the hover", () => {
    const { container } = render(<AgentAccessChoice value="all" onChange={() => {}} pathKind="direct-mcp" canEdit={false} disabledReason="integrations.access.deniedDirect" />);
    expect(screen.getByRole("switch")).toHaveAttribute("aria-disabled", "true");
    expect(container.textContent, "the page explains who may change the switch").not.toMatch(/owner|admin/i);
    expect(container.querySelector("[title]")).toHaveAttribute("title", "Owner or admin only.");
  });
});

describe("the release runner field for someone who may not change it", () => {
  it("draws the label and keeps who may change it as the hover, not a line", () => {
    const { container } = render(
      <Editor declared="box-1" canEdit={false} disabledReason="integrations.releaseRunner.deniedConnection" none="integrations.releaseRunner.noneBinding" busy={false} failure={null} onSave={() => {}} onClear={() => {}} />,
    );
    expect(container.textContent).toContain("box-1");
    expect(container.textContent, "the page explains who may change the label").not.toMatch(/owner|admin/i);
    expect(container.querySelector("[title]")?.getAttribute("title")).toMatch(/owner/);
  });
});
