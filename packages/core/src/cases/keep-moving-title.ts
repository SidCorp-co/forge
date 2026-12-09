/** Whether a case title is some project's keep-moving case (ISS-1587); the title itself is made in `support/keep-moving-title.ts`. */
export const isKeepMovingTitle = (title: string): boolean => /^Keep .+'s work moving$/.test(title);
