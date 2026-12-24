// A mounted read, a hidden tab and a slow answer (ISS-2162): frames that land while the tab is hidden
// ask core for nothing, and a read core answers slowly is asked again no sooner than a few answers' time.
// @direct-test-of packages/web-v2/src/lib/ws/invalidation-coalescer.ts
// @direct-test-of packages/web-v2/src/lib/api/poll-pace.ts

import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pollGapMs, pacedPoll, POLL_MAX_MS } from "@/lib/api/poll-pace";
import { INVALIDATE_WINDOW_MS, LIVE_MIN_GAP_MS, scheduleInvalidation } from "./invalidation-coalescer";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function visibility(state: "hidden" | "visible") {
	vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
	document.dispatchEvent(new Event("visibilitychange"));
}

function mounted(qc: QueryClient, key: readonly unknown[], answerMs: number) {
	const ask = vi.fn(async () => {
		await new Promise((r) => setTimeout(r, answerMs));
		return Date.now();
	});
	const observer = new QueryObserver(qc, { queryKey: key, queryFn: ask, staleTime: 60_000 });
	const off = observer.subscribe(() => {});
	return { ask, off };
}

describe("a mounted attention read on a hidden tab", () => {
	it("is asked for nothing by frames while hidden, then once when the tab shows", async () => {
		const qc = new QueryClient();
		const key = ["attention", "org-1"];
		const { ask, off } = mounted(qc, key, 10);
		await vi.advanceTimersByTimeAsync(50);
		expect(ask).toHaveBeenCalledTimes(1);

		visibility("hidden");
		for (let i = 0; i < 30; i++) {
			scheduleInvalidation(qc, ["attention"]);
			await vi.advanceTimersByTimeAsync(2_000);
		}
		expect(ask).toHaveBeenCalledTimes(1);

		visibility("visible");
		await vi.advanceTimersByTimeAsync(50);
		expect(ask).toHaveBeenCalledTimes(2);
		off();
	});
});

describe("a read core answers slowly", () => {
	it("is asked again no sooner than four answers' time, not every live gap", async () => {
		visibility("visible");
		const qc = new QueryClient();
		const key = ["attention-slow", "org-slow"];
		const { ask, off } = mounted(qc, key, 20_000);
		await vi.advanceTimersByTimeAsync(20_001);
		expect(ask).toHaveBeenCalledTimes(1);

		scheduleInvalidation(qc, ["attention-slow"]);
		await vi.advanceTimersByTimeAsync(INVALIDATE_WINDOW_MS + 1);
		await vi.advanceTimersByTimeAsync(20_001);
		expect(ask).toHaveBeenCalledTimes(2);

		// the second answer took 20 s: the next fire waits 80 s, so frames every 6 s (> the 5 s live gap) do not bring it sooner
		for (let i = 0; i < 10; i++) {
			scheduleInvalidation(qc, ["attention-slow"]);
			await vi.advanceTimersByTimeAsync(LIVE_MIN_GAP_MS + 1_000);
		}
		expect(ask.mock.calls.length).toBeLessThanOrEqual(3);
		off();
	});
});

describe("pacedPoll", () => {
	it("keeps the base gap for a fast answer, stretches a slow one, doubles per failure, and is capped", async () => {
		const key = ["runs-standing", "p", "list", "live"];
		const fast = pacedPoll(key, 30_000, () => Promise.resolve(1));
		await fast.queryFn();
		expect(fast.refetchInterval()).toBe(30_000);

		const slow = pacedPoll(key, 30_000, async () => {
			await new Promise((r) => setTimeout(r, 15_000));
			return 1;
		});
		const done = slow.queryFn();
		await vi.advanceTimersByTimeAsync(15_000);
		await done;
		expect(slow.refetchInterval()).toBe(60_000);

		const broken = pacedPoll(key, 30_000, () => Promise.reject(new Error("down")));
		await expect(broken.queryFn()).rejects.toThrow("down");
		expect(broken.refetchInterval()).toBe(60_000);
		await expect(broken.queryFn()).rejects.toThrow("down");
		await expect(broken.queryFn()).rejects.toThrow("down");
		expect(broken.refetchInterval()).toBe(POLL_MAX_MS);
		expect(slow.refetchIntervalInBackground).toBe(false);
		expect(pollGapMs("never asked", 30_000)).toBe(30_000);
	});
});
