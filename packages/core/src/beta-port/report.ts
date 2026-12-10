// What one beta port fire reports (ISS-923, ISS-982): each list capped, the rest counted, so a fire that met
// a thousand rows still reads in one screen and still says how many it did not show.

export interface BetaPortReport {
  /** The owner's ruling's time: no beta issue filed or reopened before it is ported. */
  cutoff: string;
  /** `twin: beta BETA-KEY → FB-n`: a beta issue filed as a Feedback item. */
  ported: string[];
  /** `twin: DEV-KEY: from → to (beta BETA-KEY)` */
  mirrored: string[];
  /**
   * A row the fire did not move, each line naming why: a mirror move that would move beta backward
   * (`twin: DEV-KEY at s: beta BETA-KEY keeps t, not moved back to u`), or a beta issue a port marker
   * holds with no dev key it can adopt (`twin: beta BETA-KEY: marked ported …; write … as the
   * comment's first line`).
   */
  held: string[];
  /** A ported item's triage outcome commented on beta with no status move: `twin: FB-n → beta BETA-KEY (outcome)`. */
  told: string[];
  /**
   * Per twin, the pairs this fire owed nothing (ISS-1387): beta stands where its dev twin's status
   * mirrors, or the twin has not landed: `twin: n (beta BETA-KEY at status, …)`. Named every fire, so
   * no pair passes a fire without a line.
   */
  inStep: string[];
  /** Beta issues left on beta, in flight or landed there: `twin: beta BETA-KEY (status)`. Named every fire. */
  leftOnBeta: string[];
  /** What was refused, with its code. */
  refused: string[];
  /** Beta issues already ported and adopted, and how that was known. */
  skipped: string[];
  /** Beta project slugs with no project of that slug here. */
  noTwin: string[];
  /** Per beta project, how many issues filed before the ruling and not reopened since were left. */
  beforeRuling: string[];
  /** Beta issues left for the next fire by this fire's bound, all filed or reopened after the ruling. */
  waiting: number;
  /** `twin: beta BETA-KEY: n comment(s) and m file(s) copied to its dev item` (ISS-1743), said where a copy wrote. */
  carried: string[];
  /** `twin: DEV-KEY ← beta BETA-KEY`: a dev issue ported with only its first line, given beta's body. */
  backfilled: string[];
  /** The same, where beta's body is empty: recorded as backfilled with nothing written. */
  backfillEmpty: string[];
  /** The same, left for the next fire by the backfill's bound. */
  backfillOwed: string[];
  /**
   * Releases pressed on beta (ISS-988): one taken, requested on dev, or written back once its dev
   * release shipped or failed: `twin: forge-beta release V (runId) …`.
   */
  releases: string[];
  /** Each beta issue a taken release carries with no dev twin, by name and why. */
  releaseNoTwin: string[];
  /** Releases waiting on dev, naming each dev issue not at the release gate. Named every fire. */
  releasesWaiting: string[];
}

export const REPORT_LIST_CAP = 20;

export function emptyReport(cutoff: Date): BetaPortReport {
  return {
    cutoff: cutoff.toISOString(),
    ported: [],
    mirrored: [],
    held: [],
    told: [],
    inStep: [],
    leftOnBeta: [],
    carried: [],
    refused: [],
    skipped: [],
    noTwin: [],
    beforeRuling: [],
    waiting: 0,
    backfilled: [],
    backfillEmpty: [],
    backfillOwed: [],
    releases: [],
    releaseNoTwin: [],
    releasesWaiting: [],
  };
}

/** The backfill's sections, said only where it did or owes something: it ends once every pair is. */
function backfillSections(report: BetaPortReport, cap: number): string[] {
  return [
    ...(report.backfilled.length > 0 ? section('backfilled', report.backfilled, cap) : []),
    ...(report.backfillEmpty.length > 0
      ? section('backfilled with no beta body to write', report.backfillEmpty, cap)
      : []),
    ...(report.backfillOwed.length > 0
      ? section('bodies owed to the next fire', report.backfillOwed, cap)
      : []),
  ];
}

/** The release half's sections, said only where a release was taken, moved or waits. */
function releaseSections(report: BetaPortReport, cap: number): string[] {
  return [
    ...(report.releases.length > 0 ? section('beta releases', report.releases, cap) : []),
    ...(report.releaseNoTwin.length > 0
      ? section('beta release issues with no dev twin', report.releaseNoTwin, cap)
      : []),
    ...(report.releasesWaiting.length > 0
      ? section('beta releases waiting on dev', report.releasesWaiting, cap)
      : []),
  ];
}

function section(title: string, rows: readonly string[], cap: number): string[] {
  if (rows.length === 0) return [`${title}: none`];
  const shown = rows.slice(0, cap).map((r) => `  ${r}`);
  const rest = rows.length - shown.length;
  return [`${title} (${rows.length}):`, ...shown, ...(rest > 0 ? [`  … and ${rest} more`] : [])];
}

export function renderReport(report: BetaPortReport, cap = REPORT_LIST_CAP): string {
  return [
    `cutoff: the owner's ruling beta-issues-are-worked-on-dev, ${report.cutoff}`,
    ...backfillSections(report, cap),
    ...section('ported', report.ported, cap),
    ...section('mirrored', report.mirrored, cap),
    ...(report.held.length > 0 ? section('held', report.held, cap) : []),
    ...(report.told.length > 0 ? section('told on beta', report.told, cap) : []),
    ...(report.inStep.length > 0 ? section('pairs owing nothing', report.inStep, cap) : []),
    ...(report.leftOnBeta.length > 0
      ? section('left on beta, in flight or landed there', report.leftOnBeta, cap)
      : []),
    ...(report.carried.length > 0 ? section('copied from beta', report.carried, cap) : []),
    ...section('refused', report.refused, cap),
    ...section('skipped as already ported', report.skipped, cap),
    ...section('beta projects with no dev twin', report.noTwin, cap),
    ...section('before the ruling', report.beforeRuling, cap),
    ...(report.waiting > 0 ? [`left for the next fire: ${report.waiting}`] : []),
    ...releaseSections(report, cap),
  ].join('\n');
}

/**
 * Whether the fire changed anything or has anything to say beyond "nothing to do". The pairs owing
 * nothing, the issues left on beta and the releases waiting on dev are named every fire and change
 * nothing, so they alone do not count.
 */
export function reportSaysSomething(report: BetaPortReport): boolean {
  return (
    report.ported.length > 0 ||
    report.mirrored.length > 0 ||
    report.held.length > 0 ||
    report.told.length > 0 ||
    report.carried.length > 0 ||
    report.refused.length > 0 ||
    report.noTwin.length > 0 ||
    report.waiting > 0 ||
    report.backfilled.length > 0 ||
    report.backfillEmpty.length > 0 ||
    report.backfillOwed.length > 0 ||
    report.releases.length > 0 ||
    report.releaseNoTwin.length > 0
  );
}
