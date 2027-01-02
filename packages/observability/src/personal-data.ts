import { scrubLogText } from "./secret-scrub.js";

/** What a redaction replaced, by kind; `secret` counts lines the secret scrubber changed. */
type PersonalDataKind = "email" | "number" | "name" | "address" | "secret";

interface PersonalDataScrub {
	text: string;
	redactions: Record<PersonalDataKind, number>;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

// a run of 9 to 19 digits is a phone, national id or card number, however its groups are
// split: any space (a pasted number carries no-break and thin ones), a dot, a hyphen or dash, or
// an area code in brackets. A date holds at most 8 digits, and the hour after it is cut off at
// its colon, so a date and a time are left alone
const SEPARATOR = "[\\p{Zs}\\t.()\\-\\u2010-\\u2015]";
const DIGIT_RUN = new RegExp(`\\+?\\(?\\d(?:${SEPARATOR}*\\d){7,}`, "gu");
const HOUR_TAIL = new RegExp(`${SEPARATOR}+\\d{1,2}$`, "u");
// a run too long to be one number is two written side by side: each Vietnamese mobile (0 and
// nine digits) or landline (0 and ten) inside it is masked, opening and ending where a group does
const ONE_PHONE = new RegExp(`(?<!\\d)(?:\\+84|\\(?0)(?:${SEPARATOR}*\\d){9,10}(?!\\d)`, "gu");
const MIN_DIGITS = 9;
const MAX_DIGITS = 19;

const digitCount = (run: string) => run.replace(/\D/g, "").length;

function maskNumbers(text: string, onNumber: () => void): string {
	const mask = () => {
		onNumber();
		return PERSONAL_DATA_PLACEHOLDER.number;
	};
	const maskRun = (run: string): string => {
		const digits = digitCount(run);
		if (digits < MIN_DIGITS) return run;
		if (digits <= MAX_DIGITS) return mask();
		return run.replace(ONE_PHONE, mask);
	};
	return text.replace(DIGIT_RUN, (run: string, at: number) => {
		if (!/^:\d/.test(text.slice(at + run.length, at + run.length + 2))) return maskRun(run);
		const hour = HOUR_TAIL.exec(run);
		if (!hour) return run;
		return maskRun(run.slice(0, hour.index)) + hour[0];
	});
}

const NAME_LABELS = [
	"name",
	"full[ _]?name",
	"patient",
	"patient name",
	"bệnh nhân",
	"tên",
	"họ tên",
	"họ và tên",
	"người bệnh",
	"bn",
	"ho ten",
	"ho va ten",
];

// a shop's run log names its buyer under these; each labels a person, whatever follows it
const CUSTOMER_LABELS = [
	"customer(?:[ _]?name)?",
	"buyer(?:[ _]?name)?",
	"recipient(?:[ _]?name)?",
	"consignee",
	"khách hàng",
	"tên khách hàng",
	"tên khách",
	"khách",
	"kh",
	"người nhận",
	"người mua",
	"người gửi",
	"người đặt",
	"người liên hệ",
	"khach hang",
	"ten khach hang",
	"ten khach",
	"nguoi nhan",
	"nguoi mua",
	"nguoi gui",
];

// these also label a program ("client: undici", "sender: queue"), so only a capitalised value is a person
const MAYBE_PERSON_LABELS = ["client(?:[ _]?name)?", "contact(?:[ _]?name)?", "sender", "receiver"];
const MAYBE_PERSON = new RegExp(`^(?:${MAYBE_PERSON_LABELS.join("|")})\\s*[:=]`, "iu");

// a labelled field names a person up to the end of its clause; one already scrubbed stays, and a
// value with no letter in it is a count or a number, left to the number rule
const LABELLED = new RegExp(
	`(^|[\\s(\\[,;])((?:${[...NAME_LABELS, ...CUSTOMER_LABELS, ...MAYBE_PERSON_LABELS].join("|")})\\s*[:=]\\s*)(?!\\s*\\[name\\])([^\\n,;)\\]]+)`,
	"giu",
);

// the same person fields as a JSON or query key: `"customer_name": "Nguyen Van An"`
const QUOTED_KEY = new RegExp(
	`(["'])((?:full_?name|patient_?name|customer(?:_?name)?|buyer(?:_?name)?|recipient(?:_?name)?|consignee|client_?name|contact_?name|khach_?hang|ten_?khach(?:_?hang)?|nguoi_?nhan|ho_?ten)\\1\\s*:\\s*)(["'])(?!\\[name\\])((?:(?!\\3)[^\\n])+)\\3`,
	"giu",
);

function scrubLabelled(text: string, onName: () => void): string {
	const out = text.replace(LABELLED, (m, lead: string, label: string, value: string) => {
		if (!/\p{L}/u.test(value)) return m;
		if (MAYBE_PERSON.test(label) && !/^\p{Lu}/u.test(value)) return m;
		onName();
		return `${lead}${label}${PERSONAL_DATA_PLACEHOLDER.name}`;
	});
	return out.replace(QUOTED_KEY, (_m, quote: string, key: string, valueQuote: string) => {
		onName();
		return `${quote}${key}${valueQuote}${PERSONAL_DATA_PLACEHOLDER.name}${valueQuote}`;
	});
}

const WORD = "\\p{Lu}\\p{M}*[\\p{L}\\p{M}]*";
const GAP = "[^\\S\\n]+";
const NOT_AFTER_LETTER = "(?<![\\p{L}\\p{M}\\d_])";
const NOT_BEFORE_LETTER = "(?![\\p{L}\\p{M}])";

// two to four capitalised words after a patient noun; "Patient" capitalised opens headings
// ("Patient Care Coordination"), so the English marker counts only in lower case
const MARKED = new RegExp(
	`(^|[\\s(\\[,;])((?:[bB]ệnh nhân|[nN]gười bệnh|patient|BN)${GAP})(${WORD}(?:${GAP}${WORD}){1,3})${NOT_BEFORE_LETTER}`,
	"gu",
);

const SURNAMES = [
	"Nguyễn", "Trần", "Lê", "Phạm", "Hoàng", "Huỳnh", "Phan", "Vũ", "Võ", "Đặng",
	"Bùi", "Đỗ", "Hồ", "Ngô", "Dương", "Lý", "Đinh", "Đoàn", "Trịnh", "Trương",
	"Lâm", "Mai", "Đào", "Cao", "Hà", "Lưu", "Tạ", "Châu", "Tô", "Vương",
	"Phùng", "Quách", "Lương", "Thái", "Kiều", "Diệp", "Triệu", "Lục", "Khúc", "Ông",
].flatMap((s) => [s, s.toUpperCase()]);

/** Upper case with the marks taken off: "Hồ Sơ", "HO SO" and "Ho So" read alike. */
const fold = (s: string) =>
	s.normalize("NFD").replace(/\p{M}/gu, "").replace(/[đĐ]/gu, "D").toUpperCase();

// a place, or a common term, that opens with a surname is not a person: matched on the
// surname and the word after it, in either case, with or without its marks
const NOT_A_NAME = new Set(
	[
		"Hà Nội", "Hà Giang", "Hà Nam", "Hà Tĩnh", "Hà Đông", "Hà Tiên",
		"Hồ Chí", "Hồ Sơ", "Hồ Gươm", "Hồ Tây", "Hỗ Trợ",
		"Lâm Đồng", "Lâm Sàng",
		"Cao Bằng", "Cao Cấp", "Cao Huyết", "Cao Đẳng", "Cao Điểm", "Cao Su",
		"Thái Bình", "Thái Nguyên", "Thái Lan", "Thái Độ",
		"Châu Âu", "Châu Á", "Châu Phi", "Châu Mỹ", "Châu Đốc", "Châu Thành",
		"Phan Thiết", "Phan Rang",
		"Lý Do", "Lý Lịch", "Lý Thuyết", "Lý Sơn",
		"Đào Tạo", "Dương Tính", "Dương Lịch", "Phạm Vi", "Trương Lực",
		"Lưu Ý", "Lưu Trữ", "Lưu Lượng", "Lương Tháng", "Lương Cơ", "Lương Thưởng",
		"Triệu Chứng", "Ông Bà",
		// written without marks these words share a surname's letters
		"Đăng Nhập", "Đăng Ký", "Đăng Xuất", "Đang Chờ", "Đang Xử", "Đang Chạy",
		"Phản Hồi", "Phần Mềm", "Phân Quyền", "Phân Loại", "Phân Tích", "Phân Công",
		"Đường Dẫn", "Độ Dài", "Độ Ưu", "Lệ Phí", "Vô Hiệu", "Hồ Sơ",
	].map(fold),
);

const UNLABELLED = new RegExp(
	`${NOT_AFTER_LETTER}(?:${SURNAMES.join("|")})(?:${GAP}${WORD}){1,3}${NOT_BEFORE_LETTER}`,
	"gu",
);

// the same surnames typed without their marks, as an order form often has them. Bare, "Le",
// "Do" or "Ho" is also an English or French word, so a short one needs two given names after it,
// and each given name must read as one Vietnamese syllable ("Do Not Merge" stops at "Merge")
const PLAIN_SURNAMES: Record<string, number> = {
	Nguyen: 1, Tran: 1, Pham: 1, Hoang: 1, Huynh: 1, Duong: 1,
	Le: 2, Vu: 2, Vo: 2, Dang: 2, Bui: 2, Do: 2, Ho: 2, Ngo: 2, Ly: 2,
};
const PLAIN_SURNAME = Object.keys(PLAIN_SURNAMES).flatMap((s) => [s, s.toUpperCase()]);
const UNLABELLED_PLAIN = new RegExp(
	`${NOT_AFTER_LETTER}(?:${PLAIN_SURNAME.join("|")})(?:${GAP}${WORD}){1,3}${NOT_BEFORE_LETTER}`,
	"gu",
);
const SYLLABLE =
	/^(?:NGH|NG|NH|CH|GH|GI|KH|PH|QU|TH|TR|[BCDGHKLMNPRSTVX])?[AEIOUY]{1,3}(?:CH|NG|NH|[CMNPT])?$/u;
// English words of a syllable's shape that no Vietnamese given name is
const NOT_GIVEN = new Set(["NOT", "IT", "IS", "IN", "ON", "AT", "TO", "SO", "NO", "GO", "BE", "HE", "WE", "ME", "DO", "SET", "GET", "LET", "PUT", "RUN", "CAN", "THE"]);
const isGivenName = (word: string) => SYLLABLE.test(fold(word)) && !NOT_GIVEN.has(fold(word));

/** How many of a match's words a person's name spans, 0 where it is not one. */
function nameSpan(words: string[], plain: boolean): number {
	const [surname = "", first = ""] = words;
	if (NOT_A_NAME.has(fold(`${surname} ${first}`))) return 0;
	if (!plain) return words.length;
	const need = PLAIN_SURNAMES[surname[0] + surname.slice(1).toLowerCase()] ?? 1;
	let given = 0;
	while (given < words.length - 1 && isGivenName(words[given + 1] ?? "")) given += 1;
	return given >= need ? given + 1 : 0;
}

function scrubSurnameLed(text: string, pattern: RegExp, plain: boolean, onName: () => void): string {
	let out = "";
	let last = 0;
	pattern.lastIndex = 0;
	for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
		const words = m[0].split(/([^\S\n]+)/u);
		const span = nameSpan(words.filter((_w, i) => i % 2 === 0), plain);
		if (span === 0) {
			pattern.lastIndex = m.index + (words[0] ?? "").length;
			continue;
		}
		const name = words.slice(0, span * 2 - 1).join("");
		onName();
		out += text.slice(last, m.index) + PERSONAL_DATA_PLACEHOLDER.name;
		last = m.index + name.length;
		pattern.lastIndex = last;
	}
	return out + text.slice(last);
}

