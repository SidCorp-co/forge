import { taughtText } from '../knowledge/index.js';
import { composeLayers } from './prompt/layer.js';
import {
  BA_DOOR_LAYERS,
  BA_FIRST_DOOR_LAYERS,
  ROCKETCHAT_DOOR_LAYERS,
  WEB_AGENT_DOOR_LAYERS,
  WEB_DOOR_LAYERS,
  WIDGET_DOOR_LAYERS,
} from './prompt/layers.js';
import { assistantMethod } from './prompt/method.js';

/** What a door tells `assistantOpening` about itself. */
export interface DoorOpening {
  projectName: string;
  /** A clause completing "answering …" — where this assistant is speaking. */
  venue: string;
  projectSlug?: string | undefined;
  webBaseUrl?: string | undefined;
  /** The project whose texts the method is read from; the platform's where none is named. */
  projectId?: string | undefined;
}

/**
 * The values every door's layers read. A `null` drops the line that reads it; a key left out
 * altogether is a fault the composer throws on.
 */
async function openingValues(door: DoorOpening): Promise<Record<string, string | null>> {
  return {
    projectName: door.projectName,
    venue: door.venue,
    projectSlug: door.projectSlug ?? null,
    webBaseUrl: door.webBaseUrl ?? '',
    method: await assistantMethod(door.projectId),
  };
}
/** The assistant's voice in a Forge conversation. */
export async function webConversationPersona(
  projectName: string,
  projectSlug: string,
  askedBy: string | null,
  projectId?: string,
): Promise<string> {
  return composeLayers(
    WEB_DOOR_LAYERS,
    {
      ...(await openingValues({
        projectName,
        venue: 'answering a person in the Forge web app',
        projectSlug,
        projectId,
      })),
      askedBy,
    },
    projectId,
  );
}

/**
 * The same assistant, in a conversation opened in Agent mode.
 */
export async function webAgentConversationPersona(
  project: { id: string; name: string; slug: string },
  askedBy: string | null,
): Promise<string> {
  return composeLayers(
    WEB_AGENT_DOOR_LAYERS,
    {
      ...(await openingValues({
        projectName: project.name,
        venue:
          "answering a person in the Forge web app, from a session on this project's own checkout",
        projectSlug: project.slug,
        projectId: project.id,
      })),
      projectId: project.id,
      askedBy,
    },
    project.id,
  );
}

/** The BA door's voice: the assistant in a room opened about one requirement (ISS-58). */
export function baDoorPersona(
  projectName: string,
  requirementKey: string,
  askedBy: string | null,
  projectId?: string,
): Promise<string> {
  return composeLayers(
    BA_DOOR_LAYERS,
    {
      projectName,
      venue: `answering in the Forge web app about requirement ${requirementKey}`,
      requirementKey,
      askedBy: askedBy ?? 'the person asking',
    },
    projectId,
  );
}
/** The BA door in a first-requirements case room (workflow project-onboarding `req-case`). */
export function baFirstRequirementsPersona(
  projectName: string,
  askedBy: string | null,
  projectId?: string,
): Promise<string> {
  return composeLayers(
    BA_FIRST_DOOR_LAYERS,
    {
      projectName,
      venue: 'answering in the Forge web app about its first requirements',
      askedBy: askedBy ?? 'the person asking',
    },
    projectId,
  );
}
/** What a room turn is told when its window was cut before the room went quiet (ISS-1086), as taught. */
export const midConversationInstruction = async (projectId?: string): Promise<string> =>
  (await taughtText('assistant-mid-conversation', projectId)).body;

/** The assistant's voice in a Rocket.Chat room. */

export async function rocketChatDoorPersona(
  door: DoorOpening,
  room: {
    botName?: string | undefined;
    authorUsername?: string | undefined;
    /** The mid-conversation instruction, or null for a window that closed on quiet (ISS-1086). */
    midConversation?: string | null | undefined;
  },
): Promise<string> {
  return composeLayers(
    ROCKETCHAT_DOOR_LAYERS,
    {
      ...(await openingValues(door)),
      botName: room.botName ?? null,
      authorUsername: room.authorUsername ?? null,
      midConversation: room.midConversation ?? null,
    },
    door.projectId,
  );
}

/**
 * The feedback widget's voice: a site's help assistant talking to its visitor. It is told the
 * binding's title and greeting and nothing of the project, not even its name in Forge.
 */
export function widgetDoorPersona(
  site: { title: string; greeting: string | null },
  projectId?: string,
): Promise<string> {
  return composeLayers(
    WIDGET_DOOR_LAYERS,
    { siteTitle: site.title, greeting: site.greeting },
    projectId,
  );
}
