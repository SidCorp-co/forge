// A look's mark (ISS-1522; owner 2026-12-02: the room agent should capture the screen and highlight or
// circle the exact problem). The picture a look keeps is the box's own browser frame, so the mark is drawn in
// that browser: core runs one script of its own through the box's `eval` (the agent never does, and a
// look's step may not), which puts a box, an arrow or a highlight over the spot, hides what a picture
// may not show, and answers what it found. No drawing library is carried; the agent's selectors and
// label ride inside the script as JSON string data, never as code.
//
// What a picture may not show is hidden before it is taken, whether the agent named it or not: a
// password field, an element marked `data-secret`, a card-number or one-time-code field, and any
// element the mark's `blur` names (another customer's personal data). The answer counts what it
// hid, so a look's reader can say so; nothing here blocks a reply (prompt-is-a-map).

import type { SupportLookMark } from '@forge/contracts/support-look';

/** The id of the overlay, so removing it leaves the page as it was. */
export const MARK_OVERLAY_ID = '__forge_look_mark__';
/** What the page holds that is hidden in a picture whether the agent named it or not. */
export const ALWAYS_BLURRED =
  'input[type=password], [data-secret], input[autocomplete*="cc-"], input[autocomplete="one-time-code"]';

/** What the mark script answers on its stdout, as one JSON line. */
export interface MarkResult {
  marked: boolean;
  blurred: number;
  why?: string;
}

/** The script that draws `mark` and hides what a picture may not show. */
export function markScript(mark: SupportLookMark): string {
  const data = JSON.stringify({
    id: MARK_OVERLAY_ID,
    selector: mark.selector ?? null,
    at: mark.at ?? null,
    kind: mark.kind ?? 'box',
    label: mark.label ?? null,
    blur: mark.blur ?? [],
    always: ALWAYS_BLURRED,
  });
  return `(() => {
  const m = ${data};
  const out = (o) => JSON.stringify(o);
  const old = document.getElementById(m.id);
  if (old) old.remove();
  const hide = (sel) => {
    let n = 0;
    try {
      document.querySelectorAll(sel).forEach((el) => {
        el.style.setProperty('filter', 'blur(9px)', 'important');
        el.setAttribute('data-forge-blurred', '1');
        n += 1;
      });
    } catch (e) {}
    return n;
  };
  let blurred = hide(m.always);
  for (const sel of m.blur) blurred += hide(sel);
  let r = null;
  if (m.selector) {
    let el = null;
    try { el = document.querySelector(m.selector); } catch (e) {}
    if (!el) return out({ marked: false, blurred, why: 'no element matches ' + m.selector });
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const b = el.getBoundingClientRect();
    r = { x: b.left, y: b.top, width: b.width, height: b.height };
  } else if (m.at) {
    r = m.at;
  }
  if (!r || r.width <= 0 || r.height <= 0) return out({ marked: false, blurred, why: 'the spot has no size on the screen' });
  const root = document.createElement('div');
  root.id = m.id;
  root.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483647';
  const box = document.createElement('div');
  const edge = m.kind === 'highlight' ? 'none' : '3px solid #e11d48';
  const fill = m.kind === 'highlight' ? 'rgba(250,204,21,0.45)' : 'transparent';
  box.style.cssText = 'position:absolute;box-sizing:border-box;border-radius:4px;left:' + (r.x - 3) + 'px;top:' + (r.y - 3) + 'px;width:' + (r.width + 6) + 'px;height:' + (r.height + 6) + 'px;border:' + edge + ';background:' + fill;
  root.appendChild(box);
  if (m.kind === 'arrow') {
    const arrow = document.createElement('div');
    arrow.textContent = '\\u2192';
    arrow.style.cssText = 'position:absolute;font:700 40px/1 sans-serif;color:#e11d48;left:' + Math.max(0, r.x - 54) + 'px;top:' + (r.y + r.height / 2 - 20) + 'px';
    root.appendChild(arrow);
  }
  if (m.label) {
    const tag = document.createElement('div');
    tag.textContent = m.label;
    tag.style.cssText = 'position:absolute;background:#e11d48;color:#fff;font:600 14px/1.3 sans-serif;padding:2px 8px;border-radius:4px;white-space:nowrap;left:' + r.x + 'px;top:' + Math.max(0, r.y - 28) + 'px';
    root.appendChild(tag);
  }
  document.body.appendChild(root);
  return out({ marked: true, blurred });
})()`;
}

/** The script that takes the overlay off and the blur away, leaving the page as it was. */
export function unmarkScript(): string {
  return `(() => {
  const o = document.getElementById(${JSON.stringify(MARK_OVERLAY_ID)});
  if (o) o.remove();
  document.querySelectorAll('[data-forge-blurred]').forEach((el) => {
    el.style.removeProperty('filter');
    el.removeAttribute('data-forge-blurred');
  });
  return 'ok';
})()`;
}

/** What a mark script answered, read from its stdout; null where it answered nothing readable. */
export function markResultOf(stdout: string | null): MarkResult | null {
  if (!stdout) return null;
  const line = stdout
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith('{') || l.startsWith('"{'));
  if (!line) return null;
  try {
    const parsed: unknown = JSON.parse(line);
    const obj = (typeof parsed === 'string' ? JSON.parse(parsed) : parsed) as Partial<MarkResult>;
    if (typeof obj.marked !== 'boolean') return null;
    return {
      marked: obj.marked,
      blurred: typeof obj.blurred === 'number' ? obj.blurred : 0,
      ...(typeof obj.why === 'string' ? { why: obj.why } : {}),
    };
  } catch {
    return null;
  }
}

/** Whether a mark names a spot at all: a selector or a rectangle. */
export const markNamesSpot = (mark: SupportLookMark): boolean =>
  Boolean(mark.selector) || Boolean(mark.at);
