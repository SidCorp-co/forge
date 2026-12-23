// A room receiver is one row for its channel (ISS-2118): its time is the newest turn's own working time,
// created to delivered, never the session's lifetime to idle close, and its turns open under the row.
import { useElapsed } from "@/design";
import { useCopy, useTimeFormat } from "@/lib/i18n/interface-language";
import type { ReceiverView } from "../types";

/** The row's duration: the working turn's elapsed time, else the newest delivered turn's working time. */
function useReceiverDuration(receiver: ReceiverView): string {
  const time = useTimeFormat();
  const start = receiver.working && receiver.lastTurn ? new Date(receiver.lastTurn.at).getTime() : undefined;
  const elapsed = useElapsed(start, start !== undefined);
  if (start !== undefined) return elapsed;
  const ms = receiver.lastTurn?.workingMs;
  return ms != null ? time.duration(ms) : "—";
}

export function ReceiverTurnsToggle({ receiver, open, onToggle }: { receiver: ReceiverView; open: boolean; onToggle: () => void }) {
  const t = useCopy();
  const time = useTimeFormat();
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-label={t("sessions.receiver.turns")}
      title={t("sessions.receiver.turns")}
      className="min-h-11 min-w-11 text-right hover:text-fg focus-visible:outline-none"
      data-testid="receiver-turns-toggle"
    >
      {time.number(receiver.turns)} {open ? "▾" : "▸"}
    </button>
  );
}

export function ReceiverTurnList({ receiver }: { receiver: ReceiverView }) {
  const t = useCopy();
  const time = useTimeFormat();
  const first = receiver.turns - receiver.turnLog.length + 1;
  return (
    <ol className="sticky left-0 flex w-max max-w-80 flex-wrap gap-x-4 gap-y-1 py-1 pl-6 font-mono text-12 text-muted" data-testid="receiver-turns">
      {receiver.turnLog.map((turn, i) => (
        <li key={turn.at} title={time.dateTime(turn.at)}>
          {t("sessions.receiver.turn", { n: first + i })} · {turn.workingMs != null ? time.duration(turn.workingMs) : t("sessions.receiver.working")}
        </li>
      ))}
    </ol>
  );
}

export function ReceiverDuration({ receiver }: { receiver: ReceiverView }) {
  return <>{useReceiverDuration(receiver)}</>;
}
