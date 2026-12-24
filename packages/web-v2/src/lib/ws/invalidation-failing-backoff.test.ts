// @direct-test-of packages/web-v2/src/lib/ws/invalidation-coalescer.ts
// @direct-test-of packages/web-v2/src/lib/api/poll-pace.ts
// @direct-test-of packages/web-v2/src/features/activity/hooks.ts

import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scheduleInvalidation } from "./invalidation-coalescer";

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("a live read whose answers fail while frames keep arriving", () => {
	it("is asked at growing gaps, not at the live gap each time, and a success resets it", async () => {
		const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		let broken = true;
		const at: number[] = [];
		const ask = vi.fn(() => {
			at.push(Date.now());
			return broken ? Promise.reject(new Error("core down")) : Promise.resolve(1);
		});
		const observer = new QueryObserver(qc, { queryKey: ["attn-fail", "org"], queryFn: ask, staleTime: 60_000 });
		const off = observer.subscribe(() => {});
		await vi.advanceTimersByTimeAsync(50);

		for (let s = 0; s < 300; s += 2) {
			scheduleInvalidation(qc, ["attn-fail"]);
			await vi.advanceTimersByTimeAsync(2_000);
		}
		expect(ask.mock.calls.length).toBeLessThanOrEqual(9);
		const gaps = at.slice(1).map((t, i) => t - at[i]);
		expect(gaps[gaps.length - 1]).toBeGreaterThan(gaps[0] * 2);

		broken = false;
		for (let s = 0; s < 200; s += 2) {
			scheduleInvalidation(qc, ["attn-fail"]);
			await vi.advanceTimersByTimeAsync(2_000);
		}
		const before = ask.mock.calls.length;
		for (let s = 0; s < 60; s += 2) {
			scheduleInvalidation(qc, ["attn-fail"]);
			await vi.advanceTimersByTimeAsync(2_000);
		}
		expect(ask.mock.calls.length - before).toBeGreaterThanOrEqual(5);
		off();
	});
});
