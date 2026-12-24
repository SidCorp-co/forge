// A text input that sits beside a password input reads, to Chrome and to password managers, as the
// username of a login form (ISS-2142). These are the attributes that say it is not one.
export function noAutofill(name: string) {
	return {
		name,
		autoComplete: "off",
		"data-1p-ignore": true,
		"data-lpignore": "true",
		"data-form-type": "other",
	} as const;
}
