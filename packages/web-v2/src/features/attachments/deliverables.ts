// What an item's files are, read from the record: the kind of each, and for a picture its group and
// label. The record holds no caption or group, so both come from the file's name (`option-a-mobile.png`
// is Mobile, Option A); a name that says neither keeps its own words. A file it cannot place is
// "earlier", never dropped.

export interface DeliverableRow {
  id: string;
  name: string;
  mime: string;
  size: number;
  url: string;
  createdAt: string;
}

export type FileKind = "image" | "page" | "pdf" | "other";
export type Side = "mobile" | "desktop" | "tablet";

/** The mime says what a file is; an html stored as text/plain before ISS-1569 is read by its extension. */
export function kindOf(row: Pick<DeliverableRow, "mime" | "name">): FileKind {
  if (row.mime.startsWith("image/")) return "image";
  if (row.mime === "text/html" || /\.html?$/i.test(row.name)) return "page";
  if (row.mime === "application/pdf") return "pdf";
  return "other";
}

const SIDES: Side[] = ["mobile", "desktop", "tablet"];

export function sideOf(name: string): Side | null {
  const hit = /(mobile|desktop|tablet)/i.exec(name)?.[1]?.toLowerCase();
  return SIDES.find((s) => s === hit) ?? null;
}

/** "option-a-mobile.png" and "optionB_desktop.png" name an option letter; "options-mobile.html" names none. */
export function optionOf(name: string): string | null {
  const spaced = /option[-_ ]+([a-z])(?![a-z])/i.exec(name)?.[1];
  const joined = /option([A-Z])(?![a-z])/.exec(name)?.[1];
  return (spaced ?? joined)?.toUpperCase() ?? null;
}

/** A readable name from a file name: no extension, no hash or long number, the group word dropped, at most three words. */
export function plainName(name: string): string {
  const words = name
    .replace(/\.[a-z0-9]+$/i, "")
    .split(/[-_\s]+/)
    .filter((w) => w && !/^(?=.*\d)[0-9a-f]{6,}$/i.test(w) && !/^\d{5,}$/.test(w) && !/^(mobile|desktop|tablet)$/i.test(w));
  return words.slice(0, 3).join(" ");
}

export interface GalleryItem {
  row: DeliverableRow;
  option: string | null;
  side: Side | null;
}

export interface GalleryGroup {
  side: Side | null;
  items: GalleryItem[];
}

export interface Gallery {
  groups: GalleryGroup[];
  /** Superseded: pictures that name no group, and an older picture of an option a newer one holds. */
  earlier: GalleryItem[];
  /** True where the names gave groups; false where every picture is simply shown. */
  grouped: boolean;
}

const newestFirst = (a: DeliverableRow, b: DeliverableRow) => b.createdAt.localeCompare(a.createdAt);

export function galleryOf(images: DeliverableRow[]): Gallery {
  const items: GalleryItem[] = images.map((row) => ({ row, option: optionOf(row.name), side: sideOf(row.name) }));
  const placed = items.filter((i) => i.option || i.side);
  if (placed.length === 0) return { groups: [{ side: null, items: [...items].sort((a, b) => newestFirst(a.row, b.row)) }], earlier: [], grouped: false };

  const earlier = items.filter((i) => !(i.option || i.side));
  const seen = new Set<string>();
  const current: GalleryItem[] = [];
  for (const item of [...placed].sort((a, b) => newestFirst(a.row, b.row))) {
    const key = `${item.side ?? ""}/${item.option ?? item.row.name}`;
    if (seen.has(key)) earlier.push(item);
    else {
      seen.add(key);
      current.push(item);
    }
  }

  const sides = [...new Set(current.map((i) => i.side))];
  const newest = (side: Side | null) => current.filter((i) => i.side === side).map((i) => i.row.createdAt).sort().at(-1) ?? "";
  const rank = (side: Side | null) => (side === null ? SIDES.length : SIDES.indexOf(side));
  sides.sort((a, b) => newest(b).localeCompare(newest(a)) || rank(a) - rank(b));
  const groups = sides.map((side) => ({
    side,
    items: current.filter((i) => i.side === side).sort((a, b) => (a.option ?? a.row.name).localeCompare(b.option ?? b.row.name)),
  }));
  return { groups, earlier: earlier.sort((a, b) => newestFirst(a.row, b.row)), grouped: true };
}

/** A viewer tab per page and pdf, newest first (pages before a pdf made at the same moment). */
export function viewerFiles(rows: DeliverableRow[]): DeliverableRow[] {
  const kind = (r: DeliverableRow) => (kindOf(r) === "page" ? 0 : 1);
  const side = (r: DeliverableRow) => SIDES.indexOf(sideOf(r.name) ?? "tablet");
  return rows
    .filter((r) => kindOf(r) === "page" || kindOf(r) === "pdf")
    .sort((a, b) => newestFirst(a, b) || kind(a) - kind(b) || side(a) - side(b) || a.name.localeCompare(b.name));
}
