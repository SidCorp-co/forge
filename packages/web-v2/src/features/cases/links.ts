/** A case's screen: `/projects/<slug>/cases/<case id>`; its id is the address only, never shown. */
export const caseHref = (slug: string, caseId: string) => `/projects/${slug}/cases/${encodeURIComponent(caseId)}`;
export const casesHref = (slug: string) => `/projects/${slug}/cases`;
