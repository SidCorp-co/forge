// the strings of a testing secret a job's output is scrubbed of one by one (ISS-2413 c4)
export const SCRUB_KEPT_FIELDS: readonly string[] = [
	"kind",
	"host",
	"port",
	"url",
	"endpoint",
	"protocol",
	"loginRoute",
	"tokenPath",
	"signInOrigin",
	"storageOrigin",
	"loginAuth",
];

const DESCRIBING_FIELDS = [
	"loginBody",
	"storage",
	"storageKey",
	"accountField",
];
const ACCOUNT_KEYS = ["email", "username", "login", "identifier", "user"];

interface HeldString {
	field: string;
	value: string;
	describes: boolean;
}

function leavesOf(parsed: unknown): HeldString[] {
	const out: HeldString[] = [];
	const walk = (v: unknown, field: string, describes: boolean): void => {
		if (typeof v === "string") {
			if (!SCRUB_KEPT_FIELDS.includes(field))
				out.push({ field, value: v, describes });
		} else if (Array.isArray(v)) {
			for (const inner of v) walk(inner, field, describes);
		} else if (v && typeof v === "object") {
			for (const [k, inner] of Object.entries(v))
				walk(inner, k, describes || DESCRIBING_FIELDS.includes(k));
		}
	};
	walk(parsed, "", false);
	return out;
}

function parsedOrNull(value: string): unknown {
	try {
		return JSON.parse(value);
	} catch {
		return null;
	}
}

export function scrubbedStringsOf(value: string): string[] {
	const out = [value];
	const parsed = parsedOrNull(value);
	if (!parsed || typeof parsed !== "object") return out;
	out.push(...leavesOf(parsed).map((l) => l.value));
	if (Array.isArray(parsed)) return out;
	const o = parsed as Record<string, unknown>;
	const account = ACCOUNT_KEYS.map((k) => o[k]).find(
		(a) => typeof a === "string",
	);
	if (typeof account === "string" && typeof o.password === "string") {
		const pair = `${account}:${o.password}`;
		const bytes = String.fromCharCode(...new TextEncoder().encode(pair));
		out.push(pair, btoa(bytes));
	}
	return out;
}

export function shortAccountFieldOf(value: string, min: number): string | null {
	const parsed = parsedOrNull(value) as { password?: unknown } | null;
	if (typeof parsed?.password !== "string") return null;
	const short = leavesOf(parsed).find(
		(l) => !l.describes && l.value.length < min,
	);
	return short ? short.field : null;
}
