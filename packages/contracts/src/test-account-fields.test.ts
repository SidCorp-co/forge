import { describe, expect, it } from "vitest";
import {
	scrubbedStringsOf,
	shortAccountFieldOf,
} from "./test-account-fields.js";

const account = (more: Record<string, unknown>) =>
	JSON.stringify({
		email: "judge@acme.test",
		password: "judge-Pa55-Tq9w",
		loginRoute: "POST /api/auth/login",
		...more,
	});

describe("the strings of a test account its scrub masks (ISS-2413 c4)", () => {
	it("names a short secret field, never one that describes the sign-in", () => {
		expect(shortAccountFieldOf(account({ password: "Pa5s1" }), 6)).toBe(
			"password",
		);
		expect(shortAccountFieldOf(account({ pin: "1234" }), 6)).toBe("pin");
		const described = account({
			accountField: "email",
			storageKey: "jwt",
			storage: { jwt: "/t" },
			loginBody: { email: "$account", password: "$password", otp: "$totp" },
			loginAuth: "basic",
		});
		expect(shortAccountFieldOf(described, 6)).toBeNull();
		expect(
			shortAccountFieldOf(JSON.stringify({ region: "eu", key: "k" }), 6),
		).toBeNull();
		expect(shortAccountFieldOf("Pa5s1", 6)).toBeNull();
	});

	it("masks the whole value, each secret field and the Basic pair, keeping the route", () => {
		const held = account({});
		const pair = "judge@acme.test:judge-Pa55-Tq9w";
		expect(scrubbedStringsOf(held)).toEqual(
			expect.arrayContaining([
				held,
				"judge@acme.test",
				"judge-Pa55-Tq9w",
				pair,
				btoa(pair),
			]),
		);
		expect(scrubbedStringsOf(held)).not.toContain("POST /api/auth/login");
	});
});
