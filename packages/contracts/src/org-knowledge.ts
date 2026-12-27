// An org's own ruling (ISS-861), in every project's prompt unless a project entry takes its slug.

import { z } from "zod";
import {
	KNOWLEDGE_PROVENANCE_SHAPE,
	KNOWLEDGE_RECHECK_WHEN_MAX,
	KNOWLEDGE_SCOPE_MAX,
	KNOWLEDGE_SOURCE_MAX,
	type KnowledgeProvenance,
	type RecheckDue,
} from "./knowledge.js";

export const ORG_KNOWLEDGE_INJECTIONS = ["always", "on_demand"] as const;
export type OrgKnowledgeInjection = (typeof ORG_KNOWLEDGE_INJECTIONS)[number];

export const ORG_KNOWLEDGE_SLUG = /^[a-z0-9][a-z0-9-]*$/;
export const ORG_KNOWLEDGE_SLUG_MAX = 200;
export const ORG_KNOWLEDGE_BODY_MAX = 100_000;

export const orgKnowledgeWriteSchema = z.strictObject({
	title: z.string().trim().min(1).max(300),
	body: z
		.string()
		.max(ORG_KNOWLEDGE_BODY_MAX)
		.refine((s) => s.trim().length > 0, "body must contain more than whitespace"),
	injection: z.enum(ORG_KNOWLEDGE_INJECTIONS).default("always"),
	orderIndex: z.number().int().min(0).max(10_000).default(0),
	source: z.string().max(KNOWLEDGE_SOURCE_MAX).nullish(),
	scope: z.string().max(KNOWLEDGE_SCOPE_MAX).nullish(),
	recheckWhen: z.string().max(KNOWLEDGE_RECHECK_WHEN_MAX).nullish(),
	ruleCard: z.unknown().optional(),
	ruleCardWhy: z.string().trim().min(1).max(500).optional(),
});
export type OrgKnowledgeWrite = z.infer<typeof orgKnowledgeWriteSchema>;
export const ORG_KNOWLEDGE_WRITE_SHAPE = `{ title: string (1-300), body: string (1-${ORG_KNOWLEDGE_BODY_MAX}), injection?: ${ORG_KNOWLEDGE_INJECTIONS.join(" | ")} (default always), orderIndex?: integer 0-10000, source, scope, recheckWhen, ruleCard? (an always-injected ruling's spec card), ruleCardWhy? } where ${KNOWLEDGE_PROVENANCE_SHAPE}`;

export interface OrgKnowledgeEntry extends KnowledgeProvenance {
	orgId: string;
	slug: string;
	title: string;
	body: string;
	injection: OrgKnowledgeInjection;
	orderIndex: number;
	updatedBy: string | null;
	createdAt: string;
	updatedAt: string;
	recheckDue: RecheckDue | null;
	ruleCard?: unknown;
	ruleCardLog?: unknown[];
}
