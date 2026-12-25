// How often a polled read asks again: its base interval while core answers quickly, slower in step with
// how long the last answer took, and slower again after each failure in a row. A read that takes 6 s
// every 20 s is a sixth of a database connection held by one open tab; stretching the gap by the answer
// keeps a slow core from being asked the faster the slower it gets (ISS-2162). Never polled while the
// tab is hidden (react-query's default, kept explicit by `refetchIntervalInBackground: false`).

/** The longest a back-off stretches a poll. */
export const POLL_MAX_MS = 120_000;
/** The gap is this many times the last answer's duration, at the least. */
export const POLL_ANSWER_FACTOR = 4;

interface Last {
	ms: number;
	failed: number;
}
const last = new Map<string, Last>();

/** The gap before the next ask of `hash`, from how the last one went. */
export function pollGapMs(hash: string, baseMs: number): number {
	const l = last.get(hash);
	if (!l) return baseMs;
	const stretched = Math.max(baseMs, POLL_ANSWER_FACTOR * l.ms) * 2 ** Math.min(l.failed, 4);
	return Math.min(POLL_MAX_MS, stretched);
}

/** Remember how long an ask took, and whether it failed. */
export function notePollAnswer(hash: string, ms: number, failed: boolean): void {
	const before = last.get(hash);
	last.set(hash, { ms, failed: failed ? (before?.failed ?? 0) + 1 : 0 });
}

/** A read's options with the pace (`baseMs` may be a function of the last answer, `false` for no poll): `queryFn` timed, `refetchInterval` backing off, never in the background. */
export function pacedPoll<T>(queryKey: readonly unknown[], baseMs: number | ((data: T | undefined) => number | false), fn: () => Promise<T>) {
	const hash = JSON.stringify(queryKey);
	return {
		queryFn: async (): Promise<T> => {
			const t0 = Date.now();
			try {
				const answer = await fn();
				notePollAnswer(hash, Date.now() - t0, false);
				return answer;
			} catch (e) {
				notePollAnswer(hash, Date.now() - t0, true);
				throw e;
			}
		},
		refetchInterval: (q?: { state: { data: T | undefined } }) => {
			const base = typeof baseMs === "function" ? baseMs(q?.state.data) : baseMs;
			return base === false ? (false as const) : pollGapMs(hash, base);
		},
		refetchIntervalInBackground: false as const,
	};
}
