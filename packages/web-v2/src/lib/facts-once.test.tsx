import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FactsOnce, factKey, useFactOnce } from "./facts-once";

const WHY = "a person with database access reads job 8f9b7d09 rows";
function Line({ text, id, rank }: { text: string; id: string; rank?: number }) {
  const once = useFactOnce(text, rank);
  return once ? <p data-testid={id}>{text}</p> : null;
}

describe("each fact once per page (REQ-43 BC-5)", () => {
  it("draws a fact where it first appears and leaves a repeat out, whatever words lead it", () => {
    render(
      <FactsOnce>
        <Line id="now" text={`Master · resume once: ${WHY}`} />
        <Line id="banner" text={`Master · resume once: ${WHY}`} />
        <Line id="answered" text={`Its question was answered, and the answer says it still waits: ${WHY}`} />
        <Line id="hold" text={`Still waits: ${WHY}`} />
        <Line id="other" text="Master owes it since 2026-11-26." />
      </FactsOnce>,
    );
    expect(screen.getByTestId("now")).toBeInTheDocument();
    for (const id of ["banner", "answered", "hold"]) expect(screen.queryByTestId(id)).toBeNull();
    expect(screen.getByTestId("other")).toBeInTheDocument();
  });

  it("keeps the first owner across a re-render and draws everything outside a provider", () => {
    const tree = (
      <FactsOnce>
        <Line id="a" text={`Still waits: ${WHY}`} />
        <Line id="b" text={`Still waits: ${WHY}`} />
      </FactsOnce>
    );
    const { rerender } = render(tree);
    rerender(tree);
    expect(screen.getByTestId("a")).toBeInTheDocument();
    expect(screen.queryByTestId("b")).toBeNull();
  });

  it("lets a lower-ranked draw that arrives later take the fact over", () => {
    const { rerender } = render(
      <FactsOnce>
        <Line id="card" text={`Still waits: ${WHY}`} />
      </FactsOnce>,
    );
    expect(screen.getByTestId("card")).toBeInTheDocument();
    rerender(
      <FactsOnce>
        <Line id="card" text={`Still waits: ${WHY}`} />
        <Line id="now" rank={0} text={`Master · resume once: ${WHY}`} />
      </FactsOnce>,
    );
    expect(screen.getByTestId("now")).toBeInTheDocument();
    expect(screen.queryByTestId("card")).toBeNull();
  });

  it("reads a short line whole, so two different short lines are two facts", () => {
    expect(factKey("Needs: yes")).not.toBe(factKey("Needs: no"));
  });
});
