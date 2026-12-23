import { CORE_URL } from "@/lib/utils/core-url";
import { GUIDE_SLUG } from "./requested-path";

/** One guide as the core registry defines it (`packages/core/src/guides/types.ts`).
 *  `body` is the guide markdown core serves. */
export interface Guide {
  slug: string;
  audience: string;
  title: string;
  summary: string;
  version: number;
  body: string;
  pages?: readonly { slug: string; title: string }[];
}

type GuideSummary = Omit<Guide, "body" | "pages">;

const API = `${CORE_URL}/api`;

class GuideFetchError extends Error {
  constructor(what: string, url: string, detail: string) {
    super(`${what} (${url}): ${detail}`);
    this.name = "GuideFetchError";
  }
}

async function readJson(url: string, what: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { accept: "application/json" } });
  } catch (cause) {
    throw new GuideFetchError(what, url, `the Forge API could not be reached — ${String(cause)}`);
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new GuideFetchError(what, url, `the Forge API answered ${res.status}`);
  try {
    return await res.json();
  } catch (cause) {
    throw new GuideFetchError(what, url, `the Forge API answered with no JSON — ${String(cause)}`);
  }
}

/** Every guide Forge publishes, in registry order. Throws by name when core is
 *  unreachable: an empty index would read as "Forge has no guides". */
async function fetchGuideIndex(): Promise<GuideSummary[]> {
  const url = `${API}/guides`;
  const body = await readJson(url, "reading the guide index");
  const guides = (body as { guides?: unknown } | null)?.guides;
  if (!Array.isArray(guides)) {
    throw new GuideFetchError("reading the guide index", url, "the response carried no `guides` array");
  }
  return guides as GuideSummary[];
}

/** One guide, or `null` when Forge publishes no guide under that slug. */
export async function fetchGuide(slug: string): Promise<Guide | null> {
  // Refused here, so a crafted slug cannot reach a different core route.
  if (!GUIDE_SLUG.test(slug)) return null;
  const url = `${API}/guides/${slug}`;
  const body = await readJson(url, `reading the guide '${slug}'`);
  if (body === null) return null;
  const guide = (body as { guide?: unknown }).guide;
  if (!guide || typeof (guide as Guide).body !== "string") {
    throw new GuideFetchError(`reading the guide '${slug}'`, url, "the response carried no `guide` body");
  }
  return guide as Guide;
}

/** Every guide with its body, in registry order, each followed by its later pages, so the public
 *  search reaches the words inside. A listed slug core then answers 404 for is refused by name:
 *  dropping it would publish a door missing a page with nothing said. */
export async function fetchGuideCorpus(): Promise<Guide[]> {
  const index = await fetchGuideIndex();
  const read = await Promise.all(
    index.map(async ({ slug }) => {
      const first = await fetchGuide(slug);
      const pages = await Promise.all((first?.pages ?? []).map((p) => fetchGuide(p.slug)));
      return [
        { slug, guide: first },
        ...pages.map((guide, i) => ({
          slug: first?.pages?.[i]?.slug ?? "",
          guide: guide && { ...guide, summary: guide.summary || `A page of ${first?.title}` },
        })),
      ];
    }),
  );
  const entries = read.flat();
  const guides = entries.map((e) => e.guide);
  const missing = entries.filter((e) => e.guide === null).map((e) => e.slug);
  if (missing.length > 0) {
    throw new GuideFetchError(
      "reading every guide",
      `${API}/guides`,
      `the index lists ${missing.join(", ")} and core answers 404 for ${missing.length === 1 ? "it" : "them"}`,
    );
  }
  return guides as Guide[];
}
