import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { expectPairing } from "@/test/autofill-pairing";
import { RefreshPairFields } from "./tokens";

describe("Integrations > Autoflow token pair", () => {
	it("marks the client id beside the refresh token as no login", () => {
		const { container } = render(<RefreshPairFields value={{ token: "", refreshToken: "", clientId: "" }} onChange={() => {}} />);
		expectPairing(container);
		expect(screen.getAllByRole("textbox")).toHaveLength(1);
	});
});