// a street address: a house number (12, 12A, 12/3, 45-47) with the street after it. Vietnamese
// forms open with "số" or name a street word (đường, phố, ngõ, hẻm); with neither, the district
// or ward after a comma says it is one. The district and city that follow go with it
const HOUSE = "\\d{1,5}[A-Za-z]?(?:[/-]\\d{1,5}[A-Za-z]?)*";
/** A Vietnamese word as it is written: in lower case, opening with a capital, or all capitals. */
const anyCase = (words: string[]) =>
	`(?:${words.flatMap((w) => [w, w[0]?.toUpperCase() + w.slice(1), w.toUpperCase()]).join("|")})`;
const LANE_WORD = anyCase(["ngõ", "ngo", "ngách", "ngach", "hẻm", "hem", "kiệt", "kiet"]);
const STREET_WORD = anyCase(["đường", "duong", "phố", "pho", "đại lộ", "dai lo", "ngõ", "ngo", "hẻm", "hem", "kiệt", "kiet"]);
const NUMBER_WORD = anyCase(["số nhà", "so nha"]);
const NUMBER_MARK = anyCase(["số", "so", "sn"]);
const PLACE_WORD = "[\\p{L}\\p{M}\\d]+(?:[./][\\p{L}\\p{M}\\d]+)*";
const PLACE = `${PLACE_WORD}(?:${GAP}${PLACE_WORD}){0,3}`;
// an area's name is capitalised or a number, so the words after it ("Quận 1 trước 5h") stay
const AREA_WORD = "(?:\\p{Lu}\\p{M}*[\\p{L}\\p{M}]*|\\d{1,3}[A-Za-z]?)";
const AREA_NAME = `${AREA_WORD}(?:${GAP}${AREA_WORD}){0,3}`;
// a ward, district or city: spelled out, or short as "Q.1", "P5", "TP.HCM"
const AREA = `(?:${anyCase(["phường", "phuong", "quận", "quan", "huyện", "huyen", "xã", "thị xã", "thị trấn", "thành phố", "thanh pho", "tỉnh", "tinh"])}${GAP}${AREA_NAME}|[PQpq]\\.?(?:${GAP})?\\d{1,2}(?![\\p{L}\\d])|(?:TP|Tp|tp)\\.(?:${GAP})?${AREA_NAME}|(?:TP|Tp)${GAP}${AREA_NAME})`;
const AREAS = `(?:\\s*,\\s*${AREA})*`;
const LANES = `(?:\\s*,?${GAP}${LANE_WORD}${GAP}${HOUSE})*`;
const ADDRESS_VI = new RegExp(
	[
		`${NUMBER_WORD}${GAP}${HOUSE}${LANES}(?:\\s*,?${GAP}${STREET_WORD}${GAP}${PLACE}|${GAP}${PLACE})?${AREAS}`,
		`(?:${NUMBER_MARK}${GAP})?${HOUSE}${LANES}\\s*,?${GAP}${STREET_WORD}${GAP}${PLACE}${AREAS}`,
		`${HOUSE}${GAP}${WORD}(?:${GAP}${WORD}){0,4}(?=\\s*,\\s*${AREA})${AREAS}`,
	]
		.map((form) => `${NOT_AFTER_LETTER}(?:${form})${NOT_BEFORE_LETTER}`)
		.join("|"),
	"gu",
);
const STREET_TYPE =
	"(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Place|Pl|Terrace|Way|Highway|Hwy)";
