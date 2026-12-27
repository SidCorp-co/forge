// What an item delivers: pictures as a labelled gallery, html pages in a sandboxed frame, a pdf in the
// browser's viewer, any other file as a chip. It follows the criteria rows and opens in a side drawer (REQ-43 BC-9, BC-17,
// which supersedes ISS-1569's lead gallery: twenty screenshots filled the first screen); a design item,
// whose files are what it asks a person to review, draws it open. Groups and labels are read from the
// file names (`../deliverables.ts`); the newest group comes first and what a newer file replaced is folded.

import { type ReactNode, useState } from "react";
import { Disclosure, DrawerFold, SegmentedControl, ViewHeading } from "@/design";
import { useCopy } from "@/lib/i18n/interface-language";
import type { Copy } from "@/lib/i18n/product-copy";
import { coreFileUrl } from "@/lib/utils/core-url";
import { AttachedImage } from "./attached-image";
import { AttachmentList } from "./attachment-list";
import { HtmlAttachment } from "./html-attachment";
import { ImageLightbox, type LightboxImage } from "./image-lightbox";
import { type DeliverableRow, type GalleryItem, galleryOf, kindOf, plainName, type Side, sideFromShape, sideOf, viewerFiles } from "../deliverables";

const sideWord = (t: Copy, side: Side) => t(`attachments.side.${side}`);

/** A picture's caption: what it is (its option, else a readable name from the file name), then its group. */
function captionOf(t: Copy, item: GalleryItem): string {
  const what = item.option ? t("attachments.option", { letter: item.option }) : plainName(item.row.name) || t("attachments.picture");
  const said = item.side ? `${what} · ${sideWord(t, item.side)}` : what;
  return item.before ? `${said} · ${t("attachments.earlier")}` : said;
}

function Tile({ item: named, onOpen, t }: { item: GalleryItem; onOpen: () => void; t: Copy }) {
  // the group is the name's until the picture loads, then its own shape places a picture whose name gives no group
  const [shape, setShape] = useState<[number, number] | null>(null);
  const item = shape ? { ...named, side: sideFromShape(named.side, shape[0], shape[1]) } : named;
  const portrait = item.side === "mobile" || item.side === "tablet";
  return (
    <li className="min-w-0">
      <button type="button" onClick={onOpen} title={item.row.name} className="group block w-full min-w-0 text-left focus-visible:outline-none">
        <span className={`relative block overflow-hidden rounded-md border border-line bg-sunken transition-colors group-hover:border-line-strong group-focus-visible:shadow-focus ${portrait ? "aspect-3/5" : "aspect-16/10"}`}>
          <AttachedImage src={coreFileUrl(item.row.url)} alt={captionOf(t, item)} name={item.row.name} className="size-full object-cover object-top" lazy onSize={(w, h) => setShape([w, h])} />
          {item.before ? (
            <span className="absolute left-1 top-1 rounded border border-line bg-surface px-1.5 text-12 font-medium text-muted" data-testid="files-before">
              {t("attachments.earlier")}
            </span>
          ) : null}
        </span>
        <span className="mt-1 line-clamp-2 block text-12 text-muted">{captionOf(t, { ...item, before: false })}</span>
      </button>
    </li>
  );
}

function Grid({ items, open, t, wide }: { items: GalleryItem[]; open: (item: GalleryItem) => void; t: Copy; wide: boolean }) {
  return (
    <ul className={`grid gap-3 ${wide ? "grid-cols-2 md:grid-cols-4" : "grid-cols-3 md:grid-cols-5"}`}>
      {items.map((item) => (
        <Tile key={item.row.id} item={item} onOpen={() => open(item)} t={t} />
      ))}
    </ul>
  );
}

