// A room agent shows a person what it would otherwise tell in text (ISS-1526; owner 2026-12-03:
// replies are short, and anything about a screen, logic or a workflow is an image in the thread).
// `render` draws a diagram (mermaid text), a chart (Chart.js config JSON) or a drawing (one SVG) in a
// Forge Box's browser, by the standard renderers `render-script.ts` runs, and keeps the picture on the
// room's session as a look's screenshot is kept: the reply names it in `shots`, and it is posted as an
// attachment, never a path on the box. The box is the room principal's own, opened and closed by the
// act. Nothing refuses a reply for lacking a picture: the act is a tool, taught by its card.

import {
  SUPPORT_RENDER_DRAW_SECONDS,
  type SupportRenderRequest,
  type SupportRenderView,
} from '@forge/contracts/support-render';
import { agentAct, closeBox, openBox } from '../boxes/index.js';
import { env } from '../lib/env.js';
import { boxStep, sessionDevice, untilReady } from './look-act.js';
import { frameOf, keepShotAfter } from './look-session.js';
import { knownThread, no, type Outcome, threadUnknown } from './outcome.js';
import {
  RENDER_PAGE,
  RENDER_VIEWPORT,
  renderScript,
  renderStateOf,
  renderStateScript,
  specRefusal,
} from './render-script.js';
import { insertAction, type RoomRow } from './store.js';

/** The address a box reaches core on, where it loads the renderers from. */
const renderBase = () => env.PUBLIC_API_BASE_URL ?? env.APP_BASE_URL;

export type RenderActInput = { action: 'render' } & SupportRenderRequest;

/** The `tool` a render is kept under on the room's record; a reply's `shots` read it beside `look`. */
export const RENDER_TOOL = 'render';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function renderAct(
  room: RoomRow,
  input: RenderActInput,
): Promise<Outcome<SupportRenderView>> {
  const conversationId = await knownThread(room, input.thread);
  if (!conversationId) return threadUnknown(input.thread);
  const refused = specRefusal(input);
  if (refused) {
    return no('SUPPORT_RENDER_SPEC_BAD', '/spec', `${refused}. Nothing was drawn.`);
  }
  let script: string;
  try {
    script = renderScript(input, renderBase());
  } catch (e) {
    return no('SUPPORT_RENDER_NOT_DRAWN', '/form', `${(e as Error).message}. Nothing was drawn.`);
  }
  const actor = { userId: room.principalUserId, agency: 'agent' as const };
  const device = await sessionDevice(room);
  const open = (deviceId: string | null) =>
    openBox(actor, room.projectId, {
      mode: 'browser',
      url: RENDER_PAGE,
      viewport: RENDER_VIEWPORT,
      ...(deviceId ? { deviceId } : {}),
    });
  let opened = await boxStep('/form', () => open(device));
  if (!opened.ok && device && opened.refusals[0]?.detail.startsWith('BOX_NO_DEVICE')) {
    opened = await boxStep('/form', () => open(null));
  }
  if (!opened.ok) {
    return no(
      'SUPPORT_RENDER_BOX_REFUSED',
      '/form',
      opened.refusals.map((r) => r.detail).join('; '),
    );
  }
  const boxId = opened.value.id;
  try {
    const { state } = await untilReady(boxId);
    if (state !== 'agent' && state !== 'person') {
      return no(
        'SUPPORT_RENDER_NOT_DRAWN',
        '/form',
        `the box is still ${state}, so nothing was drawn; render again once a box answers`,
      );
    }
    const run = async (command: string[]) => {
      const done = await boxStep('/form', () => agentAct(actor, boxId, command));
      return done.ok && done.value.act.state === 'done' ? (done.value.act.stdout ?? '') : null;
    };
    // the blank page's frame: the kept picture must differ from it, or the drawing is not in it
    const blank = await frameOf(boxId);
    if ((await run(['eval', script])) === null) {
      return no(
        'SUPPORT_RENDER_NOT_DRAWN',
        '/form',
        'the box did not take the renderer; render again',
      );
    }
    let said = 'pending';
    for (let i = 0; i < SUPPORT_RENDER_DRAW_SECONDS && said === 'pending'; i++) {
      await sleep(1000);
      said = renderStateOf(await run(['eval', renderStateScript()]));
    }
    if (said.startsWith('error:')) {
      return no(
        'SUPPORT_RENDER_SPEC_BAD',
        '/spec',
        `the renderer drew nothing (${said.slice(6).trim()}): correct the ${input.form} and render again. Nothing was drawn.`,
      );
    }
    if (said !== 'done') {
      return no(
        'SUPPORT_RENDER_NOT_DRAWN',
        '/form',
        `the renderer had not drawn within ${SUPPORT_RENDER_DRAW_SECONDS} seconds (${said}): render again, or a smaller ${input.form}`,
      );
    }
    const kept = await keepShotAfter(room, boxId, blank, 'render');
    if (!kept.picture || !kept.changed) {
      return no(
        'SUPPORT_RENDER_NOT_DRAWN',
        '/form',
        'the box sent no picture of the drawing; render again. Nothing was kept',
      );
    }
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId,
      thread: input.thread,
      kind: 'operation',
      actorKind: 'session',
      tool: RENDER_TOOL,
      input: { form: input.form, box: boxId },
      output: { picture: kept.picture, form: input.form },
    });
    return { ok: true, value: { form: input.form, picture: kept.picture } };
  } finally {
    await boxStep('/close', () => closeBox(boxId, actor));
  }
}
