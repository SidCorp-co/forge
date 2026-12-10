import { useRecordView } from "@/design";
import { personText } from "./person-text";

/**
 * Text as the current view reads it: verbatim in the Developer view, through `personText` in a
 * person's (REQ-43 BC-7). Every surface drawing agent-written or core-written text goes through this.
 */
export function usePersonText(): (text: string | null | undefined) => string | null {
  const [view] = useRecordView();
  return (text) => (view === "developer" ? (text ?? null) : personText(text));
}
