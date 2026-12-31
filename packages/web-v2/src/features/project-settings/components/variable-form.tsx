// Adding or changing a value: a variable by key, a secret by `scope/name` (REQ-146 BC-6).
import { VARIABLE_KEY, type VariableView } from "@forge/contracts/variables";
import { useState } from "react";
import { Banner, Button, Checkbox, Field, Input, Select, Textarea } from "@/design";
import { formatApiError } from "@/lib/api/error";
import { noAutofill, newSecret } from "@/lib/no-autofill";
import { useCopy } from "@/lib/i18n/interface-language";
import type { ProductCopyKey } from "@/lib/i18n/product-copy";
import { useWriteSecret } from "@/features/project-config";
import { NAME } from "../secret-refs";
import { useCreateVariable, useUpdateVariable } from "../variables";
import { variableLabel } from "./variable-labels";

const ALL = "";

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
	const [secret, setSecret] = useState(editing?.secret ?? true);
	const [isProtected, setIsProtected] = useState(editing?.protected ?? false);
	const [value, setValue] = useState("");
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
					body: { baseVersion: editing.version, ...(named ? {} : { secret, protected: isProtected }), ...(value === "" ? {} : { value }) },
				},
				{ onSuccess: onDone },
			);
		} else {
			create.mutate({ key, value, environment: environment === ALL ? null : environment, secret, protected: isProtected }, { onSuccess: onDone });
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
					<Scope environments={environments} fixedScope={editing !== null} environment={environment} onEnvironment={setEnvironment} />
				)}
			</div>
			<ValueInput label={editing ? t("settings.project.variables.newValue") : t("settings.project.variables.value")} secret={named || secret} value={value} onChange={setValue} />
			{!named && <Checkbox checked={secret} onChange={setSecret} label={t("settings.project.variables.secretLabel")} />}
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

/** One value box: masked where the entry is secret, which may also be read from a file (a key file, a certificate). */
function ValueInput({ label, secret, value, onChange }: { label: string; secret: boolean; value: string; onChange: (v: string) => void }) {
	const t = useCopy();
	// a file's lines would be lost in a one-line box, so a value holding them is drawn as text
	const lines = value.includes("\n");
	return (
		<div className="space-y-2">
			<Field label={label}>
				{lines ? (
					<Textarea value={value} onChange={(e) => onChange(e.target.value)} rows={4} />
				) : (
					<Input {...(secret ? newSecret("variable-value") : noAutofill("variable-value"))} value={value} onChange={(e) => onChange(e.target.value)} />
				)}
			</Field>
			{secret && (
				<input
					type="file"
					aria-label={t("settings.project.variables.fromFile")}
					className="fg-body-sm block w-full max-w-md rounded-md border border-dashed border-line px-3 py-2 file:mr-3 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:py-1 file:text-13"
					onChange={(e) => void e.target.files?.[0]?.text().then(onChange)}
				/>
			)}
		</div>
	);
}

function Scope({
	environments,
	fixedScope,
	environment,
	onEnvironment,
}: {
	environments: { name: string; tier: string }[];
	fixedScope: boolean;
	environment: string;
	onEnvironment: (v: string) => void;
}) {
	const t = useCopy();
	return (
		<div className="w-48 max-w-full">
			<Field label={t("settings.project.variables.environment")}>
				<Select
					value={environment}
					disabled={fixedScope}
					onChange={(v) => onEnvironment(v)}
					options={[
						{ value: ALL, label: t("settings.project.variables.allEnvironments") },
						...environments.map((e) => ({ value: e.name, label: `${e.name} (${e.tier})` })),
					]}
				/>
			</Field>
		</div>
	);
}
