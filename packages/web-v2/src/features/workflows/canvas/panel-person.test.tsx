// REQ-43 BC-7 (ISS-496, judged at dev.1004): a step's drawer on a person's page printed what an agent
// wrote into the design verbatim, "IDEA_OFFER_ITEM_UNKNOWN" and "project.write" among it. The person's
// view drops each line holding a code or a field name; the Developer view reads it as written.
//
// @direct-test-of packages/web-v2/src/features/workflows/canvas/panel.tsx

import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { productCopy } from "@/lib/i18n/product-copy";
import { type Canvas, readCanvas } from "./model";
import { CanvasDetail } from "./panel";

const doc = {
  title: "T",
  summary: "",
  kind: "flow",
  steps: [
    {
      id: "a",
      title: "Offer",
      after: [],
      node: {
        permissions: ["project.write", "May offer a preview"],
        tests: ["Refuses IDEA_OFFER_ITEM_UNKNOWN", "Offers one preview"],
        conditions: [
          { when: "the item is unknown", result: "IDEA_OFFER_ITEM_UNKNOWN" },
          { when: "the item is known", result: "offer it" },
        ],
      },
    },
  ],
  edges: [],
  flow: [],
} as unknown as Canvas["doc"];
const canvas = readCanvas(doc, null, productCopy("en"));
const props = { canvas, selection: { step: "a" }, walk: null, decision: null, onClose: () => {}, onWalk: () => {}, onStep: () => {}, onEdge: () => {} };

afterEach(() => window.history.replaceState(null, "", "/"));

describe("the step drawer reads agent-written lines as a person does", () => {
  it("drops the line that holds a code or a field name, and keeps the rest", () => {
    render(<CanvasDetail {...props} />);
    const panel = screen.getByTestId("workflow-panel");
    expect(panel).not.toHaveTextContent(/IDEA_OFFER_ITEM_UNKNOWN|project\.write/);
    expect(panel).toHaveTextContent("May offer a preview");
    expect(panel).toHaveTextContent("Offers one preview");
    expect(panel).toHaveTextContent("the item is known");
    expect(panel).not.toHaveTextContent("the item is unknown");
  });

  it("shows the lines as written in the Developer view", () => {
    window.history.replaceState(null, "", "/?view=developer");
    render(<CanvasDetail {...props} />);
    expect(screen.getByTestId("workflow-panel")).toHaveTextContent(/IDEA_OFFER_ITEM_UNKNOWN/);
    expect(screen.getByTestId("workflow-panel")).toHaveTextContent("project.write");
  });
});
