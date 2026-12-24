// Where core may call because a person typed the address (ISS-2237): a connection's server, a
// product API, a health URL. Core holds the connection's credential and sits inside the deployment's
// network, so an address on that network (loopback, a private range, link-local and the cloud
// metadata address, a container-network service name such as `postgres`) is refused where it is
// written, by name. A host name is judged by its text: a public name that resolves to a private
// address is the dial's check (`isPublicAddress` in core's lib/public-egress.ts), not this one's.

import type { z } from "zod";

/** `[start, prefix bits]` of every IPv4 range a public service is never served from. */
const NOT_PUBLIC_V4: ReadonlyArray<readonly [number, number]> = [
	[0x00000000, 8], // 0.0.0.0/8
	[0x0a000000, 8], // 10.0.0.0/8
	[0x64400000, 10], // 100.64.0.0/10 carrier-grade NAT
	[0x7f000000, 8], // 127.0.0.0/8
	[0xa9fe0000, 16], // 169.254.0.0/16 link-local and metadata
	[0xac100000, 12], // 172.16.0.0/12
	[0xc0000000, 24], // 192.0.0.0/24
	[0xc0000200, 24], // 192.0.2.0/24
	[0xc0a80000, 16], // 192.168.0.0/16
	[0xc6120000, 15], // 198.18.0.0/15
	[0xc6336400, 24], // 198.51.100.0/24
	[0xcb007100, 24], // 203.0.113.0/24
	[0xe0000000, 4], // 224.0.0.0/4 multicast
	[0xf0000000, 4], // 240.0.0.0/4 reserved
];

function v4Number(host: string): number | null {
	const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
	if (!m) return null;
	const parts = m.slice(1).map(Number);
	if (parts.some((p) => p > 255)) return null;
	return (
		(((parts[0] as number) << 24) |
			((parts[1] as number) << 16) |
			((parts[2] as number) << 8) |
			(parts[3] as number)) >>>
		0
	);
}

function publicV4(n: number): boolean {
	return !NOT_PUBLIC_V4.some(([start, bits]) => {
		const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
		return (n & mask) >>> 0 === start;
	});
}

/** The eight 16-bit groups of an IPv6 literal, or null when it is not one. */
function v6Groups(host: string): number[] | null {
	if (!/^[0-9a-f:.]+$/i.test(host) || !host.includes(":")) return null;
	let text = host;
	const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
	if (tail) {
		const n = v4Number(tail[1] as string);
		if (n === null) return null;
		text = `${text.slice(0, -(tail[1] as string).length)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
	}
	const halves = text.split("::");
	if (halves.length > 2) return null;
	const head = halves[0] ? (halves[0] as string).split(":") : [];
	const rest =
		halves.length === 2 && halves[1] ? (halves[1] as string).split(":") : [];
	const fill = 8 - head.length - rest.length;
	if (halves.length === 1 ? head.length !== 8 : fill < 1) return null;
	const all = [
		...head,
		...(halves.length === 2 ? Array(fill).fill("0") : []),
		...rest,
	];
	const groups = all.map((g) =>
		/^[0-9a-f]{1,4}$/i.test(g) ? Number.parseInt(g, 16) : Number.NaN,
	);
	return groups.length === 8 && groups.every((g) => !Number.isNaN(g))
		? groups
		: null;
}

function publicV6(g: number[]): boolean {
	const [a, b] = [g[0] as number, g[1] as number];
	// an IPv4 address written as IPv6 is judged as the IPv4 address it is
	if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
		return publicV4((((g[6] as number) << 16) | (g[7] as number)) >>> 0);
	}
	// only global unicast (2000::/3) is public, less documentation, Teredo and 6to4
	if ((a & 0xe000) !== 0x2000) return false;
	if (a === 0x2001 && (b === 0x0db8 || b === 0x0000)) return false;
	if (a === 0x2002) return false;
	return true;
}

/** Host names that name a place on the deployment's own network, by their last label. */
const LOCAL_SUFFIXES = [
	"localhost",
	"local",
	"internal",
	"lan",
	"intranet",
	"corp",
	"home",
	"home.arpa",
	"localdomain",
	"private",
];

/**
 * Why `host` (a host name or an IP literal, no port) is not a public one, or null where it may be.
 * An IPv6 literal is given without its brackets.
 */
export function publicHostRefusal(host: string): string | null {
	const name = host.toLowerCase().replace(/\.$/, "");
	if (name === "") return "names no host";
	const v4 = v4Number(name);
	if (v4 !== null) {
		return publicV4(v4)
			? null
			: `${host} is a loopback, private, link-local or reserved address`;
	}
	const v6 = v6Groups(name);
	if (v6 !== null) {
		return publicV6(v6)
			? null
			: `${host} is a loopback, private, link-local or reserved address`;
	}
	if (!name.includes(".")) {
		return `${host} is a single-label name, which only resolves on a private network; give its public name`;
	}
	if (LOCAL_SUFFIXES.some((s) => name === s || name.endsWith(`.${s}`))) {
		return `${host} is a name on a private network, not a public host`;
	}
	return null;
}

/**
 * Why `raw` is not an address core may call on a person's word, or null where it is: an http(s) URL
 * with no credentials in it, naming a public host.
 */
export function publicHttpUrlRefusal(raw: string): string | null {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return "not a URL";
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		return `${url.protocol.replace(/:$/, "")}: is not http(s)`;
	}
	if (url.username || url.password) {
		return "a URL carrying credentials is refused; the credential goes in the connection's secrets";
	}
	return publicHostRefusal(url.hostname.replace(/^\[|\]$/g, ""));
}

/** `host` or `host:port`, as a connection names a server without a scheme. */
export function publicHostPortRefusal(value: string): string | null {
	const m = /^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/.exec(value.trim());
	if (!m) return `${value} is not a host or host:port`;
	return publicHostRefusal((m[1] as string).replace(/^\[|\]$/g, ""));
}

/** Adds the refusal of `check(value)` to `ctx`, as the issue a schema reports. */
export function refusePrivate(
	check: (value: string) => string | null,
): (value: string, ctx: z.core.$RefinementCtx<string>) => void {
	return (value, ctx) => {
		const why = check(value);
		if (why !== null) {
			ctx.addIssue({
				code: "custom",
				message: `${why}; Forge calls only a public address, and this one would reach the network Forge itself runs in`,
			});
		}
	};
}

/** The superRefine of a URL a person types that core will call. */
export const refusePrivateUrl = refusePrivate(publicHttpUrlRefusal);
/** The superRefine of a `host[:port]` a person types that core will call. */
export const refusePrivateHostPort = refusePrivate(publicHostPortRefusal);
