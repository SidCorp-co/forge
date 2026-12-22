// The one chokepoint for text an agent or core wrote, on a person's page (REQ-43 BC-7). A person
// reads state in plain words; a code, a path, a sha, an id, a field name or a lease name is the
// Developer view's. `personText` drops every sentence that holds one, and `null` says nothing
// readable is left, so a caller draws no empty stub. The Developer view reads the text as written.

/** Each shape a person's page never shows, named so a refusal and a test can say which. */
export const PERSON_REFUSED = [
  { name: "code", pattern: /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/ },
  { name: "uuid", pattern: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i },
  { name: "sha", pattern: /\b(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/ },
  { name: "path", pattern: /(?:^|[\s("'`])(?:~|\.{1,2})?\/[\w.@-]+(?:\/[\w.@-]+)+|\b[\w@-]+(?:\/[\w.@-]+)+\.[A-Za-z]{1,5}\b/ },
  { name: "dotted field", pattern: /\b[a-z][A-Za-z0-9]+(?:\.[a-z][A-Za-z0-9]+)+\b/ },
  { name: "snake field", pattern: /\b[a-z]+(?:_[a-z0-9]+)+\b/ },
  { name: "field name", pattern: /\b[a-z]{2,}(?:[A-Z][a-z0-9]+)+\b/ },
  { name: "lease or runner name", pattern: /\bforge-[a-z]+(?:-[a-z0-9]+)+\b|\b[a-z]+-[a-z]+-\d+\b/ },
  { name: "code span", pattern: /`[^`]*[_./()-][^`]*`/ },
] as const;

/** The first shape of `PERSON_REFUSED` that `text` holds, or null. */
export function refusedShape(text: string): string | null {
  return PERSON_REFUSED.find(({ pattern }) => pattern.test(text))?.name ?? null;
}

/** A line split into its sentences, each kept with its closing punctuation. */
function sentencesOf(line: string): string[] {
  return line.split(/(?<=[.!?])\s+(?=[A-Z"“(])/).filter((s) => s.trim() !== "");
}

/**
 * `text` for a person: each sentence holding a code, path, sha, id, field name or lease name is
 * dropped; null where none is left. Blank lines between paragraphs survive, so prose keeps its shape.
 */
export function personText(text: string | null | undefined): string | null {
  if (!text) return null;
  const lines = text.split("\n").map((line) => sentencesOf(line).filter((s) => refusedShape(s) === null).join(" "));
  const kept = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return kept === "" ? null : kept;
}

/** A record's fields a person never reads: the commit and the files it cites, and who judged it from where. */
const RECORD_FIELDS_FOR_DEVELOPERS = new Set(["commit", "evidence", "covers", "judge", "judge-from", "without-clip", "probe"]);

interface RecordFields {
  readonly lead: string | null;
  readonly fields: readonly { readonly key: string; readonly value: string; readonly over: number }[];
}

/** A `forge-record` as a person reads it: its lead and each field through `personText`, a field of the Developer's or with nothing readable left dropped, none folded. */
export function personRecord<R extends RecordFields>(record: R): R {
  const fields = record.fields.flatMap((f) => {
    const value = RECORD_FIELDS_FOR_DEVELOPERS.has(f.key) ? null : personText(f.value);
    return value === null ? [] : [{ ...f, value, over: 0 }];
  });
  return { ...record, lead: personText(record.lead), fields };
}
