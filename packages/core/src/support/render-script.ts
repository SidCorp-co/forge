// What a render runs in a Forge Box's browser (ISS-1526): the standard renderers, loaded from a
// build core serves itself and run on the agent's spec, never a drawing engine of ours. A diagram is
// drawn by mermaid in its strict security level, a chart by Chart.js on a canvas without animation,
// and a drawing's SVG is shown as an image, which a browser never lets run script or reach an address.
// The agent's spec rides inside the script as JSON string data, never as code; the script starts the
// work and answers at once, and `renderStateScript` is read until it says done or names what failed.

import {
  SUPPORT_RENDER_CHART_TYPES,
  type SupportRenderRequest,
} from '@forge/contracts/support-render';
import { RefusalError } from '../lib/refusal.js';
import { RENDER_LIBS_PATH, type RenderLibName } from './render-libs.js';

/** The renderer a form loads: core's own copy of the npm package, never an address outside core. */
export const RENDERERS = {
  diagram: 'mermaid.min.js',
  chart: 'chart.umd.js',
} as const satisfies Record<string, RenderLibName>;

/**
 * The address core serves a renderer at, below `base`, the origin the box reaches core on. A base
 * that is no http(s) origin is refused by name: nothing falls back to a CDN, whose script the box's
 * browser does not load.
 */
export function rendererUrl(form: keyof typeof RENDERERS, base: string): string {
  let origin: URL;
  try {
    origin = new URL(base);
  } catch {
    origin = new URL('about:invalid');
  }
  if (origin.protocol !== 'http:' && origin.protocol !== 'https:') {
    throw new RefusalError(
      [
        {
          code: 'RENDER_BASE_INVALID',
          path: 'PUBLIC_API_BASE_URL',
          detail: `the renderer is served from core's own address, and ${JSON.stringify(base)} is no http(s) origin; set PUBLIC_API_BASE_URL to the address a box reaches core on`,
        },
      ],
      'RENDER_BASE_INVALID',
    );
  }
  return `${origin.origin}${RENDER_LIBS_PATH}/${RENDERERS[form]}`;
}

/** The page a render opens, and the size of the picture each form is drawn at. */
export const RENDER_PAGE = 'about:blank';
export const RENDER_VIEWPORT = { width: 1100, height: 760 } as const;

/** The window global the render reports its state in. */
const STATE = '__forge_render__';

const PAGE_CSS = 'margin:0;padding:24px;background:#fff;font-family:sans-serif;color:#111';

/** The script that starts drawing `request` and answers `started` at once. */
export function renderScript(
  request: Pick<SupportRenderRequest, 'form' | 'spec'>,
  base: string,
): string {
  const data = JSON.stringify({
    form: request.form,
    spec: request.spec,
    state: STATE,
    css: PAGE_CSS,
    lib: request.form === 'drawing' ? null : rendererUrl(request.form, base),
  });
  return `(() => {
  const m = ${data};
  window[m.state] = 'pending';
  const fail = (e) => { window[m.state] = 'error: ' + String((e && e.message) || e).slice(0, 400); };
  document.body.style.cssText = m.css;
  document.body.innerHTML = '';
  const draw = async () => {
    if (m.form === 'diagram') {
      mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'default' });
      const out = await mermaid.render('forge-render', m.spec);
      document.body.innerHTML = out.svg;
    } else if (m.form === 'chart') {
      const cfg = JSON.parse(m.spec);
      const box = document.createElement('div');
      box.style.cssText = 'width:1000px;height:600px';
      const canvas = document.createElement('canvas');
      box.appendChild(canvas);
      document.body.appendChild(box);
      Chart.defaults.font.size = 16;
      new Chart(canvas, { ...cfg, options: { ...(cfg.options || {}), animation: false, responsive: true, maintainAspectRatio: false } });
    } else {
      await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = resolve;
        img.onerror = () => reject(new Error('the browser cannot read this SVG'));
        img.style.cssText = 'display:block;width:1000px;max-width:100%';
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(m.spec);
        document.body.appendChild(img);
      });
    }
  };
  const run = () => draw().then(() => { window[m.state] = 'done'; }, fail);
  if (!m.lib) { run(); return 'started'; }
  const s = document.createElement('script');
  s.src = m.lib;
  s.onerror = () => fail('the renderer could not be loaded from core at ' + m.lib + ' (the box must reach core on that address)');
  s.onload = run;
  document.head.appendChild(s);
  return 'started';
})()`;
}

/** The script that answers where the render stands: `pending`, `done` or `error: <why>`. */
export function renderStateScript(): string {
  return `(() => String(window[${JSON.stringify(STATE)}] || 'none'))()`;
}

/** What the state script answered, read from its stdout: the quoted or bare word, trimmed. */
export function renderStateOf(stdout: string | null): 'pending' | 'done' | string {
  const line = (stdout ?? '').trim();
  const text = line.startsWith('"') ? safeParse(line) : line;
  return text === '' ? 'none' : text;
}

function safeParse(line: string): string {
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === 'string' ? parsed : line;
  } catch {
    return line;
  }
}

/** Why a spec cannot be drawn, read before a box is opened; null where it may be tried. */
export function specRefusal(request: Pick<SupportRenderRequest, 'form' | 'spec'>): string | null {
  const { form, spec } = request;
  if (form === 'drawing') {
    return /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(spec)
      ? null
      : 'a drawing is one SVG document and opens with <svg';
  }
  if (form === 'chart') {
    let cfg: unknown;
    try {
      cfg = JSON.parse(spec);
    } catch {
      return 'a chart is Chart.js config as JSON text: { "type", "data": { "labels", "datasets" }, "options"? }';
    }
    const { type, data } = (cfg ?? {}) as { type?: unknown; data?: unknown };
    if (!(SUPPORT_RENDER_CHART_TYPES as readonly unknown[]).includes(type)) {
      return `a chart's type is one of ${SUPPORT_RENDER_CHART_TYPES.join(', ')}`;
    }
    const sets = (data as { datasets?: unknown } | null)?.datasets;
    return Array.isArray(sets) && sets.length > 0
      ? null
      : 'a chart holds data.datasets, each { label?, data: [numbers] }';
  }
  return /^\s*(%%\{[\s\S]*?\}%%\s*)?[a-zA-Z]/.test(spec)
    ? null
    : 'a diagram is mermaid text and opens with its type (flowchart TD, sequenceDiagram, stateDiagram-v2)';
}
