// The kit Select lists its options only while open (base-ui portals the listbox to <body>), so a test
// opens it first, as a person does.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect } from "vitest";

/** Opens the Select `trigger` names and chooses the option reading `option`. */
export async function pick(trigger: HTMLElement, option: string | RegExp): Promise<void> {
  const user = userEvent.setup();
  await user.click(trigger);
  await user.click(await screen.findByRole("option", { name: option }));
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
}

/** What the Select `trigger` names offers, in order. */
export async function optionsOf(trigger: HTMLElement): Promise<string[]> {
  const user = userEvent.setup();
  await user.click(trigger);
  const listed = await screen.findAllByRole("option");
  const names = listed.map((o) => o.textContent ?? "");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  return names;
}
