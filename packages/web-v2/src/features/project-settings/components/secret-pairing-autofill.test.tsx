// A text input beside a password input reads to Chrome and to password managers as a login form
// (ISS-2142). A rule a person cannot see in jsdom: the attributes that say otherwise, on every
// form that pairs a plain input with a masked one.
import { render } from "@testing-library/react";
import { describe, it } from "vitest";
import { expectPairing } from "@/test/autofill-pairing";
import { ValueForm } from "./secrets/value-form";
import { VariableForm } from "./variable-form";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

describe("a text input beside a password input is marked as no login", () => {
	it("Settings > Variables: the Key beside a secret Value", () => {
		const client = new QueryClient();
		const { container } = render(
			<QueryClientProvider client={client}>
				<VariableForm projectId="p" environments={[]} rows={[]} editing={{ type: "secret", ref: null, key: "K", environment: null, protected: false, id: "i", version: 1 } as never} onDone={() => {}} />
			</QueryClientProvider>,
		);
		// editing a secret: the Key is a text input, the Value masked
		expectPairing(container);
	});

	it("Secrets: a structured value's plain fields beside its secret ones", () => {
		const { container } = render(
			<ValueForm
				form={{ kind: "fields", fields: [{ key: "host", label: "Host", secret: false }, { key: "password", label: "Password", secret: true }] } as never}
				saving={false}
				error={null}
				onSave={() => {}}
			/>,
		);
		expectPairing(container);
	});

});
