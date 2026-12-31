import type { VariableView } from "@forge/contracts/variables";

/** What a row is called on screen: a named secret by its scope and name, never by the key it is stored under. */
export const variableLabel = (v: Pick<VariableView, "key" | "ref">): string => v.ref ?? v.key;
