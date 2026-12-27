import { describe, expect, it } from "vitest";
import {
	OWN_WAY_CODES,
	refusalWayOf,
	refusalWaySentence,
	WAY_MARKER,
	wayCodes,
	wayDoorOf,
} from "./refusal-ways.js";

describe("refusal-ways: every refusal of the release, merge, transition and case doors says its way through (ISS-1779, REQ-127 BC-1)", () => {
	it("leaves no code of the four doors without a way and an authority", () => {
		const bare = wayCodes().filter((code) => {
			const w = refusalWayOf(code);
			return !w || w.way.trim() === "" || w.opens.trim() === "";
		});
		expect(bare).toEqual([]);
	});

	it("keeps each entry of its own on a code one of the four doors refuses with", () => {
		expect(OWN_WAY_CODES.filter((c) => wayDoorOf(c) === null)).toEqual([]);
	});

	it("appends nothing to a checklist refusal, which names its question, field and gate itself", () => {
		expect(refusalWayOf("CHECKLIST_INCOMPLETE")).toBeNull();
		expect(refusalWayOf("CHECKLIST_ANSWER_INVALID")).toBeNull();
	});

	it("says nothing for a code of no door of the four", () => {
		expect(refusalWayOf("ISSUE_ARCHIVED_NOT_A_CODE")).toBeNull();
		expect(refusalWaySentence("PAT_PROJECT_OUTSIDE_FENCE")).toBeNull();
	});

	it("tells how to meet each release approval prerequisite and who decides", () => {
		const required = refusalWaySentence("RELEASE_APPROVAL_REQUIRED") ?? "";
		expect(required).toContain(WAY_MARKER);
		expect(required).toContain("/release-batches/:runId/approvals");
		expect(required).toContain("releases.approve");
		expect(refusalWaySentence("RELEASE_AWAITING_APPROVAL")).toContain(
			"do not abort",
		);
		expect(refusalWaySentence("RELEASE_APPROVAL_RETURNED")).toContain("ask");
	});

	it("gives an approval to whoever holds releases.approve, never to an admin (ISS-2105)", () => {
		const approving = wayCodes()
			.map((code) => ({ code, opens: refusalWayOf(code)?.opens ?? "" }))
			.filter(({ opens }) => opens.includes("releases.approve"));
		expect(approving.map(({ code }) => code)).toContain(
			"RELEASE_AWAITING_APPROVAL",
		);
		expect(
			approving.filter(({ opens }) =>
				/\badmin\b[^;]*releases\.approve/.test(opens),
			),
		).toEqual([]);
	});

	it("names the gate that relaxes a gate code and says a kernel code is never relaxed", () => {
		expect(refusalWayOf("MERGE_CHECK_MISSING")?.way).toContain(
			"gates.overrides.merge_check",
		);
		const kernel = refusalWayOf("MERGE_NOT_RECORDED")?.way ?? "";
		expect(kernel).toContain("No gate profile relaxes it");
		expect(kernel).not.toContain("gates.overrides");
	});

	it("tells the release-tag door's refused values to be corrected and sent again, never to cut (ISS-1986)", () => {
		for (const code of [
			"RELEASE_TAG_VERSION_WORN",
			"RELEASE_TAG_VERSION_BEHIND",
			"RELEASE_TAG_COMMIT_SHAPE",
			"RELEASE_VERSION_SHAPE",
		]) {
			const way = refusalWayOf(code)?.way ?? "";
			expect(way, code).toMatch(/^correct `(version|commit)`/);
			expect(way, code).not.toContain("release-batches");
		}
	});

	it("sends an approver refused RELEASE_DRAFT_NOT_APPROVABLE to the pending approval, never to the release master's ask door (ISS-2095 c23)", () => {
		const said = refusalWaySentence("RELEASE_DRAFT_NOT_APPROVABLE") ?? "";
		expect(said).toContain("pendingApproval.decide");
		expect(said).toContain("releases.approve");
		expect(said).not.toContain("POST /api/projects/:id/release-batches");
	});

	it("advises no gate for a code several gates list", () => {
		const way = refusalWayOf("PERMISSION_FORBIDDEN")?.way ?? "";
		expect(way).not.toContain("gates.overrides");
	});
});
