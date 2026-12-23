import type { GuideSlug } from './guide-ref.js';

/** The longest `index.gives` and `index.when`, in characters: a line states itself, it is never cut. */
export const INDEX_GIVES_MAX = 48;
export const INDEX_WHEN_MAX = 44;

/**
 * What core holds of a guide: its line in the capability index (ISS-1693), what it gives and when to
 * reach for it, and the doors its method acts through (ISS-1251). The rest is a teaching text.
 */
export interface GuideMeta {
  slug: GuideSlug;
  index: { gives: string; when: string };
  doors?: readonly string[];
}

/** A page of a guide: its slug, and the title saying when to read it. */
export interface GuidePage {
  slug: string;
  title: string;
}

/** A guide, or one page of it, as its text is served. */
export interface ForgeGuide {
  slug: string;
  audience: 'agent';
  title: string;
  summary: string;
  version: number;
  body: string;
  /** The doors this page works through, listed beneath its body. */
  doors?: readonly string[];
  /** On a guide's first page, the pages it continues in. */
  pages?: readonly GuidePage[];
  /** On a page, the guide it belongs to. */
  partOf?: string;
}
