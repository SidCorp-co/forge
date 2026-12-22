import type { GuideSlug } from './guide-ref.js';

const CORE_GUIDE_AUDIENCES = ['agent'] as const;
type CoreGuideAudience = (typeof CORE_GUIDE_AUDIENCES)[number];

/** The longest `index.gives` and `index.when`, in characters: a line states itself, it is never cut. */
export const INDEX_GIVES_MAX = 48;
export const INDEX_WHEN_MAX = 44;

export interface ForgeGuide {
  slug: string;
  audience: CoreGuideAudience;
  title: string;
  summary: string;
  /**
   * The capability index line (ISS-1693), the one place it is written: what the guide gives and when
   * to reach for it, each short enough to stand whole (`INDEX_GIVES_MAX`, `INDEX_WHEN_MAX`); the door
   * comes from `doors`. The index never cuts a summary to fit.
   */
  index?: { gives: string; when: string };
  version: number;
  /** Markdown body, NT1 altitude. */
  body: string;
  /**
   * The doors the guide's method acts through (ISS-1251): their cards are rendered under the body when
   * the guide is served, so the guide keeps the method and the card is the one copy of each door.
   */
  doors?: readonly string[];
}

/** A guide in code carries its index line; an org's integration override, served by slug, does not. */
export type CoreGuide = ForgeGuide & {
  slug: GuideSlug;
  index: { gives: string; when: string };
};

export type TaughtGuide = Omit<CoreGuide, 'body'> & { taught: true };
