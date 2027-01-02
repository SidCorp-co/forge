// `secret_link`: the one secret door a room agent gives a person (ISS-1328, ISS-1348). The agent names
// the slot — a variable at one environment, a testing profile's actor or service, or an integration's
// credential — of the room's project or another its room reaches (ISS-1346), why it needs it and the
// value's shape, and core records it as a request on the project's Secrets page and builds the link
// that lands on it: listed first, scrolled to, focused and highlighted, in a form fit for the shape. With
// `presign`, a one-time write URL for that slot alone, for a value in a file or a terminal: PUT it as
// the body, once, within `SECRET_WRITE_TTL_MINUTES` or a master's `hours`; or a master grants a peer's
// master one write (ISS-2430). The ask is recorded, so a value saved through any door is told to this
// thread by fingerprint (`secret-receipts.ts`), never passing through chat, a turn or a transcript.
// Core posts nothing: the session gives the link in its own words.

import { randomUUID } from 'node:crypto';
import type { SupportSecretLinkRequest } from '@forge/contracts/support';
import { containsSecret } from '@forge/observability';
import { webBaseUrl } from '../lib/web-base-url.js';
import { RULING_MASTER_DOOR, RULING_ON_PAGE, RULING_ROOM_ACT } from '../project-config/index.js';
import { askerOf } from './channel.js';
import { namedProject, type ScopedProject } from './ops-scope.js';
import { knownThread, no, type Outcome, threadUnknown } from './outcome.js';
import { recordAsk, SECRET_WRITE_TTL_MINUTES } from './secret-asks.js';
import { resolveSlot } from './secret-slots.js';
import type { RoomRow } from './store.js';

/** The project's Variables & Secrets section, landed on one request (ISS-1348, ISS-2407). */
export function secretLinkOf(web: string, slug: string, ask: string): string {
  return `${web}/projects/${slug}/settings?tab=variables&ask=${ask}`;
}

/** The one-time write URL of an ask, and the command a person runs where the value lives. */
export interface SecretWrite {
  url: string;
  method: 'PUT';
  expiresAt: string;
  minutes: number;
  command: string;
}

export interface SecretLink {
  link: string;
  project: string;
  kind: SupportSecretLinkRequest['kind'];
  slot: Record<string, string | null>;
  /** Whether the slot holds a value now: the person replaces it there. */
  held: boolean;
  write?: SecretWrite;
  /** Who the link opens a value field for. */
  opensFor: string;
  /** Who reads the value once saved, where the slot is created protected (ISS-1392). */
  readBy?: string;
  grant?: { project: string; writeAt: string };
  says: string;
}

/** The write URL a token opens, and the command that PUTs a file's contents to it; only `url` holds the token. */
export const SECRET_WRITE_URL_SLOT = '<url>';

export function secretWriteOf(
  web: string,
  token: string,
  expiresAt: Date,
  minutes = SECRET_WRITE_TTL_MINUTES,
): SecretWrite {
  const url = `${web}/api/secret-writes/${token}`;
  return {
    url,
    method: 'PUT',
    expiresAt: expiresAt.toISOString(),
    minutes,
    command: `curl -X PUT --data-binary @<file holding the value> '${SECRET_WRITE_URL_SLOT}'`,
  };
}

const OPENS_FOR: Record<SupportSecretLinkRequest['kind'], (slug: string) => string> = {
  variable: (slug) => `a person signed in to Forge who manages ${slug}'s variables (env.manage)`,
  testing: (slug) => `a person signed in to Forge who administers ${slug} (project.admin)`,
  integration: () => 'a person signed in to Forge who manages that connection',
};

