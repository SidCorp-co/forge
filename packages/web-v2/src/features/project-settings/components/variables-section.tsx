// The Values list of Settings → Variables & Secrets (REQ-80 BC-1, BC-2, BC-6): every entry as key, scope, plain or secret, and
// protected flag in one flush table, like GitLab's CI/CD variables. A holder of env.manage reads a
// plain value inline, reveals a secret one at a time, adds, edits and deletes, and decides what
// agents proposed; anyone else reads names. Values are never kept past the row that revealed them.
import type { VariableView } from "@forge/contracts/variables";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
	Badge,
	Button,
	ConfirmDialog,
	EmptyState,
	ErrorState,
	IconButton,
	Skeleton,
	Table,
	TBody,
	TD,
	TH,
	THead,
	TR,
} from "@/design";
import { formatApiError } from "@/lib/api/error";
import { useCopy } from "@/lib/i18n/interface-language";
import { refreshVariableEvents, useDeleteVariable, useVariables, variablesApi } from "../variables";
import { CopyVariable } from "./copy-variable";
import { VariableForm } from "./variable-form";
import { variableLabel } from "./variable-labels";
import { VariableHistory, VariableProposals } from "./variable-proposals";

export function VariablesList({ projectId, linkedRow }: { projectId: string; linkedRow: string | null }) {
	const t = useCopy();
	const listQ = useVariables(projectId);
	const [editing, setEditing] = useState<VariableView | "new" | null>(null);
	const [deleting, setDeleting] = useState<VariableView | null>(null);
	const remove = useDeleteVariable(projectId);
	const read = listQ.data;
	return (
		<div className="pb-6">
				<div className="mb-3 flex items-center justify-end gap-3">
					{read?.canManage && editing === null && (
						<Button variant="primary" onClick={() => setEditing("new")} className="min-h-11">
							{t("settings.project.variables.add")}
						</Button>
					)}
				</div>
				{listQ.isLoading ? (
					<Skeleton className="h-9 w-full rounded-md" />
				) : listQ.isError ? (
					<ErrorState message={formatApiError(listQ.error)} onRetry={() => void listQ.refetch()} />
				) : read ? (
					<>
						{editing !== null && (
							<VariableForm
								key={editing === "new" ? "new" : editing.id}
								projectId={projectId}
								environments={read.environments}
								rows={read.variables}
								editing={editing === "new" ? null : editing}
								onDone={() => setEditing(null)}
							/>
						)}
						{read.variables.length > 0 && <p className="mb-2 text-13 text-muted">{t("settings.project.variables.readers")}</p>}
						{read.variables.length === 0 ? (
							<EmptyState message={t("settings.project.variables.none")} mascot={false} />
						) : (
							<VariableTable projectId={projectId} rows={read.variables} linkedRow={linkedRow} canManage={read.canManage} onEdit={setEditing} onDelete={setDeleting} />
						)}
						<VariableProposals projectId={projectId} canManage={read.canManage} />
						<VariableHistory projectId={projectId} />
					</>
				) : null}
				<ConfirmDialog
					open={deleting !== null}
					title={t("settings.project.variables.deleteTitle", { key: deleting ? variableLabel(deleting) : "" })}
					message={t("settings.project.variables.deleteBody")}
					confirmLabel={t("settings.project.variables.delete")}
					tone="danger"
					loading={remove.isPending}
					onConfirm={() =>
						deleting && remove.mutate({ variable: deleting.id, baseVersion: deleting.version }, { onSettled: () => setDeleting(null) })
					}
					onClose={() => setDeleting(null)}
				/>
		</div>
	);
}

