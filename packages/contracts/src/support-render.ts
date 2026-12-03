// A room agent shows a person a picture it draws (ISS-1526; owner 2026-12-03: "anything about a
// screen, logic or a workflow is shown visually as an image in the thread"). A process, a chart or a
// drawing marked up to explain a screen is rendered by a standard renderer in a Forge Box's browser
// (mermaid for a diagram, Chart.js for a chart, the browser's own SVG for a drawing) and kept as the
// `picture` the reply posts with `shots`, the way a look's screenshot is. No drawing engine is carried.

import { z } from "zod";
import { supportThreadIdSchema } from "./support.js";

/** What a render draws: a flow in mermaid text, a chart as Chart.js config JSON, or SVG markup. */
export const SUPPORT_RENDER_FORMS = ["diagram", "chart", "drawing"] as const;

/** The Chart.js chart types a render takes. */
export const SUPPORT_RENDER_CHART_TYPES = [
	"bar",
	"line",
	"pie",
	"doughnut",
	"radar",
	"polarArea",
	"scatter",
] as const;

/** The longest spec a render takes, in characters. */
export const SUPPORT_RENDER_SPEC_MAX = 12_000;

/** How long a render waits for its renderer to draw before it says so, in seconds. */
export const SUPPORT_RENDER_DRAW_SECONDS = 25;

/**
 * `render`: draw `spec` as `form` and keep the picture. `diagram`: mermaid text (a flowchart,
 * sequence or state diagram). `chart`: a Chart.js config as JSON text, `{ type, data, options? }`.
 * `drawing`: one SVG document, for a sketch marked up to explain a screen.
 */
export const supportRenderRequestSchema = z.strictObject({
	thread: supportThreadIdSchema,
	form: z
		.enum(SUPPORT_RENDER_FORMS)
		.describe(
			"diagram: a process or logic as mermaid text; chart: numbers or a trend as Chart.js config JSON; drawing: one SVG document",
		),
	spec: z
		.string()
		.trim()
		.min(1)
		.max(SUPPORT_RENDER_SPEC_MAX)
		.describe(
			"the mermaid text, the Chart.js config JSON ({ type, data, options? }), or the SVG markup, in the person's language",
		),
});
export type SupportRenderRequest = z.infer<typeof supportRenderRequestSchema>;

export const SUPPORT_RENDER_SHAPE =
	"{ thread, form: diagram | chart | drawing, spec }";

/** What a render answers: the picture to post. */
export interface SupportRenderView {
	form: (typeof SUPPORT_RENDER_FORMS)[number];
	/** The picture as Forge keeps it: name it in `support.reply { shots }` to post it after your text. */
	picture: string;
}
