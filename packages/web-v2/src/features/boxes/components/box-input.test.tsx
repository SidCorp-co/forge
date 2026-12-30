// ISS-2284 c121: a person holding a browser box types into it as they point at it.
// @direct-test-of packages/web-v2/src/features/boxes/view/input.ts

import { BOX_ROUTES, type BoxRecord } from "@forge/contracts/boxes";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boxCore, FakeSocket, routeOf } from "@/test/box-sockets";
import { BOX, projectBoxes } from "@/test/boxes";
import { renderWithQuery } from "@/test/render";
import { BoxInputLayer } from "./box-input";

const held = projectBoxes(Date.now(), true).find((b) => b.id === BOX.held) as BoxRecord;
const inputSockets = () => FakeSocket.opened.filter((s) => s.url.includes("/ws/boxes/input"));
const linesOf = (s: FakeSocket) => s.sent.map((l) => JSON.parse(l) as unknown);

async function heldLayer() {
  const calls = boxCore([held]);
  renderWithQuery(<BoxInputLayer box={held} label="ISS-7" onInput={() => undefined} />);
  const field = screen.getByTestId("box-input");
  vi.spyOn(field, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200, x: 0, y: 0, toJSON: () => ({}) });
  field.setPointerCapture = () => undefined;
  await waitFor(() => expect(inputSockets()).toHaveLength(1));
  const socket = inputSockets()[0];
  act(() => {
    socket.readyState = 1;
    socket.onopen?.();
  });
  return { field: field as HTMLTextAreaElement, socket, calls };
}

beforeEach(() => {
  FakeSocket.opened = [];
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => vi.unstubAllGlobals());

describe("a held box takes what its holder types", () => {
  it("sends the click, typed letters, a composed Vietnamese letter, named keys and pasted lines, in order", async () => {
    const { field, socket } = await heldLayer();
    fireEvent.pointerDown(field, { pointerId: 1, clientX: 200, clientY: 100 });
    fireEvent.pointerUp(field, { pointerId: 1, clientX: 200, clientY: 100 });
    expect(document.activeElement).toBe(field);
    fireEvent.input(field, { target: { value: "a" } });
    fireEvent.compositionStart(field);
    fireEvent.input(field, { target: { value: "\u00ea" }, isComposing: true });
    fireEvent.compositionEnd(field, { target: { value: "\u1ebf" } });
    fireEvent.input(field, { target: { value: "" } });
    fireEvent.keyDown(field, { key: "Backspace" });
    fireEvent.keyDown(field, { key: "x", isComposing: true });
    fireEvent.paste(field, { clipboardData: { getData: () => "me@x.vn\nok" } });
    expect(linesOf(socket)).toEqual([
      { t: "pointer", action: "down", x: 0.5, y: 0.5 },
      { t: "pointer", action: "up", x: 0.5, y: 0.5 },
      { t: "text", text: "a" },
      { t: "text", text: "\u1ebf" },
      { t: "key", key: "Backspace", action: "press" },
      { t: "text", text: "me@x.vn" },
      { t: "key", key: "Enter", action: "press" },
      { t: "text", text: "ok" },
    ]);
    expect(field.value).toBe("");
  });

  it("enters again with a fresh ticket where its socket closed, and carries the line typed into the gap", async () => {
    const { field, socket, calls } = await heldLayer();
    socket.readyState = 3;
    fireEvent.input(field, { target: { value: "b" } });
    await waitFor(() => expect(inputSockets()).toHaveLength(2));
    const again = inputSockets()[1];
    act(() => {
      again.readyState = 1;
      again.onopen?.();
    });
    expect(linesOf(again)).toEqual([{ t: "text", text: "b" }]);
    expect(calls.filter((c) => c.method === "POST" && c.path === routeOf(BOX_ROUTES.ticket, BOX.held))).toHaveLength(2);
  });
});
