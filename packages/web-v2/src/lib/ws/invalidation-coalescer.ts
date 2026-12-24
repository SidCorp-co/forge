import type { QueryClient } from "@tanstack/react-query";
import { POLL_ANSWER_FACTOR, POLL_MAX_MS } from "@/lib/api/poll-pace";
import { noteInvalidated } from "@/lib/api/ref-bridge";
import { invalidateThroughInFlight } from "./invalidate-through-inflight";

export const INVALIDATE_WINDOW_MS = 250;

export const LIVE_MIN_GAP_MS = 5_000;

interface Window {
	clients: Set<QueryClient>;
	queryKey: readonly unknown[];
	timer: ReturnType<typeof setTimeout>;
}

const open = new Map<string, Window>();
const tookMs = new WeakMap<QueryClient, Map<string, number>>();
const heldHidden = new Map<string, { clients: Set<QueryClient>; queryKey: readonly unknown[] }>();

const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

function timeAnswer(qc: QueryClient, hash: string, queryKey: readonly unknown[]): void {
	const cache = qc.getQueryCache();
	const t0 = Date.now();
	let began = cache.findAll({ queryKey }).some((q) => q.state.fetchStatus === "fetching");
	const off = cache.subscribe(() => {
		const flying = cache.findAll({ queryKey }).some((q) => q.state.fetchStatus === "fetching");
		if (flying) {
			began = true;
			return;
		}
		if (!began) return;
		off();
		const took = tookMs.get(qc) ?? new Map<string, number>();
		took.set(hash, Date.now() - t0);
		tookMs.set(qc, took);
	});
	setTimeout(() => {
		if (!began) off();
	}, 1_000);
}

function onShown(): void {
	if (hidden()) return;
	for (const [hash, h] of [...heldHidden]) {
		heldHidden.delete(hash);
		for (const qc of h.clients) {
			noteFired(qc, hash);
			invalidateThroughInFlight(qc, { queryKey: h.queryKey });
			timeAnswer(qc, hash, h.queryKey);
		}
	}
}
let listening = false;
function listenForShown(): void {
	if (listening || typeof document === "undefined") return;
	listening = true;
	document.addEventListener("visibilitychange", onShown);
}

function noteFired(qc: QueryClient, hash: string): void {
	const fired = lastFired.get(qc) ?? new Map<string, number>();
	fired.set(hash, Date.now());
	lastFired.set(qc, fired);
}
const lastFired = new WeakMap<QueryClient, Map<string, number>>();

function fire(hash: string): void {
	const w = open.get(hash);
	if (!w) return;
	open.delete(hash);
	clearTimeout(w.timer);
	for (const qc of w.clients) {
		noteFired(qc, hash);
		noteInvalidated(qc, w.queryKey);
		if (hidden()) {
			// stale, not read: a hidden tab asks core for nothing; it reads once when the tab shows again
			void qc.invalidateQueries({ queryKey: w.queryKey, refetchType: "none" });
			const held = heldHidden.get(hash) ?? { clients: new Set<QueryClient>(), queryKey: w.queryKey };
			held.clients.add(qc);
			heldHidden.set(hash, held);
			listenForShown();
			continue;
		}
		invalidateThroughInFlight(qc, { queryKey: w.queryKey });
		timeAnswer(qc, hash, w.queryKey);
	}
}

export function scheduleInvalidation(qc: QueryClient, queryKey: readonly unknown[]): void {
	const hash = JSON.stringify(queryKey);
	const existing = open.get(hash);
	if (existing) {
		existing.clients.add(qc);
		return;
	}
	const last = lastFired.get(qc)?.get(hash);
	const gap = Math.min(POLL_MAX_MS, Math.max(LIVE_MIN_GAP_MS, POLL_ANSWER_FACTOR * (tookMs.get(qc)?.get(hash) ?? 0)));
	const gapLeft = last === undefined ? 0 : last + gap - Date.now();
	open.set(hash, {
		clients: new Set([qc]),
		queryKey,
		timer: setTimeout(() => fire(hash), Math.max(INVALIDATE_WINDOW_MS, gapLeft)),
	});
}
