// The holder's hands on the box (ISS-1276 c5, ISS-2284 c121): over the live view, in its exact bounds, a
// clear text field that turns pointer, taps, wheel, keys and typed text into `BoxInput` lines on the input
// socket. A field takes focus on every platform and receives what an input method composes, so text
// is read from its input events, never guessed from a key; a closed socket is entered again with a
// fresh ticket and the line kept for it. Only the person holding the box gets this layer.

import type { BoxInput } from "@forge/contracts/box-wire";
import type { BoxRecord } from "@forge/contracts/boxes";
import { useQuery } from "@tanstack/react-query";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { useCopy } from "@/lib/i18n/interface-language";
import { boxSocketUrl } from "../api";
import { boxQueries } from "../queries";
import { type InputSocket, keyInput, openInput, pointOn, textLines } from "../view/input";

/** A drag sends at most this many moves a second. */
const MOVE_EVERY_MS = 33;

export function BoxInputLayer({ box, label, onInput }: { box: BoxRecord; label: string; onInput: () => void }) {
  const t = useCopy();
  const [round, setRound] = useState(0);
  const ticket = useQuery(boxQueries.ticket(box.id, "input", `${box.heldSince ?? ""}|${round}`));
  const url = ticket.data?.url ?? null;
  const socketRef = useRef<InputSocket | null>(null);
  const keptRef = useRef<BoxInput[]>([]);
  const [refused, setRefused] = useState<{ url: string; why: string } | null>(null);
  const pressedRef = useRef(false);
  const lastMoveRef = useRef(0);

  useEffect(() => {
    if (!url) return;
    const s = openInput(boxSocketUrl(url), (why) => setRefused({ url, why }), keptRef.current.splice(0));
    socketRef.current = s;
    return () => {
      socketRef.current = null;
      s.close();
    };
  }, [url]);

  const send = (input: BoxInput) => {
    const s = socketRef.current;
    if (s?.send(input) === false) {
      socketRef.current = null;
      keptRef.current.push(input);
      setRound((n) => n + 1);
    } else if (!s) keptRef.current.push(input);
    onInput();
  };
  const typed = (field: HTMLTextAreaElement) => {
    const text = field.value;
    field.value = "";
    for (const line of textLines(text)) send(line);
  };
  const at = (e: PointerEvent<HTMLElement>) => pointOn(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY);
  const why = (refused?.url === url ? refused.why : null) ?? (ticket.error ? ticket.error.message : null);

  return (
    <>
    <textarea
      aria-label={t("boxes.view.title", { box: label })}
      data-testid="box-input"
      autoCapitalize="off"
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      className="absolute inset-0 size-full cursor-crosshair resize-none touch-none overflow-hidden border-0 bg-transparent p-0 text-transparent caret-transparent outline-none selection:bg-transparent focus-visible:shadow-focus"
      onPointerDown={(e) => {
        e.currentTarget.focus();
        e.currentTarget.setPointerCapture(e.pointerId);
        pressedRef.current = true;
        send({ t: "pointer", action: "down", ...at(e) });
      }}
      onPointerMove={(e) => {
        if (!pressedRef.current || e.timeStamp - lastMoveRef.current < MOVE_EVERY_MS) return;
        lastMoveRef.current = e.timeStamp;
        send({ t: "pointer", action: "move", ...at(e) });
      }}
      onPointerUp={(e) => {
        pressedRef.current = false;
        send({ t: "pointer", action: "up", ...at(e) });
      }}
      onWheel={(e) => send({ t: "scroll", ...pointOn(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY), dx: Math.round(e.deltaX), dy: Math.round(e.deltaY) })}
      onKeyDown={(e) => {
        const input = e.nativeEvent.isComposing ? null : keyInput(e);
        if (!input) return;
        e.preventDefault();
        send(input);
      }}
      onInput={(e) => {
        if (!e.nativeEvent.isComposing) typed(e.currentTarget);
      }}
      onCompositionEnd={(e) => typed(e.currentTarget)}
      onPaste={(e) => {
        e.preventDefault();
        for (const line of textLines(e.clipboardData.getData("text/plain"))) send(line);
      }}
    />
    {why ? (
      <p role="alert" className="pointer-events-none absolute inset-x-0 bottom-0 bg-danger-3 px-3 py-1.5 text-12 text-danger-11" data-testid="box-input-refused">
        {t("boxes.input.failed", { why })}
      </p>
    ) : null}
    </>
  );
}