const ADDRESS_EN = new RegExp(
	`${NOT_AFTER_LETTER}\\d{1,5}[A-Za-z]?${GAP}(?:[A-Z][a-z]+${GAP}){1,3}${STREET_TYPE}\\b\\.?(?:,?${GAP}(?:Apt|Apartment|Suite|Unit|Ste)\\.?${GAP}[A-Za-z0-9-]+)?`,
	"gu",
);

// two or three capitalised words written just before an address are whom it is for
const ADDRESSEE = new RegExp(`${NOT_AFTER_LETTER}${WORD}(?:${GAP}${WORD}){1,2}(?=,?${GAP}\\[address\\])`, "gu");

function scrubAddresses(text: string, onAddress: () => void, onName: () => void): string {
	const mask = () => {
		onAddress();
		return PERSONAL_DATA_PLACEHOLDER.address;
	};
	return text
		.replace(ADDRESS_VI, mask)
		.replace(ADDRESS_EN, mask)
		.replace(ADDRESSEE, () => {
			onName();
			return PERSONAL_DATA_PLACEHOLDER.name;
		});
}

const PERSONAL_DATA_PLACEHOLDER = {
	email: "[email]",
	number: "[number]",
	name: "[name]",
	address: "[address]",
} as const;

/**
 * Redacts personal data a sensitive project must not store or send to a provider: email
 * addresses, phone / id / card numbers, street addresses, labelled (a patient's, a customer's),
 * patient-marked and surname-led names, and every secret shape `scrubLogText` knows. Text is read
 * in NFC, so a name typed decomposed is one word.
 *
 * Trade-off, chosen: an unlabelled name is recognised only when it opens with one of the common
 * surnames above, title-case or uppercase, with or without its marks, followed by capitalised
 * words. A name with a rarer surname still passes unscrubbed, and a capitalised phrase opening
 * with a surname (a street such as Lê Lợi, a clinic named for its founder) is scrubbed unless
 * `NOT_A_NAME` lists it: over-scrubbing loses a word, leaking loses a patient or a customer.
 */
