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

// The password input of that same form: a NEW secret, never a stored login for the browser to fill.
export function newSecret(name: string) {
	return { type: "password", name, autoComplete: "new-password" } as const;
}