function VariableTable({
	projectId,
	rows,
	linkedRow,
	canManage,
	onEdit,
	onDelete,
}: {
	projectId: string;
	rows: VariableView[];
	linkedRow: string | null;
	canManage: boolean;
	onEdit: (v: VariableView) => void;
	onDelete: (v: VariableView) => void;
}) {
	const t = useCopy();
	useEffect(() => {
		const id = window.location.hash.slice(1);
		if (id.startsWith("variable-")) document.getElementById(id)?.scrollIntoView?.({ block: "center" });
	}, []);
	return (
		<Table aria-label={t("settings.project.section.config")}>
			<THead>
				<TR>
					<TH>{t("settings.project.variables.key")}</TH>
					<TH>{t("settings.project.variables.environment")}</TH>
					<TH>{t("settings.project.variables.kind")}</TH>
					<TH>{t("settings.project.variables.value")}</TH>
					{canManage && <TH aria-label={t("settings.project.variables.actions")} />}
				</TR>
			</THead>
			<TBody>
				{rows.map((v) => (
					<TR key={v.id} id={`variable-${v.id}`} tabIndex={linkedRow === v.id ? -1 : undefined} data-linked={linkedRow === v.id ? "true" : undefined} className={linkedRow === v.id ? "scroll-mt-24 bg-accent-tint" : "scroll-mt-24"} data-testid="variable-row">
						<TD>
							<code translate="no" className="font-mono text-fg">
								{variableLabel(v)}
							</code>
							{v.protected && (
								<span className="ml-2">
									<Badge tone="amber">{t("settings.project.variables.protected")}</Badge>
								</span>
							)}
						</TD>
						<TD className="text-muted">{v.environment ?? t("settings.project.variables.allEnvironments")}</TD>
						<TD className="text-muted">{t(v.secret ? "settings.project.variables.secret" : "settings.project.variables.plain")}</TD>
						<TD>
							<ValueCell projectId={projectId} variable={v} canManage={canManage} />
						</TD>
						{canManage && (
							<TD className="whitespace-nowrap text-right">
								{v.shared ? (
									<span className="text-13 text-muted" data-testid="secret-door-note">
										{t("settings.project.variables.shared")}
									</span>
								) : (
									<>
										<IconButton icon="rename" aria-label={t("settings.project.variables.editNamed", { key: variableLabel(v) })} onClick={() => onEdit(v)} />
										<IconButton icon="trash" aria-label={t("settings.project.variables.deleteNamed", { key: variableLabel(v) })} onClick={() => onDelete(v)} />
									</>
								)}
							</TD>
						)}
					</TR>
				))}
			</TBody>
		</Table>
	);
}

/** A plain value inline for a holder; a secret or file value masked until revealed, then hidden again. */
function ValueCell({ projectId, variable, canManage }: { projectId: string; variable: VariableView; canManage: boolean }) {
	const t = useCopy();
	const client = useQueryClient();
	const [shown, setShown] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	if (variable.value !== null) {
		return (
			<code translate="no" className="break-all font-mono text-fg">
				{variable.value}
			</code>
		);
	}
	if (shown !== null) {
		return (
			<span className="flex items-start gap-2">
				<code translate="no" className="break-all font-mono text-fg" data-testid="revealed-value">
					{shown}
				</code>
				<IconButton icon="lock" aria-label={t("settings.project.variables.hide")} onClick={() => setShown(null)} />
			</span>
		);
	}
	return (
		<span className="flex items-center gap-2">
			<span className="font-mono text-subtle">••••••••</span>
			{/^[0-9a-f]+$/i.test(variable.fingerprint) ? (
				<span translate="no" className="font-mono text-12 text-subtle" title={variable.fingerprint} data-testid="fingerprint">
					{variable.fingerprint.slice(0, 8)}
				</span>
			) : (
				<span className="text-12 text-subtle" data-testid="fingerprint">
					{t("settings.project.variables.noFingerprint")}
				</span>
			)}
			{canManage && variable.secret && (
				<Button
					variant="ghost"
					loading={busy}
					onClick={() => {
						setBusy(true);
						setError(null);
						variablesApi
							.reveal(projectId, variable.id)
							.then((r) => setShown(r.value))
							.catch((err: unknown) => setError(formatApiError(err)))
							.finally(() => {
								setBusy(false);
								void refreshVariableEvents(client, projectId);
							});
					}}
				>
					{t("settings.project.variables.reveal")}
				</Button>
			)}
			{canManage && variable.secret && <CopyVariable projectId={projectId} variableId={variable.id} name={variableLabel(variable)} />}
			{error && <span className="text-12 text-danger">{error}</span>}
		</span>
	);
}
