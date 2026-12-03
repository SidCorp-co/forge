// @direct-test-of packages/core/src/support/render-script.ts
// ISS-1526: a render hands its renderer the agent's spec as data, loads only the pinned renderer
// builds, and reads its spec before a box is opened.

import { describe, expect, it } from 'vitest';
import {
  RENDERERS,
  renderScript,
  renderStateOf,
  renderStateScript,
  specRefusal,
} from './render-script.js';

/** The `m` data a render script carries, read back as the browser would. */
const dataOf = (script: string) =>
  JSON.parse(/const m = (\{.*\});/.exec(script)?.[1] ?? 'null') as Record<string, unknown>;

describe("a render script carries the agent's spec as data", () => {
  it('keeps a spec that tries to close the string and run code inside the JSON, whole', () => {
    const spec = "A[x]'); fetch('https://evil.example'); ('\n</script><script>alert(1)</script>";
    const script = renderScript({ form: 'diagram', spec });
    expect(dataOf(script).spec).toBe(spec);
    // the only text the script reads from it is `m.spec`, never spliced into code
    expect(script.split(spec).length).toBe(1);
    expect(script).toContain('mermaid.render(');
    expect(script).toContain("securityLevel: 'strict'");
  });

  it('loads the pinned renderer for a diagram and a chart, and none for a drawing, which shows as an image', () => {
    expect(dataOf(renderScript({ form: 'diagram', spec: 'flowchart TD\nA-->B' })).lib).toBe(
      RENDERERS.diagram,
    );
    expect(dataOf(renderScript({ form: 'chart', spec: '{}' })).lib).toBe(RENDERERS.chart);
    const drawing = renderScript({ form: 'drawing', spec: '<svg></svg>' });
    expect(dataOf(drawing).lib).toBeNull();
    expect(drawing).toContain('data:image/svg+xml');
    for (const url of Object.values(RENDERERS)) expect(url).toMatch(/@\d+\.\d+\.\d+\//);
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
