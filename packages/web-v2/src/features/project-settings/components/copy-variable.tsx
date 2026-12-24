// A secret-typed variable's one-click Copy (ISS-2135): the value goes from a server act (audited as
// `copied`) straight to the clipboard and is never drawn or kept in state; only the outcome is.
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/design";
import { formatApiError } from "@/lib/api/error";
import { useCopy } from "@/lib/i18n/interface-language";
import { refreshVariableEvents, variablesApi } from "../variables";

export function CopyVariable({ projectId, variableId, name }: { projectId: string; variableId: string; name: string }) {
	const t = useCopy();
	const client = useQueryClient();
	const [state, setState] = useState<"idle" | "busy" | "copied">("idle");
	const [error, setError] = useState<string | null>(null);
	const copy = () => {
		setState("busy");
		setError(null);
		variablesApi
			.copy(projectId, variableId)
			.then(async (r) => {
				if (!navigator.clipboard) throw new Error(t("settings.project.variables.copyFailed"));
				await navigator.clipboard.writeText(r.value);
				setState("copied");
				setTimeout(() => setState("idle"), 1500);
			})
			.catch((err: unknown) => {
				setState("idle");
				setError(formatApiError(err));
			})
			.finally(() => void refreshVariableEvents(client, projectId));
	};
	return (
		<span className="inline-flex items-center gap-2">
			<Button
				variant="ghost"
				size="sm"
				icon={state === "copied" ? "check" : "link"}
				loading={state === "busy"}
				aria-label={t("settings.project.variables.copyNamed", { key: name })}
				onClick={copy}
			>
				{state === "copied" ? t("settings.project.variables.copied") : t("settings.project.variables.copy")}
			</Button>
			{error && <span className="text-12 text-danger">{error}</span>}
		</span>
	);
}
