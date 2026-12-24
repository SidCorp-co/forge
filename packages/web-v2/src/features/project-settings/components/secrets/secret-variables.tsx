// Settings → Secrets, the secret-typed variables of the project (ISS-2135): each by name and scope,
// never by value, with a link to its Reveal on the Variables tab and a one-click Copy. A person who
// looks for a secret here finds it, whichever of the two tabs holds it.
import { Skeleton } from "@/design";
import { useCopy } from "@/lib/i18n/interface-language";
import { useVariables } from "../../variables";
import { CopyVariable } from "../copy-variable";
import { variableLabel } from "../variable-labels";

export function SecretVariables({ projectId }: { projectId: string }) {
	const t = useCopy();
	const q = useVariables(projectId);
	if (q.isLoading) return <Skeleton className="h-9 w-full rounded-md" />;
	const secrets = (q.data?.variables ?? []).filter((v) => v.type === "secret");
	if (secrets.length === 0) return null;
	const canManage = q.data?.canManage ?? false;
	return (
		<section id="variables" aria-label={t("settings.project.variables.title")} className="scroll-mt-24 border-t border-line pt-6 pb-8">
			<h3 className="fg-h3 mb-2">{t("settings.project.variables.title")}</h3>
			<ul className="divide-y divide-line-subtle" data-testid="secret-variables">
				{secrets.map((v) => (
					<li key={v.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2" data-testid="secret-variable">
						<code translate="no" className="break-all font-mono text-fg">
							{variableLabel(v)}
						</code>
						<span className="text-13 text-muted">{v.environment ?? t("settings.project.variables.allEnvironments")}</span>
						<span className="ml-auto flex items-center gap-2">
							<a
								href={`?tab=variables#variable-${v.id}`}
								className="min-h-11 inline-flex items-center text-accent-text underline-offset-2 hover:underline"
								aria-label={t("settings.project.variables.revealNamed", { key: variableLabel(v) })}
							>
								{t("settings.project.variables.reveal")}
							</a>
							{canManage && <CopyVariable projectId={projectId} variableId={v.id} name={variableLabel(v)} />}
						</span>
					</li>
				))}
			</ul>
		</section>
	);
}
