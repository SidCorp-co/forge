// The Waiting-on cell of the Issues table: a mark for who, their name, a short act, and the long
// reason on hover (REQ-147 criterion 7). It never grows past its column: the line truncates.

import { WAITING_KIND_MARKS } from "@forge/contracts/standing";
import { WhoMark, type WaitingOnView } from "@/design";
import { useInterfaceLanguage } from "@/lib/i18n/interface-language";
import { saidView } from "@/lib/i18n/said";
import { waitingLabel } from "../waiting-words";

export function WaitingCell({ w: core }: { w: WaitingOnView }) {
  const w = saidView(core, useInterfaceLanguage());
  const mark = WAITING_KIND_MARKS[w.kind];
  const label = waitingLabel(w);
  return (
    <div className="flex min-w-0 max-w-56 items-center gap-1.5 text-12-5 text-muted" title={label.full} data-testid="waiting-on" data-kind={w.kind}>
      {mark === "none" ? null : <WhoMark kind={mark} who={w.who} />}
      <span className="truncate">
        <b className="font-semibold text-fg">{label.who}</b>
        {label.act ? ` · ${label.act}` : null}
      </span>
    </div>
  );
}
