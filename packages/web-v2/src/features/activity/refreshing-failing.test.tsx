// @direct-test-of packages/web-v2/src/features/activity/hooks.ts

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const read = vi.fn();
vi.mock("./api", () => ({ activityApi: { read: (...a: unknown[]): Promise<unknown> => read(...a) as Promise<unknown> } }));
vi.mock("@/lib/ws/use-room", () => ({ useRoom: () => {} }));
vi.mock("@/features/orgs", () => ({ useActiveOrg: () => ({ activeOrgId: "o1" }) }));

import { useOrgActivity } from "./hooks";

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	read.mockReset();
});

describe("the activity read, still refreshing, whose answers then fail", () => {
	it("asks at growing gaps for 300 s, not about every 2 s", async () => {
		const answer = { refreshing: true, projects: [], totals: { projects: 0 } };
		let n = 0;
		read.mockImplementation(() => {
			n++;
			return n === 1 ? Promise.resolve(answer) : Promise.reject(new Error("core down"));
		});
		const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
		renderHook(() => useOrgActivity("o1"), { wrapper });
		await vi.advanceTimersByTimeAsync(300_000);
		expect(read.mock.calls.length).toBeLessThanOrEqual(10);
	});
});
