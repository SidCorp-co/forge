// Settings → Variables & Secrets (ISS-2407, owner 2026-12-31): the one place for every stored entry.
// Values lists them, each plain or secret, with what is declared and not set yet; Requests holds what
// an agent asked a person for, filled where it stands, with its count on the tab. A room agent's link
// names a request (`?ask=<id>`) and lands on it; a Testing link (`?profile=&actor|service=`, ISS-1328)
// lands on that account's entry.
import type { SecretSlotGroup, SecretSlotsRead } from "@forge/contracts/secret-slots";
import type { VariableView } from "@forge/contracts/variables";
import { useEffect, useMemo, useRef, useState } from "react";
import { ErrorState, Skeleton, Tabs } from "@/design";
import { formatApiError } from "@/lib/api/error";
import { useCopy } from "@/lib/i18n/interface-language";
import { useSecretSlots } from "../secret-slots";
import { useVariables } from "../variables";
import { RequestBlock } from "./secrets/request-block";
import { SlotGroups } from "./secrets/slot-groups";
import { VariablesList } from "./variables-section";

/** What a link names: a request, or an account of a testing profile (an old Testing link). */
export interface Landing {
	ask: string | null;
	testing: { profile: string; actor?: string; service?: string } | null;
}

export type ConfigView = "values" | "requests";

export function landingOf(search: string): Landing {
	const q = new URLSearchParams(search);
	const profile = q.get("profile");
	const actor = q.get("actor");
	const service = q.get("service");
	return {
		ask: q.get("ask"),
		testing: profile && (actor === null) !== (service === null) ? { profile, ...(actor !== null ? { actor } : { service: service ?? "" }) } : null,
	};
}

/** The element a link lands on: its request's, else its slot's row; null where it names neither. */
export function landedOn(read: SecretSlotsRead, landing: Landing): { request: string | null; slot: string | null } {
	const slots = read.groups.flatMap((g) => g.slots);
	const t = landing.testing;
	const slot = t
		? slots.find((s) => s.ref?.kind === "testing" && s.ref.profile === t.profile && s.ref.actor === t.actor && s.ref.service === t.service)
		: undefined;
	const request = read.requests.find((r) => (landing.ask ? r.askIds.includes(landing.ask) : slot ? r.slot.anchor === slot.anchor : false));
	if (request) return { request: request.id, slot: null };
	return { request: null, slot: slot?.anchor ?? null };
}

/** The list's row holding what a slot writes to, where the list has one. */
function rowOfSlot(slot: SecretSlotGroup["slots"][number], rows: readonly VariableView[]): VariableView | undefined {
	const door = slot.door;
	if (door.kind === "variable") return rows.find((v) => v.id === door.variable?.id);
	if (door.kind === "secret") return rows.find((v) => v.ref === `${door.scope}/${door.name}`);
	return undefined;
}

/** The slots the list does not show: nothing stored yet, or held by a connection. No entry is listed twice. */
export function unlisted(groups: readonly SecretSlotGroup[], rows: readonly VariableView[]): SecretSlotGroup[] {
	return groups.flatMap((g) => {
		const slots = g.slots.filter((s) => !rowOfSlot(s, rows));
		return slots.length > 0 ? [{ ...g, slots }] : [];
	});
}

export function ConfigSettings({ projectId, canWrite }: { projectId: string; canWrite: boolean }) {
	const t = useCopy();
	const q = useSecretSlots(projectId);
	const values = useVariables(projectId);
	const [landing] = useState(() => landingOf(window.location.search));
	const [hash] = useState(() => window.location.hash.slice(1));
	const [chosen, setChosen] = useState<ConfigView | null>(null);
	const read = q.data;
	const rows = values.data?.variables;
	const landed = useMemo(() => (read ? landedOn(read, landing) : null), [read, landing]);
	const view: ConfigView = chosen ?? (landing.ask || landed?.request || hash === "requests" ? "requests" : "values");
	const linkedRow = useMemo(() => {
		const slot = read?.groups.flatMap((g) => g.slots).find((s) => s.anchor === landed?.slot);
		return slot && rows ? (rowOfSlot(slot, rows)?.id ?? null) : null;
	}, [read, rows, landed]);
	useLanding(landed?.request ? `request-${landed.request}` : linkedRow ? `variable-${linkedRow}` : (landed?.slot ?? null));
	const waiting = read?.requests.filter((r) => r.filled === null && r.slot.held === null) ?? [];
	const requested = new Set(waiting.map((r) => r.slot.anchor));
	return (
		<div>
			<Tabs
				tabs={[
					{ value: "values", label: t("settings.project.config.values") },
					{ value: "requests", label: t("settings.project.config.requests"), count: waiting.length },
				]}
				value={view}
				onChange={(v) => setChosen(v as ConfigView)}
			/>
			{view === "requests" ? (
				<section id="requests" aria-label={t("settings.project.config.requests")} className="scroll-mt-24 pt-4">
					{q.isLoading ? (
						<Skeleton className="h-64 w-full rounded-md" />
					) : !read ? (
						<ErrorState message={formatApiError(q.error)} onRetry={() => void q.refetch()} />
					) : read.requests.length === 0 ? (
						<p className="fg-body-sm text-muted">{t("settings.project.secrets.none")}</p>
					) : (
						read.requests.map((r) => (
							<RequestBlock key={r.id} projectId={projectId} request={r} linked={landed?.request === r.id} canWrite={canWrite} />
						))
					)}
				</section>
			) : (
				<div id="variables" className="scroll-mt-24 pt-4">
					<VariablesList projectId={projectId} linkedRow={linkedRow} />
					{q.isError ? <ErrorState message={formatApiError(q.error)} onRetry={() => void q.refetch()} /> : null}
					{read && rows ? (
						<SlotGroups projectId={projectId} groups={unlisted(read.groups, rows)} requested={requested} linked={landed?.slot ?? null} canWrite={canWrite} />
					) : null}
				</div>
			)}
		</div>
	);
}

/** Once the page has drawn, the place a link names is brought into the middle of the window and focused. */
function useLanding(id: string | null) {
	const doneRef = useRef(false);
	useEffect(() => {
		if (doneRef.current || !id) return;
		// marked in the frame, so an effect run twice (and its frame cancelled once) still lands
		const frame = requestAnimationFrame(() => {
			const el = document.getElementById(id);
			if (!el) return;
			doneRef.current = true;
			el.scrollIntoView?.({ block: "center" });
			// a form's first box already holds the focus where the request waits; otherwise the place itself
			if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
		});
		return () => cancelAnimationFrame(frame);
	}, [id]);
}
