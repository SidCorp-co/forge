import { describe, expect, it } from "vitest";
import {
	isPublicAddress,
	publicHostPortRefusal,
	publicHostRefusal,
	publicHttpUrlRefusal,
} from "./public-url.js";

describe("publicHttpUrlRefusal", () => {
	it("accepts a public host, a public IPv4 and a public IPv6 literal", () => {
		for (const ok of [
			"https://gitlab.com",
			"http://chat.example.org:3000/base",
			"https://8.8.8.8",
			"https://[2606:4700:4700::1111]/x",
			"https://172.32.0.1",
			"https://100.128.0.1", // just outside 100.64.0.0/10
		]) {
			expect(publicHttpUrlRefusal(ok), ok).toBeNull();
		}
	});

	it("refuses every spelling of an address inside the deployment's network", () => {
		for (const bad of [
			"http://127.0.0.1",
			"http://127.1",
			"http://2130706433",
			"http://0x7f000001",
			"http://0",
			"http://[::1]",
			"http://[::]",
			"http://[::ffff:127.0.0.1]",
			"http://[::ffff:a00:1]",
			"http://[fe80::1]",
			"http://[fd00::1]",
			"http://[64:ff9b::7f00:1]",
			"http://[2002:7f00:1::1]",
			"http://169.254.169.254",
			"http://172.16.0.1",
			"http://172.31.255.255",
			"http://100.64.0.1",
			"http://192.168.0.1",
			"http://localhost",
			"http://LOCALHOST.",
			"http://a.localhost",
			"http://redis",
			"http://db.internal",
			"http://nas.local",
			"http://x.home.arpa",
			"ftp://example.com",
			"file:///etc/passwd",
			"http://u:p@example.com",
			"not a url",
		]) {
			expect(publicHttpUrlRefusal(bad), bad).not.toBeNull();
		}
	});
});

describe("publicHostRefusal and publicHostPortRefusal", () => {
	it("judge a bare host and a host with a port by the host", () => {
		expect(publicHostRefusal("logs.example.com")).toBeNull();
		expect(publicHostPortRefusal("logs.example.com:9000")).toBeNull();
		expect(publicHostPortRefusal("[2606:4700::1111]:443")).toBeNull();
		expect(publicHostPortRefusal("127.0.0.1:9000")).not.toBeNull();
		expect(publicHostPortRefusal("[::1]:9000")).not.toBeNull();
		expect(publicHostPortRefusal("elasticsearch:9200")).not.toBeNull();
		expect(publicHostPortRefusal("")).not.toBeNull();
	});
});

describe("isPublicAddress", () => {
	it("answers for an address literal only, by the same list the URL check reads", () => {
		expect(isPublicAddress("8.8.8.8")).toBe(true);
		expect(isPublicAddress("2606:4700:4700::1111")).toBe(true);
		for (const inside of [
			"127.0.0.1",
			"::7f00:1",
			"2002:7f00:1::",
			"2001:0:4136:e378::1",
			"::ffff:7f00:1",
			"fe80::1%eth0",
			"example.com",
		]) {
			expect(isPublicAddress(inside), inside).toBe(false);
		}
	});
});
