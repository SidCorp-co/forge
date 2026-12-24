import type { VariableType, VariableView } from "@forge/contracts/variables";
import type { ProductCopyKey } from "@/lib/i18n/product-copy";

/** Each variable type as the Variables section names it. */
export const TYPE_LABEL: Record<VariableType, ProductCopyKey> = {
	plain: "settings.project.variables.type.plain",
	secret: "settings.project.variables.type.secret",
	file: "settings.project.variables.type.file",
};

/** What a row is called on screen: a named secret by its scope and name, never by the key it is stored under. */
export const variableLabel = (v: Pick<VariableView, "key" | "ref">): string => v.ref ?? v.key;
