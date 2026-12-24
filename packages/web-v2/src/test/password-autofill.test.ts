// ISS-2142: a password-type input that carries no autoComplete of "new-password" (or "current-password",
// on a real sign-in) is read by Chrome as the password of a login, and a text input beside it as the
// username. Scans the source, so a form added tomorrow is held to it too.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..");

// The forms that ask for the person's own Forge password: the one place "current-password" is true.
const SIGN_IN = [
	"features/auth/login-form.tsx",
	"features/mcp-auth/components/consent-form.tsx",
	"features/settings/components/token-create-form.tsx",
	"features/settings/components/token-projects.tsx",
];

function sources(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const p = join(dir, e.name);
		if (e.isDirectory()) return sources(p);
		return /\.tsx$/.test(e.name) && !/\.test\.tsx$/.test(e.name) ? [p] : [];
	});
}

/** Each element that makes an input a password: its source from `<Input` to the closing `/>`. */
export function passwordInputs(text: string): string[] {
	const out: string[] = [];
	const at = /type=(?:"password"|\{[^}]*"password"[^}]*\})/g;
	for (let m = at.exec(text); m; m = at.exec(text)) {
		const start = text.lastIndexOf("<", m.index);
		const end = text.indexOf("/>", m.index);
		out.push(text.slice(start, end + 2));
	}
	return out;
}

describe("password inputs", () => {
	const found = sources(join(SRC, "features")).flatMap((file) =>
		passwordInputs(readFileSync(file, "utf8")).map((el) => ({ file: relative(SRC, file), el })),
	);

	it("finds the password inputs it is meant to hold to the rule", () => {
		expect(found.length).toBeGreaterThanOrEqual(20);
	});

	it("catches an input that says autoComplete off", () => {
		expect(passwordInputs('<Input type="password" autoComplete="off" />')).toHaveLength(1);
		expect(passwordInputs('<Input type={x ? "password" : "text"} autoComplete="off" />')).toHaveLength(1);
	});

	it.each(found)("$file: carries new-password, or current-password on a sign-in", ({ file, el }) => {
		const attr = /autoComplete=(?:"([^"]*)"|\{([^}]*)\})/.exec(el);
		const given = attr?.[1] ?? attr?.[2] ?? "";
		if (SIGN_IN.includes(file)) expect(given).toMatch(/current-password/);
		else {
			expect(given, `${file}: a password input that is not a sign-in needs autoComplete="new-password"`).toMatch(/new-password/);
			expect(given).not.toMatch(/current-password/);
		}
	});
});
