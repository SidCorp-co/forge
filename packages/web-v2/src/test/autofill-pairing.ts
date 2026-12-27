import { expect } from "vitest";

// A plain input beside a masked one must not read as a login form (ISS-2142).
export function expectPairing(root: HTMLElement) {
	// the kit Select keeps a hidden input of its own, which no password manager offers to fill
	const inputs = [...root.querySelectorAll<HTMLInputElement>("input:not([aria-hidden=true])")].filter((i) => i.type === "password" || i.type === "text");
	const passwords = inputs.filter((i) => i.type === "password");
	const texts = inputs.filter((i) => i.type === "text");
	expect(passwords.length).toBeGreaterThan(0);
	expect(texts.length).toBeGreaterThan(0);
	for (const p of passwords) expect(p.getAttribute("autocomplete")).toBe("new-password");
	for (const el of texts) {
		expect(el.getAttribute("autocomplete")).toBe("off");
		expect(el.hasAttribute("data-1p-ignore")).toBe(true);
		expect(el.getAttribute("data-lpignore")).toBe("true");
		expect(el.name).not.toBe("");
		expect(el.name).not.toMatch(/user|email|login/i);
	}
}
