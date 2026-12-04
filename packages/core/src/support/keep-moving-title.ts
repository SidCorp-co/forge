// The title of the one case a project's keep-moving nudges and decisions are said in (ISS-1577), and
// how it is told from another case by that title alone (ISS-1587).

export const keepMovingTitle = (slug: string): string => `Keep ${slug}'s work moving`;

/** Whether a case title is some project's keep-moving case. */
export const isKeepMovingTitle = (title: string): boolean => /^Keep .+'s work moving$/.test(title);
