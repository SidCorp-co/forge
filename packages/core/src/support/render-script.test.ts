// @direct-test-of packages/core/src/support/render-script.ts
// ISS-1526: a render hands its renderer the agent's spec as data, loads only the pinned renderer
// builds, and reads its spec before a box is opened.

import { describe, expect, it } from 'vitest';
import { RENDER_LIBS, renderLibRoutes, renderLibSource } from './render-libs.js';
import {
  rendererUrl,
  renderScript,
  renderStateOf,
  renderStateScript,
  specRefusal,
} from './render-script.js';

const BASE = 'https://forge.example.test';

/** The `m` data a render script carries, read back as the browser would. */
const dataOf = (script: string) =>
  JSON.parse(/const m = (\{.*\});/.exec(script)?.[1] ?? 'null') as Record<string, unknown>;

describe("a render script carries the agent's spec as data", () => {
  it('keeps a spec that tries to close the string and run code inside the JSON, whole', () => {
    const spec = "A[x]'); fetch('https://evil.example'); ('\n</script><script>alert(1)</script>";
    const script = renderScript({ form: 'diagram', spec }, BASE);
    expect(dataOf(script).spec).toBe(spec);
    // the only text the script reads from it is `m.spec`, never spliced into code
    expect(script.split(spec).length).toBe(1);
    expect(script).toContain('mermaid.render(');
    expect(script).toContain("securityLevel: 'strict'");
  });

  it('loads the renderer core serves for a diagram and a chart, and none for a drawing, which shows as an image', () => {
    expect(dataOf(renderScript({ form: 'diagram', spec: 'flowchart TD\nA-->B' }, BASE)).lib).toBe(
      rendererUrl('diagram', BASE),
    );
    expect(dataOf(renderScript({ form: 'chart', spec: '{}' }, BASE)).lib).toBe(
      rendererUrl('chart', BASE),
    );
    const drawing = renderScript({ form: 'drawing', spec: '<svg></svg>' }, BASE);
    expect(dataOf(drawing).lib).toBeNull();
    expect(drawing).toContain('data:image/svg+xml');
  });

  it('loads every renderer from core, and no script from another address (no CDN)', () => {
    for (const form of ['diagram', 'chart', 'drawing'] as const) {
      const script = renderScript({ form, spec: form === 'chart' ? '{}' : 'x' }, BASE);
      const urls = script.match(/https?:\/\/[^"'\s)\\]+/g) ?? [];
      const external = urls.filter((u) => !u.startsWith(`${BASE}/api/render-libs/`));
      expect(external, `${form} render references an external script address`).toEqual([]);
      expect(script).not.toMatch(/jsdelivr|cdnjs|unpkg/);
    }
    expect(rendererUrl('diagram', 'http://core:3000/x/y')).toBe(
      'http://core:3000/api/render-libs/mermaid.min.js',
    );
  });

  it('refuses a base that is no http(s) origin, by name, never falling back to a CDN', () => {
    expect(() => rendererUrl('diagram', 'not a url')).toThrow(/RENDER_BASE_INVALID/);
    expect(() => renderScript({ form: 'chart', spec: '{}' }, 'file:///x')).toThrow(
      /RENDER_BASE_INVALID/,
    );
  });

  it('reads the render state as a bare or a quoted word', () => {
    expect(renderStateScript()).toContain('__forge_render__');
    expect(renderStateOf('"done"\n')).toBe('done');
    expect(renderStateOf('pending')).toBe('pending');
    expect(renderStateOf('"error: Parse error"')).toBe('error: Parse error');
    expect(renderStateOf(null)).toBe('none');
  });
});

describe('a spec is read before a box is opened', () => {
  it('takes mermaid text, a Chart.js config and an SVG document', () => {
    expect(specRefusal({ form: 'diagram', spec: 'flowchart TD\n A-->B' })).toBeNull();
    expect(
      specRefusal({ form: 'diagram', spec: '%%{init: {}}%%\nsequenceDiagram\n A->>B: hi' }),
    ).toBeNull();
    expect(
      specRefusal({
        form: 'chart',
        spec: '{"type":"line","data":{"labels":["a"],"datasets":[{"data":[1]}]}}',
      }),
    ).toBeNull();
    expect(
      specRefusal({ form: 'drawing', spec: '<?xml version="1.0"?>\n<svg width="9"/>' }),
    ).toBeNull();
  });

  it('refuses each other shape by what it must be', () => {
    expect(specRefusal({ form: 'chart', spec: '{nope' })).toMatch(/Chart\.js config as JSON/);
    expect(specRefusal({ form: 'chart', spec: '{"type":"bar","data":{"datasets":[]}}' })).toMatch(
      /data\.datasets/,
    );
    expect(specRefusal({ form: 'chart', spec: 'null' })).toMatch(/type is one of/);
    expect(specRefusal({ form: 'drawing', spec: '<html></html>' })).toMatch(/opens with <svg/);
    expect(specRefusal({ form: 'diagram', spec: '--> A' })).toMatch(/opens with its type/);
  });
});

describe('core serves the renderer builds itself', () => {
  it('answers each renderer with its installed script, and an unknown name by name', async () => {
    for (const name of Object.keys(RENDER_LIBS) as (keyof typeof RENDER_LIBS)[]) {
      const res = await renderLibRoutes.request(`/render-libs/${name}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/javascript/);
      expect((await res.text()).length).toBe((await renderLibSource(name)).length);
    }
    const mermaid = await renderLibSource('mermaid.min.js');
    expect(mermaid).toMatch(/mermaid/i);
    expect(await renderLibSource('chart.umd.js')).toMatch(/Chart/);
    const no = await renderLibRoutes.request('/render-libs/evil.js');
    expect(no.status).toBe(404);
    expect(await no.json()).toMatchObject({ error: 'RENDER_LIB_UNKNOWN' });
  });
});
