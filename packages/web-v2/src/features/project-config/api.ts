import type { VariableView } from "@forge/contracts/variables";
import { apiClient } from "@/lib/api/client";
import type {
	BindingList,
	EffectiveConfig,
	EnvironmentStateList,
	SecretName,
	SecretNameList,
	TestingProfileList,
	V1Read,
	V1Write,
	V1Written,
} from "./types";

const put = (path: string, write: V1Write) =>
	apiClient<V1Written>(path, { method: "PUT", body: JSON.stringify(write) });

export const configApi = {
	getProjectDocument: (id: string) => apiClient<V1Read>(`/projects/${id}/config`),

	putProjectDocument: (id: string, write: V1Write) => put(`/projects/${id}/config`, write),

	getPolicy: (id: string) => apiClient<V1Read>(`/projects/${id}/policy`),

	putPolicy: (id: string, write: V1Write) => put(`/projects/${id}/policy`, write),

	listTestingProfiles: (id: string) =>
		apiClient<TestingProfileList>(`/projects/${id}/testing-profiles`),

	putTestingProfile: (id: string, profileId: string, write: V1Write) =>
		put(`/projects/${id}/testing-profiles/${encodeURIComponent(profileId)}`, write),

	deleteTestingProfile: (id: string, profileId: string) =>
		apiClient<{ deleted: true; profileId: string }>(
			`/projects/${id}/testing-profiles/${encodeURIComponent(profileId)}`,
			{ method: "DELETE" },
		),

	/** The project's own named secrets, read off the variables list (ISS-2321). */
	listSecretNames: (id: string): Promise<SecretNameList> =>
		apiClient<{ variables: VariableView[] }>(`/projects/${id}/variables`).then((read) => {
			const secrets = read.variables.flatMap((v) => {
				const [scope, name] = v.ref?.split("/") ?? [];
				return v.ref === null || v.shared || !scope || !name
					? []
					: [{ ref: `secret://${v.ref}`, scope, name, updatedAt: v.updatedAt }];
			});
			return { secrets, returned: secrets.length };
		}),

	putSecret: (id: string, scope: string, name: string, value: string) =>
		apiClient<SecretName>(`/projects/${id}/variables`, {
			method: "POST",
			body: JSON.stringify({ key: `secret://${scope}/${name}`, value, environment: null, secret: true, protected: false }),
		}),

	listBindings: (id: string) => apiClient<BindingList>(`/projects/${id}/bindings`),

	getBinding: (id: string, bindingId: string) =>
		apiClient<V1Read>(`/projects/${id}/bindings/${encodeURIComponent(bindingId)}`),

	putBinding: (id: string, bindingId: string, write: V1Write) =>
		put(`/projects/${id}/bindings/${encodeURIComponent(bindingId)}`, write),

	getEffective: (id: string) => apiClient<EffectiveConfig>(`/projects/${id}/config/effective`),

	getEnvironmentState: (id: string) =>
		apiClient<EnvironmentStateList>(`/projects/${id}/environments/state`),
};
