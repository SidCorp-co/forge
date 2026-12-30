import { IDENTITY_LAYER } from './identity.js';
import type { LayerId, PromptLayer } from './layer.js';
import { METHOD_LAYER } from './method.js';

const taught = (id: LayerId): PromptLayer => ({ id, taught: `assistant-${id}` });

const LINKING_LAYER = taught('linking');
const WEB_DOOR_LAYER = taught('door-web');
const WEB_AGENT_DOOR_LAYER = taught('door-web-agent');
const ROCKETCHAT_DOOR_LAYER = taught('door-rocketchat');
const BA_DOOR_LAYER = taught('door-ba');
const BA_FIRST_DOOR_LAYER = taught('door-ba-first');
const WIDGET_DOOR_LAYER = taught('door-widget');

/** What every door renders before its own layer. */
const OPENING: readonly PromptLayer[] = [IDENTITY_LAYER, METHOD_LAYER, LINKING_LAYER];

export const WEB_DOOR_LAYERS: readonly PromptLayer[] = [...OPENING, WEB_DOOR_LAYER];
export const WEB_AGENT_DOOR_LAYERS: readonly PromptLayer[] = [...OPENING, WEB_AGENT_DOOR_LAYER];
export const ROCKETCHAT_DOOR_LAYERS: readonly PromptLayer[] = [...OPENING, ROCKETCHAT_DOOR_LAYER];
/** The BA door: who it is and its narrow role, without the tracker method the other doors carry. */
export const BA_DOOR_LAYERS: readonly PromptLayer[] = [IDENTITY_LAYER, BA_DOOR_LAYER];
export const BA_FIRST_DOOR_LAYERS: readonly PromptLayer[] = [IDENTITY_LAYER, BA_FIRST_DOOR_LAYER];
/**
 * The feedback widget: its own layer and nothing else, because every other layer speaks of the
 * project, its tracker or its tools, and a visitor's assistant knows none of them.
 */
export const WIDGET_DOOR_LAYERS: readonly PromptLayer[] = [WIDGET_DOOR_LAYER];