function Pdf({ row }: { row: DeliverableRow }) {
  const t = useCopy();
  const href = coreFileUrl(row.url);
  return (
    <div className="overflow-hidden border border-line bg-surface">
      <header className="flex items-center gap-2 border-b border-line bg-sunken px-3 py-1.5">
        <span className="fg-caption min-w-0 flex-1 truncate text-muted" title={row.name}>
          {row.name}
        </span>
        <a href={href} target="_blank" rel="noreferrer noopener" className="fg-caption flex-none rounded px-2 py-0.5 text-muted hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:shadow-focus">
          {t("attachments.openOriginal")}
        </a>
      </header>
      <iframe src={href} title={row.name} loading="lazy" className="block h-105 w-full border-0 bg-white" />
    </div>
  );
}

function tabLabel(t: Copy, row: DeliverableRow): string {
  if (kindOf(row) === "pdf") return plainName(row.name) || t("attachments.pdf");
  const side = sideOf(row.name);
  return side ? t("attachments.page", { side: sideWord(t, side) }) : plainName(row.name);
}

function Viewer({ files }: { files: DeliverableRow[] }) {
  const t = useCopy();
  const [picked, setPicked] = useState(files[0]?.id);
  const row = files.find((f) => f.id === picked) ?? files[0];
  if (!row) return null;
  return (
    <div className="mt-4 grid gap-2" data-testid="files-viewer">
      {files.length > 1 ? (
        <div className="max-w-full overflow-x-auto">
          <SegmentedControl value={row.id} onChange={setPicked} options={files.map((f) => ({ value: f.id, label: tabLabel(t, f) }))} />
        </div>
      ) : null}
      {kindOf(row) === "pdf" ? <Pdf key={row.id} row={row} /> : <HtmlAttachment key={row.id} name={row.name} url={row.url} size={row.size} />}
    </div>
  );
}

/** The Files section of an item's page; nothing at all where it holds no file. */
export function Deliverables({ rows, failed = false, folded = false }: { rows: DeliverableRow[]; failed?: boolean; folded?: boolean }): ReactNode {
  const t = useCopy();
  const [at, setAt] = useState<number | null>(null);
  if (failed) {
    return (
      <p className="py-4 text-13 text-muted" data-testid="issue-files">
        {t("common.couldNotLoad")}
      </p>
    );
  }
  if (rows.length === 0) return null;
  const images = rows.filter((r) => kindOf(r) === "image");
  const gallery = galleryOf(images);
  const order = [...gallery.groups.flatMap((g) => g.items), ...gallery.earlier];
  const lightbox: LightboxImage[] = order.map((i) => ({ id: i.row.id, name: captionOf(t, i), href: coreFileUrl(i.row.url) }));
  const open = (item: GalleryItem) => setAt(order.indexOf(item));
  const viewer = viewerFiles(rows);
  const rest = rows.filter((r) => kindOf(r) === "other");
  const body = (
    <>
      <div className="grid gap-4">
        {gallery.groups.map((g) => (
          <div key={g.side ?? "all"} data-testid={`files-group-${g.side ?? "all"}`}>
            <Grid items={g.items} open={open} t={t} wide={g.side === "desktop"} />
          </div>
        ))}
        {gallery.earlier.length > 0 ? (
          <Disclosure title={t("attachments.earlier")} count={gallery.earlier.length} testId="files-earlier">
            <Grid items={gallery.earlier} open={open} t={t} wide={false} />
          </Disclosure>
        ) : null}
      </div>
      <Viewer files={viewer} />
      {rest.length > 0 ? (
        <div className="mt-4">
          <AttachmentList rows={rest} />
        </div>
      ) : null}
      {at !== null && lightbox[at] ? <ImageLightbox images={lightbox} index={at} onClose={() => setAt(null)} onIndexChange={setAt} /> : null}
    </>
  );
  return (
    <section className="border-b border-line-divider py-4" aria-label={t("issues.files.title")} data-testid="issue-files">
      {folded ? (
        <DrawerFold title={t("issues.files.title")} count={rows.length} width={920} testId="issue-files-fold">
          {body}
        </DrawerFold>
      ) : (
        <>
          <ViewHeading>{t("issues.files.title")}</ViewHeading>
          {body}
        </>
      )}
    </section>
  );
}
