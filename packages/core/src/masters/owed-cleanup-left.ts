/** The last cleanup run ended without its report, and what its box said it left (ISS-2284 c70, FB-1480). */
export interface CleanupLeftOwed {
  runId: string;
  said: string;
}

let reader: ((projectId: string) => Promise<CleanupLeftOwed[]>) | null = null;
export function provideCleanupLeft(read: typeof reader): void {
  reader = read;
}
export const readCleanupLeft = async (projectId: string): Promise<CleanupLeftOwed[]> =>
  (await reader?.(projectId)) ?? [];

/** Said on each pass as the next cleanup brief says it, until a report covers the run. */
export function cleanupLeftLine(left: readonly CleanupLeftOwed[] | undefined): string {
  return (left ?? []).map((c) => ` ${c.said}`).join('');
}