/** What the room is told with a slot's link: who reads it, where it goes, and what never to ask. */
export function slotSays(
  write: number | null,
  held: boolean,
  readBy: string | undefined,
  voice: 'session' | 'master' = 'session',
  grant?: string,
): string {
  const record = voice === 'master' ? RULING_MASTER_DOOR : RULING_ROOM_ACT;
  return [
    ...(readBy
      ? [
          `${readBy}. Any other use reads it as withheld: say so to the person it is for, and that a person holding project.admin gives a ruling once, in plain words, naming the act and the environment. A project admin gives it on the issue's page (${RULING_ON_PAGE}), or here: record their word as theirs with ${record}.`,
        ]
      : []),
    held
      ? 'This slot already holds a value: its page says so and that nothing is to do. Ask the person only whether it is to be replaced, and give the link for that.'
      : 'Give this link as the place to enter the value: it opens that one request, with your reason and the value’s shape, and the value is kept in Forge’s vault, never in chat.',
    write
      ? `Where the value sits in a file or a terminal, give the command too, \`write.url\` in place of ${SECRET_WRITE_URL_SLOT}: it sets the slot once and only within ${write} minutes, and reads nothing.`
      : 'Where the value sits in a file or a terminal, ask again with presign: true for a one-time write URL.',
    ...(grant
      ? [
          `${grant} may write it once, when ready, at \`grant.writeAt\`: tell that project through its channel, never an address.`,
        ]
      : []),
    'You will be told in this thread once it holds a value; say which secret arrived and never post its fingerprint; never ask for the value in chat, never write a settings address by hand, and never ask anyone to rotate it.',
  ].join(' ');
}

export interface MasterAsk {
  projectId: string;
  /** The master account asking: kept on the ask, so a write through its address names who minted it. */
  userId: string;
  project: ScopedProject;
  minutes?: number;
  grant?: { id: string; slug: string };
}

export async function secretLink(
  room: RoomRow,
  input: SupportSecretLinkRequest,
  master?: MasterAsk,
): Promise<Outcome<SecretLink>> {
  if (!(await knownThread(room, input.thread))) return threadUnknown(input.thread);
  const leaked = (['why', 'example'] as const).find((f) => containsSecret(input[f] ?? ''));
  if (leaked) {
    return no(
      'SUPPORT_SECRET_ASK_HOLDS_SECRET',
      `/${leaked}`,
      `the ${leaked} reads as holding a secret itself, and a person reads it on the page: say what the value is for and its form in plain words (e.g. "starts with GOCSPX-"), never a value. No link was made.`,
    );
  }
  const project = master
    ? { ok: true as const, value: master.project }
    : await namedProject(room, input.project);
  if (!project.ok) return project;
  const slot = await resolveSlot(project.value, input);
  if (!slot.ok) return slot;
  const web = webBaseUrl();
  if (!web) {
    return no(
      'SUPPORT_SECRET_LINK_NO_WEB',
      '',
      'this Forge knows no address of its web app (CORS_ORIGINS is unset), so it has no page to link to; hand it on with support.case_say. No link was made.',
    );
  }
  const id = randomUUID();
  const link = secretLinkOf(web, project.value.slug, id);
  const { row, token } = await recordAsk(
    {
      id,
      projectId: project.value.id,
      roomId: room.id,
      thread: input.thread,
      kind: slot.value.kind,
      slot: slot.value.slot,
      slotKey: slot.value.slotKey,
      link,
      why: input.why,
      shape: input.shape ?? null,
      example: input.example ?? null,
      askedFor: (await askerOf(room, input.thread)).username,
      askedByProjectId: master?.projectId ?? null,
      askedByUserId: master?.userId ?? null,
      grant: master?.grant ? { projectId: master.grant.id, slug: master.grant.slug } : null,
    },
    input.presign === true,
    master?.minutes,
  );
  const minutes = master?.minutes ?? SECRET_WRITE_TTL_MINUTES;
  return {
    ok: true,
    value: {
      link,
      project: project.value.slug,
      kind: slot.value.kind,
      slot: slot.value.slot,
      held: slot.value.held,
      ...(token && row.writeExpiresAt
        ? { write: secretWriteOf(web, token, row.writeExpiresAt, minutes) }
        : {}),
      opensFor: OPENS_FOR[slot.value.kind](project.value.slug),
      ...(slot.value.createdProtected ? { readBy: slot.value.createdProtected } : {}),
      ...(master?.grant
        ? {
            grant: {
              project: master.grant.slug,
              writeAt: `PUT /api/projects/${master.grant.id}/support/master-secret-grants/${id}`,
            },
          }
        : {}),
      says: slotSays(
        token !== null ? minutes : null,
        slot.value.held,
        slot.value.createdProtected,
        master ? 'master' : 'session',
        master?.grant?.slug,
      ),
    },
  };
}