export function scrubPersonalData(input: string): PersonalDataScrub {
	const redactions: Record<PersonalDataKind, number> = {
		email: 0,
		number: 0,
		name: 0,
		address: 0,
		secret: 0,
	};
	const onName = () => {
		redactions.name += 1;
	};
	const normalised = input.normalize("NFC");
	const secretsOut = scrubLogText(normalised);
	if (secretsOut !== normalised) {
		const before = normalised.split("\n");
		redactions.secret = secretsOut
			.split("\n")
			.filter((line, i) => line !== before[i]).length;
	}
	let text = secretsOut.replace(EMAIL, () => {
		redactions.email += 1;
		return PERSONAL_DATA_PLACEHOLDER.email;
	});
	// before the names, so "12 Nguyễn Trãi, Quận 1" goes whole rather than as "12 [name], Quận 1"
	text = scrubAddresses(
		text,
		() => {
			redactions.address += 1;
		},
		onName,
	);
	text = scrubLabelled(text, onName);
	text = text.replace(MARKED, (_m, lead: string, marker: string) => {
		onName();
		return `${lead}${marker}${PERSONAL_DATA_PLACEHOLDER.name}`;
	});
	text = scrubSurnameLed(text, UNLABELLED, false, onName);
	text = scrubSurnameLed(text, UNLABELLED_PLAIN, true, onName);
	text = maskNumbers(text, () => {
		redactions.number += 1;
	});
	return { text, redactions };
}

/** `text` with every email address replaced, and nothing else changed. */
export function scrubEmails(text: string): string {
	return text.replace(EMAIL, PERSONAL_DATA_PLACEHOLDER.email);
}

/** How many things a scrub replaced. */
export const redactionCount = (r: Record<PersonalDataKind, number>) =>
	r.email + r.number + r.name + r.address + r.secret;
