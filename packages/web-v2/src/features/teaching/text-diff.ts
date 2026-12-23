// Two versions of a prose text set against each other: by line, then by word inside a line that was
// reworded, since a paragraph is one line and a word changed in it must not read as a paragraph replaced.

export type Mark = "same" | "removed" | "added";
export interface Part {
  mark: Mark;
  text: string;
}
/** A line of the comparison: kept, removed, added, reworded in part, or a run of kept lines left out. */
export type DiffLine = { kind: Mark; parts: Part[] } | { kind: "reworded"; parts: Part[] } | { kind: "gap"; lines: number };

/** The longest common subsequence of `a` and `b`, told as one ordered run of parts. */
function compare(a: readonly string[], b: readonly string[]): Part[] {
  const width = b.length + 1;
  const len = new Uint32Array((a.length + 1) * width);
  const at = (i: number, j: number) => len[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) len[i * width + j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const out: Part[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ mark: "same", text: a[i++] });
      j++;
    } else if (i < a.length && (j >= b.length || at(i + 1, j) >= at(i, j + 1))) out.push({ mark: "removed", text: a[i++] });
    else out.push({ mark: "added", text: b[j++] });
  }
  return out;
}

const words = (line: string) => line.match(/\s+|[^\s]+/g) ?? [];

/** Neighbouring parts of one mark joined, so a changed phrase is one mark. */
function joined(parts: readonly Part[]): Part[] {
  const out: Part[] = [];
  for (const p of parts) {
    const last = out.at(-1);
    if (last?.mark === p.mark) last.text += p.text;
    else out.push({ ...p });
  }
  return out;
}

/** How much of the shorter line both share before it reads as one line reworded, or added to, rather than two lines. */
const REWORDED_SHARE = 0.6;

function reworded(before: string, after: string): DiffLine | null {
  const parts = compare(words(before), words(after));
  const kept = parts.reduce((n, p) => n + (p.mark === "same" ? p.text.length : 0), 0);
  return kept / Math.max(Math.min(before.length, after.length), 1) >= REWORDED_SHARE ? { kind: "reworded", parts: joined(parts) } : null;
}

const whole = (kind: Mark, text: string): DiffLine => ({ kind, parts: [{ mark: kind, text }] });

/** A run of removed lines beside the run of added lines that took its place, paired in order. */
function replaced(removed: readonly string[], added: readonly string[]): DiffLine[] {
  const out: DiffLine[] = [];
  for (let i = 0; i < Math.max(removed.length, added.length); i++) {
    const was = removed[i];
    const now = added[i];
    const one = was !== undefined && now !== undefined ? reworded(was, now) : null;
    if (one) out.push(one);
    else out.push(...(was === undefined ? [] : [whole("removed", was)]), ...(now === undefined ? [] : [whole("added", now)]));
  }
  return out;
}

const CONTEXT = 1;

/** Kept lines further than `CONTEXT` from a change, folded into one gap. */
function folded(lines: readonly DiffLine[]): DiffLine[] {
  const near = new Set<number>();
  for (const [i, l] of lines.entries()) if (l.kind !== "same") for (let k = i - CONTEXT; k <= i + CONTEXT; k++) near.add(k);
  const out: DiffLine[] = [];
  for (const [i, l] of lines.entries()) {
    const last = out.at(-1);
    if (near.has(i)) out.push(l);
    else if (last?.kind === "gap") last.lines++;
    else out.push({ kind: "gap", lines: 1 });
  }
  return out;
}

export function diffText(before: string, after: string): DiffLine[] {
  const out: DiffLine[] = [];
  let removed: string[] = [];
  let added: string[] = [];
  const flush = () => {
    out.push(...replaced(removed, added));
    removed = [];
    added = [];
  };
  // blank lines only space the text: a reader compares what is written
  const written = (s: string) => s.split("\n").filter((l) => l.trim() !== "");
  for (const p of compare(written(before), written(after))) {
    if (p.mark === "removed") removed.push(p.text);
    else if (p.mark === "added") added.push(p.text);
    else {
      flush();
      out.push(whole("same", p.text));
    }
  }
  flush();
  return folded(out);
}
