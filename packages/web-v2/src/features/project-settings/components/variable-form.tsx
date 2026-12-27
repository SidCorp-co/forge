// Adding a value, or changing one (REQ-80 BC-2, REQ-146 BC-6): an environment variable by its key, or
// a secret by `scope/name`, which is always sensitive and on every environment. Key and scope are
// fixed once it exists; a value
// left blank on an edit keeps the stored one. Core refuses what the scope cannot hold (a protected
// variable on a non-production environment, a short secret) and the refusal is shown as it says it.
import { VARIABLE_KEY, type VariableType, type VariableView } from "@forge/contracts/variables";
import { useState } from "react";
import { Banner, Button, Checkbox, Field, Input, NativeSelect, Textarea } from "@/design";
import { formatApiError } from "@/lib/api/error";
import { noAutofill, newSecret } from "@/lib/no-autofill";
import { useCopy } from "@/lib/i18n/interface-language";
import type { ProductCopyKey } from "@/lib/i18n/product-copy";
import { useWriteSecret } from "@/features/project-config";
import { NAME } from "../secret-refs";
import { useCreateVariable, useUpdateVariable } from "../variables";
import { TYPE_LABEL, variableLabel } from "./variable-labels";

const ALL = "";

/** Why a new key cannot be added: a secret is `scope/name` and not already held, a variable a shell name. */
function keyProblem(key: string, rows: VariableView[]): ProductCopyKey | null {
	if (key === "") return null;
	if (!key.includes("/")) return VARIABLE_KEY.test(key) ? null : "settings.project.variables.keyRule";
	const parts = key.split("/");
	if (parts.length !== 2 || !parts.every((p) => NAME.test(p))) return "settings.project.variables.secretKeyRule";
	return rows.some((r) => r.ref === key) ? "settings.project.variables.secretHeld" : null;
}

export function VariableForm({
	projectId,
	environments,
	rows,
	editing,
	onDone,
}: {
	projectId: string;
	environments: { name: string; tier: string }[];
	rows: VariableView[];
	editing: VariableView | null;
	onDone: () => void;
}) {
	const t = useCopy();
	const create = useCreateVariable(projectId);
	const update = useUpdateVariable(projectId);
	const writeSecret = useWriteSecret(projectId);
	const [key, setKey] = useState(() => (editing ? variableLabel(editing) : ""));
	const [environment, setEnvironment] = useState(editing?.environment ?? ALL);
	const [type, setType] = useState<VariableType>(editing?.type ?? "secret");
	const [isProtected, setIsProtected] = useState(editing?.protected ?? false);
	const [value, setValue] = useState("");
	// a named secret: `scope/name` when adding, the row's ref when changing
	const named = editing ? editing.ref !== null : key.includes("/");
	const write = editing ? update : named ? writeSecret : create;
	const problem = editing ? null : keyProblem(key, rows);
	const keyError = problem ? t(problem) : undefined;
	const ready = key !== "" && !keyError && (value !== "" || (editing !== null && !named));
	const submit = () => {
		if (named && !editing) {
			const [scope = "", name = ""] = key.split("/");
			writeSecret.mutate({ scope, name, value }, { onSuccess: onDone });
		} else if (editing) {
			update.mutate(
				{
					variable: editing.id,
					body: { baseVersion: editing.version, ...(named ? {} : { type, protected: isProtected }), ...(value === "" ? {} : { value }) },
				},
				{ onSuccess: onDone },
			);
		} else {
			create.mutate({ key, value, environment: environment === ALL ? null : environment, type, protected: isProtected }, { onSuccess: onDone });
		}
	};
	return (
		<div className="mb-4 space-y-3 border-b border-line-subtle pb-4" data-testid="variable-form">
			<div className="flex flex-wrap items-start gap-3">
				<div className="w-64 max-w-full">
					<Field label={t("settings.project.variables.key")} error={keyError}>
						<Input {...noAutofill("variable-key")} value={key} disabled={editing !== null} onChange={(e) => setKey(e.target.value)} placeholder="DATABASE_URL" />
					</Field>
				</div>
				{!named && (
					<ScopeAndType
						environments={environments}
						fixedScope={editing !== null}
						environment={environment}
						onEnvironment={setEnvironment}
						type={type}
						onType={setType}
					/>
				)}
			</div>
			<Field label={editing ? t("settings.project.variables.newValue") : t("settings.project.variables.value")}>
				{type === "file" && !named ? (
					<Textarea value={value} onChange={(e) => setValue(e.target.value)} rows={4} />
				) : (
					<Input {...(named || type === "secret" ? newSecret("variable-value") : noAutofill("variable-value"))} value={value} onChange={(e) => setValue(e.target.value)} />
				)}
			</Field>
			{!named && <Checkbox checked={isProtected} onChange={setIsProtected} label={t("settings.project.variables.protectedLabel")} />}
			{write.isError && <Banner tone="danger">{formatApiError(write.error)}</Banner>}
			<div className="flex gap-2">
				<Button variant="primary" disabled={!ready || write.isPending} loading={write.isPending} onClick={submit} className="min-h-11">
					{editing ? t("settings.project.variables.save") : t("settings.project.variables.add")}
				</Button>
				<Button variant="ghost" onClick={onDone} className="min-h-11">
					{t("common.cancel")}
				</Button>
			</div>
		</div>
	);
}

function ScopeAndType({
	environments,
	fixedScope,
	environment,
	onEnvironment,
	type,
	onType,
}: {
	environments: { name: string; tier: string }[];
	fixedScope: boolean;
	environment: string;
	onEnvironment: (v: string) => void;
	type: VariableType;
	onType: (v: VariableType) => void;
}) {
	const t = useCopy();
	return (
		<>
			<div className="w-48 max-w-full">
				<Field label={t("settings.project.variables.environment")}>
					<NativeSelect
						value={environment}
						disabled={fixedScope}
						onChange={(e) => onEnvironment(e.target.value)}
						options={[
							{ value: ALL, label: t("settings.project.variables.allEnvironments") },
							...environments.map((e) => ({ value: e.name, label: `${e.name} (${e.tier})` })),
						]}
					/>
				</Field>
			</div>
			<div className="w-40 max-w-full">
				<Field label={t("settings.project.variables.type")}>
					<NativeSelect
						value={type}
						onChange={(e) => onType(e.target.value as VariableType)}
						options={(Object.keys(TYPE_LABEL) as VariableType[]).map((v) => ({ value: v, label: t(TYPE_LABEL[v]) }))}
					/>
				</Field>
			</div>
		</>
	);
}
