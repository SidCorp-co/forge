// The items product debt counts (ISS-2336): each group's `count` is its `StatusProductDebt` figure.

export const PRODUCT_DEBT_GROUPS = [
	"feedback",
	"issues",
	"requirements",
	"designs",
] as const;
export type ProductDebtGroupName = (typeof PRODUCT_DEBT_GROUPS)[number];

export const PRODUCT_DEBT_LIMIT_DEFAULT = 50;
export const PRODUCT_DEBT_LIMIT_MAX = 200;

export const PRODUCT_DEBT_FIGURE_OF = {
	feedback: "feedbackUnlinked",
	issues: "issuesUnlinked",
	requirements: "requirementsDraft",
	designs: "workflowsNotUpdated",
} as const satisfies Record<ProductDebtGroupName, string>;

export const PRODUCT_DEBT_QUERY_SHAPE = `group? — one of ${PRODUCT_DEBT_GROUPS.join(", ")} (every group's first page where left out); offset? — a whole number ≥ 0, with group; limit? — 1..${PRODUCT_DEBT_LIMIT_MAX} (default ${PRODUCT_DEBT_LIMIT_DEFAULT})`;

export const productDebtPath = (projectId: string) =>
	`/api/projects/${projectId}/product-debt`;

export const DESIGN_UNCHANGED_FIELD = "design-unchanged";

export const PRODUCT_DEBT_DESIGN_CLEARED_BY = [
	"the landed issue changed its steps: PUT /api/projects/:id/workflows/:workflow { baseRevision, document, issue }",
	"the landed issue changed none of its steps: POST /api/projects/:id/workflows/:workflow/unchanged { issue, reason }",
	"a build link made by mistake: DELETE /api/projects/:id/workflows/:workflow/builds { issue, reason }",
] as const;

export interface ProductDebtItem {
	id: string;
	key: string;
	title: string;
	at: string;
}

export const PRODUCT_DEBT_ISSUE_LINK =
	"POST /api/projects/:id/requirements/:req/issues { issue }: link the item's issue to the requirement it delivers, which takes the item off the count with it; feedback whose issue no user sees is cleared by that issue's mark, never by linking the issue to a requirement or drafting one only to clear the count (PUT /api/issues/:id/user-visible { userVisible: false }), and leaves the count once every issue carrying it that is not dropped is so marked";

export const PRODUCT_DEBT_RETARGET =
	"POST /api/projects/:id/feedback/:fb/retarget { requirement, reason }: move the item onto its requirement; it takes feedback.approve, held as heldBy says";

export const PRODUCT_DEBT_HANDOVER = {
	master:
		"the project's placed master, from its own pane (seat lead) on a project that is not strict: a run or subagent returns the item to it with the requirement it belongs to, and never retargets",
	people:
		"one of these people, asked by name once, with the item and the requirement it belongs to, in the thread the master posts into",
} as const;

export type ProductDebtRetargetHolder =
	| { who: "master"; handover: string }
	| { who: "people"; names: string[]; handover: string }
	| { who: "nobody"; why: string };

export type ProductDebtFeedbackClear =
	| { by: "issue"; issues: string[]; door: string }
	| { by: "retarget"; door: string; heldBy: ProductDebtRetargetHolder };

export interface ProductDebtFeedbackItem extends ProductDebtItem {
	clear: ProductDebtFeedbackClear;
}

export interface ProductDebtTouch {
	id: string;
	key: string;
	title: string;
	via: "build" | "requirement";
	requirement: string | null;
	linkedAt: string;
	landedAt: string;
}

export interface ProductDebtDesign extends ProductDebtItem {
	touchedBy: ProductDebtTouch[];
}

export interface ProductDebtGroup<T extends ProductDebtItem = ProductDebtItem> {
	count: number;
	items: T[];
	more: { remaining: number; next: string } | null;
}

export interface ProductDebtDesignGroup
	extends ProductDebtGroup<ProductDebtDesign> {
	clearedBy: readonly string[];
}

export interface ProductDebtList {
	asOf: string;
	total: number;
	groups: {
		feedback?: ProductDebtGroup<ProductDebtFeedbackItem>;
		issues?: ProductDebtGroup;
		requirements?: ProductDebtGroup;
		designs?: ProductDebtDesignGroup;
	};
}
