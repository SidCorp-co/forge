// A page for a look's mark script to run against (ISS-1522): a stand-in for the browser's document
// holding the elements it is told, each with the rectangle the browser would report. The script is
// the real one; only the document it reads is a stand-in, and every change it makes is observable.

import { ALWAYS_BLURRED, MARK_OVERLAY_ID } from '../../src/support/look-mark.js';

export interface PageElement {
  /** The selector that finds it (or `secret` for the ones the script always hides). */
  selector: string;
  rect: { left: number; top: number; width: number; height: number };
  secret?: boolean;
}

interface Node {
  id?: string;
  textContent?: string;
  style: {
    cssText: string;
    props: Map<string, string>;
    setProperty(k: string, v: string): void;
    removeProperty(k: string): void;
  };
  attrs: Map<string, string>;
  children: Node[];
  appendChild(n: Node): void;
  remove(): void;
  setAttribute(k: string, v: string): void;
  removeAttribute(k: string): void;
  scrollIntoView(): void;
  getBoundingClientRect(): PageElement['rect'];
}

export function makePage(elements: PageElement[]) {
  const overlay: { node: Node | null } = { node: null };
  const make = (rect: PageElement['rect'] = { left: 0, top: 0, width: 0, height: 0 }): Node => {
    const props = new Map<string, string>();
    const node: Node = {
      style: {
        cssText: '',
        props,
        setProperty: (k, v) => void props.set(k, v),
        removeProperty: (k) => void props.delete(k),
      },
      attrs: new Map(),
      children: [],
      appendChild(n) {
        this.children.push(n);
      },
      remove() {
        if (overlay.node === node) overlay.node = null;
      },
      setAttribute(k, v) {
        this.attrs.set(k, v);
      },
      removeAttribute(k) {
        this.attrs.delete(k);
      },
      scrollIntoView() {},
      getBoundingClientRect: () => rect,
    };
    return node;
  };
  const nodes = new Map(elements.map((e) => [e, make(e.rect)]));
  const matching = (sel: string): Node[] => {
    if (sel === ALWAYS_BLURRED)
      return elements.filter((e) => e.secret).map((e) => nodes.get(e) as Node);
    if (sel.includes('[') && !sel.includes(']'))
      throw new SyntaxError(`'${sel}' is not a valid selector`);
    return elements.filter((e) => e.selector === sel).map((e) => nodes.get(e) as Node);
  };
  const document = {
    getElementById: (id: string) => (id === MARK_OVERLAY_ID ? overlay.node : null),
    querySelectorAll: (sel: string) => {
      const found =
        sel === '[data-forge-blurred]'
          ? [...nodes.values()].filter((n) => n.attrs.has('data-forge-blurred'))
          : matching(sel);
      return { forEach: (fn: (n: Node) => void) => found.forEach(fn) };
    },
    querySelector: (sel: string) => matching(sel)[0] ?? null,
    createElement: () => make(),
    body: {
      appendChild: (n: Node) => {
        overlay.node = n;
      },
    },
  };
  return {
    /** Run one of the mark scripts in this page and answer what it printed. */
    run: (script: string): string => String(new Function('document', `return ${script}`)(document)),
    /** The overlay as it stands now, flattened to the words and styles on it; null where none. */
    overlay: () => {
      const n = overlay.node;
      if (!n) return null;
      const all: Node[] = [n, ...n.children];
      return all.map((c) => `${c.textContent ?? ''}|${c.style.cssText}`).join('\n');
    },
    /** The selectors of the elements whose text is blurred now. */
    blurred: () =>
      elements
        .filter((e) => nodes.get(e)?.style.props.get('filter')?.startsWith('blur'))
        .map((e) => e.selector),
    window: globalThis as Record<string, unknown>,
  };
}
