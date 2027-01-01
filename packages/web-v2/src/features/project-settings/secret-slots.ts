// The writes of a requested or declared entry (ISS-1348, ISS-2407): its one-time write URL, and
// its value written through the slot's own door, which judges it (a variable, a project secret,
// a connection's credential). No value is ever read back.
import type { SecretForm, SecretSlotDoor, SecretWriteMinted } from "@forge/contracts/secret-slots";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";

export const secretSlotsApi = {
	mint: (id: string, ask: string) =>
		apiClient<SecretWriteMinted>(`/projects/${id}/support/secrets/requests/${ask}/write-url`, { method: "POST" }),
	/** The value written at the door the slot names; a variable not held yet is added a secret (a file where its form is one). */
	write: (id: string, door: SecretSlotDoor, value: string, form: SecretForm, tier: string | null) => {
		if (door.kind === "variable") {
			return door.variable
				? apiClient(`/projects/${id}/variables/${door.variable.id}`, {
						method: "PUT",
						body: JSON.stringify({ baseVersion: door.variable.version, value }),
					})
				: apiClient(`/projects/${id}/variables`, {
						method: "POST",
						body: JSON.stringify({
							key: door.key,
							environment: door.environment,
							value,
							secret: true,
							// a production value an agent asked for reaches production alone (REQ-80 BC-2)
							protected: tier === "production",
						}),
					});
		}
		if (door.kind === "secret") {
			return apiClient(`/projects/${id}/variables`, {
				method: "POST",
				body: JSON.stringify({ key: `secret://${door.scope}/${door.name}`, value, environment: null, secret: true, protected: false }),
			});
		}
		return apiClient(`/integration-connections/${door.connection}`, {
			method: "PATCH",
			body: JSON.stringify({ secrets: { [door.field]: value } }),
		});
	},
};

/** A slot's value saved; the list reads itself again, and the receipt reaches the asking thread from core. */
export function useFillSlot(id: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (w: { door: SecretSlotDoor; value: string; form: SecretForm; tier: string | null }) =>
			secretSlotsApi.write(id, w.door, w.value, w.form, w.tier),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: ["project", id, "variables"] });
			void qc.invalidateQueries({ queryKey: ["integration-connections"] });
		},
	});
}

export const useMintWriteUrl = (id: string) => useMutation({ mutationFn: (ask: string) => secretSlotsApi.mint(id, ask) });
