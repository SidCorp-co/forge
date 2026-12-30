// A holder's input (ISS-1276): pointer, wheel and keys over the view, turned into `BoxInput` lines in
// the box's own coordinates normalised to 0..1 of what the view shows, and sent one per message on
// the input socket (`/ws/boxes/input`), which core validates, records as the person's act and
// forwards. Core closes the socket the moment the hold ends.

import type { BoxInput } from "@forge/contracts/box-wire";

const TEXT_CHARS = 500;
const clamp = (n: number) => Math.min(1, Math.max(0, n));

/** Where on the view a point falls, 0..1 each way. */
export function pointOn(rect: { left: number; top: number; width: number; height: number }, clientX: number, clientY: number) {
  return {
    x: rect.width > 0 ? clamp((clientX - rect.left) / rect.width) : 0,
    y: rect.height > 0 ? clamp((clientY - rect.top) / rect.height) : 0,
  };
}

const NAMED_KEYS = new Set(["Enter", "Backspace", "Tab", "Escape", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);

/** A key the box takes as a key, else null: text reaches it from the field's input events. */
export function keyInput(e: { key: string }): BoxInput | null {
  return NAMED_KEYS.has(e.key) ? { t: "key", key: e.key, action: "press" } : null;
}

/** Typed text as the box takes it: a line end is the Enter key, and no line carries more than the wire holds. */
export function textLines(text: string): BoxInput[] {
  const lines: BoxInput[] = [];
  for (const [i, part] of text.replace(/\r\n?/g, "\n").split("\n").entries()) {
    if (i > 0) lines.push({ t: "key", key: "Enter", action: "press" });
    const chars = Array.from(part);
    for (let at = 0; at < chars.length; at += TEXT_CHARS) lines.push({ t: "text", text: chars.slice(at, at + TEXT_CHARS).join("") });
  }
  return lines;
}

export interface InputSocket {
  send: (input: BoxInput) => boolean;
  close: () => void;
}

/** The holder's input socket, opened with the lines kept for it; `send` answers false once it has closed. */
export function openInput(url: string, refused: (why: string) => void, kept: readonly BoxInput[] = []): InputSocket {
  const ws = new WebSocket(url);
  const queued: string[] = kept.map((input) => JSON.stringify(input));
  ws.onopen = () => {
    for (const line of queued.splice(0)) ws.send(line);
  };
  ws.onmessage = (e: MessageEvent<string>) => {
    try {
      const m = JSON.parse(e.data) as { type?: string; detail?: string };
      if (m.type === "refused") refused(m.detail ?? "refused");
    } catch {
      // core sends only JSON on this socket
    }
  };
  ws.onclose = (e) => {
    if (e.code !== 1000) refused(e.reason || `socket closed (${e.code})`);
  };
  return {
    send: (input) => {
      const line = JSON.stringify(input);
      if (ws.readyState === WebSocket.OPEN) ws.send(line);
      else if (ws.readyState === WebSocket.CONNECTING) queued.push(line);
      else return false;
      return true;
    },
    close: () => ws.close(1000),
  };
}
