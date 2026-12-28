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

/** The issue decision field naming, by id, a design that issue changed no step of (ISS-2289). */
export const DESIGN_UNCHANGED_FIELD = "design-unchanged";

/** How a counted design leaves the list, each act beside the case it answers. */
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
		feedback?: ProductDebtGroup;
		issues?: ProductDebtGroup;
		requirements?: ProductDebtGroup;
		designs?: ProductDebtDesignGroup;
	};
}
