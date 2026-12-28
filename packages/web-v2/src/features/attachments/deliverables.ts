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
const SIDE_WORD: Record<string, Side> = { mobile: "mobile", phone: "mobile", iphone: "mobile", android: "mobile", desktop: "desktop", tablet: "tablet", ipad: "tablet" };

/** The group a file name says, its first group word: a phone sheet named for the phone is Mobile, never Desktop. */
export function sideOf(name: string): Side | null {
  const hit = /(mobile|desktop|tablet|iphone|android|phone|ipad)/i.exec(name)?.[1]?.toLowerCase();
  return hit ? (SIDE_WORD[hit] ?? null) : null;
}

/** The group a picture's own shape gives, only where its name says none: a tall picture is a phone's, a wide one a desktop's. A group the name gives is never overruled. */
export function sideFromShape(side: Side | null, width: number, height: number): Side | null {
  if (side || !width || !height) return side;
  const ratio = height / width;
  if (ratio >= 1.3) return "mobile";
  if (ratio <= 0.85) return "desktop";
  return side;
}

/** "option-a-mobile.png" and "optionB_desktop.png" name an option letter; "options-mobile.html" names none. */
export function optionOf(name: string): string | null {
  const spaced = /option[-_ ]+([a-z])(?![a-z])/i.exec(name)?.[1];
  const joined = /option([A-Z])(?![a-z])/.exec(name)?.[1];
  return (spaced ?? joined)?.toUpperCase() ?? null;
}

/** A readable name from a file name: no extension, no hash or long number, the group word dropped, at most three words. */
export function plainName(name: string): string {
  return nameWords(name).slice(0, 3).join(" ");
}

function nameWords(name: string): string[] {
  return name
    .replace(/\.[a-z0-9]+$/i, "")
    .split(/[-_\s]+/)
    .filter((w) => w && !/^(?=.*\d)[0-9a-f]{6,}$/i.test(w) && !/^\d{5,}$/.test(w) && !/^(mobile|desktop|tablet)$/i.test(w));
}

export interface GalleryItem {
  row: DeliverableRow;
  option: string | null;
  side: Side | null;
  before?: boolean;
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

const ROUND_GAP_MS = 6 * 60 * 60_000;

/** Where the newest round starts, read once over every shown picture: after the earliest option less a gap, else the newest run of pictures no gap apart. */
function roundStart(items: GalleryItem[]): number {
  const at = (i: GalleryItem) => Date.parse(i.row.createdAt);
  const options = items.filter((i) => i.option);
  if (options.length > 0) return Math.min(...options.map(at)) - ROUND_GAP_MS;
  const times = items.map(at).sort((a, b) => b - a);
  let start = times[0] ?? 0;
  for (const t of times) if (start - t <= ROUND_GAP_MS) start = t;
  return start;
}

function inRounds(items: GalleryItem[], start: number): GalleryItem[] {
  const current = items.filter((i) => i.option || Date.parse(i.row.createdAt) >= start);
  const before = items.filter((i) => !current.includes(i)).sort((a, b) => newestFirst(a.row, b.row));
  return [...current, ...before.map((i) => ({ ...i, before: true }))];
}

/** The words that say which picture a file is, every one of them: two shots sharing their first three words are two pictures. */
function pictureKey(item: GalleryItem): string {
  return `${item.side ?? ""}/${item.option ?? (nameWords(item.row.name).join(" ") || item.row.name)}`;
}

export function galleryOf(images: DeliverableRow[]): Gallery {
  const items: GalleryItem[] = images.map((row) => ({ row, option: optionOf(row.name), side: sideOf(row.name) }));
  const placed = items.filter((i) => i.option || i.side);
  if (placed.length === 0) return { groups: [{ side: null, items: inRounds([...items].sort((a, b) => newestFirst(a.row, b.row)), roundStart(items)) }], earlier: [], grouped: false };

  // a picture naming no group is superseded only by a newer one: when it is newer than every placed one it
  // leads (the old, placed files no longer hide the new work, ISS-1569), else it folds as before
  const newestPlaced = placed.map((i) => i.row.createdAt).sort().at(-1) ?? "";
  const unplaced = items.filter((i) => !(i.option || i.side));
  const unplacedNew = unplaced.filter((i) => i.row.createdAt > newestPlaced);
  const earlier = unplaced.filter((i) => !unplacedNew.includes(i));
  const seen = new Set<string>();
  const current: GalleryItem[] = [];
  for (const item of [...placed, ...unplacedNew].sort((a, b) => newestFirst(a.row, b.row))) {
    const key = pictureKey(item);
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
  // one round over every group: a group holding only an older round is marked earlier, never read as current
  const start = roundStart(current);
  const groups = sides.map((side) => ({
    side,
    items: inRounds(
      current.filter((i) => i.side === side).sort((a, b) => (a.option ?? a.row.name).localeCompare(b.option ?? b.row.name)),
      start,
    ),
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
