import { type ReactNode, useState } from "react";
import { cn } from "@/lib/utils/cn";

/**
 * Two lines at most, the whole text on hover, and a tap or a key that opens it in place, so a reader
 * without a pointer still reaches its last sentence.
 */
export function ClampedText({ text, children, className, testId }: { text: string; children: ReactNode; className?: string; testId?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      className={cn(
        "block cursor-text text-left focus-visible:outline-none focus-visible:shadow-focus",
        className,
        open ? "whitespace-pre-line" : "line-clamp-2 print:line-clamp-none",
      )}
      title={text}
      aria-expanded={open}
      onClick={() => setOpen((o) => !o)}
      data-testid={testId}
    >
      {children}
    </button>
  );
}
