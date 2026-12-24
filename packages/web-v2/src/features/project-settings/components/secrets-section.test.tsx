// ISS-2142: the Store-another-secret form must not read as a login form. Chrome filled the person's
// sign-in email into Name and their saved Forge password into Value.
// @direct-test-of packages/web-v2/src/features/project-settings/components/secrets-section.tsx
// @direct-test-of packages/web-v2/src/lib/no-autofill.ts

import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithQuery } from "@/test/render";
import { SecretForm } from "./secrets-section";

const P = "11111111-1111-4111-8111-111111111111";

function inputs() {
	renderWithQuery(<SecretForm projectId={P} />);
	const [scope, name] = screen.getAllByRole<HTMLInputElement>("textbox");
	const value = document.querySelector<HTMLInputElement>('input[type="password"]');
	if (!scope || !name || !value) throw new Error("the secret form is missing an input");
	return { scope, name, value };
}

describe("SecretForm autofill", () => {
	it("marks the value as a new password and the name and scope as not a username", () => {
		const { scope, name, value } = inputs();
		expect(value.getAttribute("autocomplete")).toBe("new-password");
		for (const el of [scope, name]) {
			expect(el.getAttribute("autocomplete")).toBe("off");
			expect(el.hasAttribute("data-1p-ignore")).toBe(true);
			expect(el.getAttribute("data-lpignore")).toBe("true");
			expect(el.getAttribute("data-form-type")).toBe("other");
		}
		for (const el of [scope, name, value]) expect(el.name).toMatch(/^secret-/);
		expect(name.name).not.toMatch(/user|email|login/i);
	});
});

describe("SecretForm name rule", () => {
	it.each(["my secret", "1password", "Upper"])("says why %j is refused, under the field, and keeps Store disabled", (bad) => {
		const { scope, name, value } = inputs();
		fireEvent.change(scope, { target: { value: "forge-beta" } });
		fireEvent.change(value, { target: { value: "v" } });
		fireEvent.change(name, { target: { value: bad } });
		const alert = screen.getByRole("alert");
		expect(alert.textContent).toMatch(/lower-case letters, digits and hyphens, starting with a letter/);
		expect(name.getAttribute("aria-describedby")).toBe(alert.id);
		expect(screen.getByRole<HTMLButtonElement>("button").disabled).toBe(true);
	});

	it("enables Store for a name that keeps the rule", () => {
		const { scope, name, value } = inputs();
		fireEvent.change(scope, { target: { value: "forge-beta" } });
		fireEvent.change(name, { target: { value: "admin-password" } });
		fireEvent.change(value, { target: { value: "v" } });
		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.getByRole<HTMLButtonElement>("button").disabled).toBe(false);
	});
});
