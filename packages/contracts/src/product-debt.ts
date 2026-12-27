// The items a project's product debt counts (ISS-2336, REQ-115 BC-2 and BC-5), one group per figure
// of `StatusProductDebt`: read by `GET /api/projects/:id/product-debt`, from the same conditions as
// the count, so a group's `count` is the status figure at the same moment.

export const PRODUCT_DEBT_GROUPS = ['feedback', 'issues', 'requirements', 'designs'] as const;
export type ProductDebtGroupName = (typeof PRODUCT_DEBT_GROUPS)[number];

export const PRODUCT_DEBT_LIMIT_DEFAULT = 50;
export const PRODUCT_DEBT_LIMIT_MAX = 200;

/** The status figure each group counts. */
export const PRODUCT_DEBT_FIGURE_OF = {
	feedback: 'feedbackUnlinked',
	issues: 'issuesUnlinked',
	requirements: 'requirementsDraft',
	designs: 'workflowsNotUpdated',
} as const satisfies Record<ProductDebtGroupName, string>;

export const PRODUCT_DEBT_QUERY_SHAPE = `group? — one of ${PRODUCT_DEBT_GROUPS.join(', ')} (every group's first page where left out); offset? — a whole number ≥ 0, with group; limit? — 1..${PRODUCT_DEBT_LIMIT_MAX} (default ${PRODUCT_DEBT_LIMIT_DEFAULT})`;

export const productDebtPath = (projectId: string) =>
	`/api/projects/${projectId}/product-debt`;

/** One counted item: `at` is the date its group is ordered by, oldest first. */
export interface ProductDebtItem {
	id: string;
	/** FB-n, ISS-n, REQ-n, or a design's flow name. */
	key: string;
	title: string;
	at: string;
}

/** A landed issue that makes a design count: it changed the flow after the design's last update. */
export interface ProductDebtTouch {
	id: string;
	key: string;
	title: string;
	/** `build`: linked as a build after it landed; `requirement`: it delivers a requirement the design is linked to, with no build link. */
	via: 'build' | 'requirement';
	/** The requirement it delivers, for `requirement`. */
	requirement: string | null;
	/** When the link was made: the build link, or the requirement's link to the design. */
	linkedAt: string;
	landedAt: string;
}

/** A design ordered by its last update; `touchedBy` lists every issue that makes it count. */
export interface ProductDebtDesign extends ProductDebtItem {
	touchedBy: ProductDebtTouch[];
}

export interface ProductDebtGroup<T extends ProductDebtItem = ProductDebtItem> {
	/** Every item the group holds, the status figure it counts. */
	count: number;
	items: T[];
	/** Where the group holds more than this page: how many, and the read that answers the next page. */
	more: { remaining: number; next: string } | null;
}

export interface ProductDebtList {
	asOf: string;
	total: number;
	groups: {
		feedback?: ProductDebtGroup;
		issues?: ProductDebtGroup;
		requirements?: ProductDebtGroup;
		designs?: ProductDebtGroup<ProductDebtDesign>;
	};
}
