// A peer project's master writing a slot another project's master granted it (ISS-2430, REQ-175
// BC-2): it lists the open asks granted to its project and PUTs a value to one, once, when ready.

import type { ActorAgency } from '@forge/contracts/permissions';
import type { SecretShape } from '@forge/contracts/secret-slots';
import type { SecretSlotKind } from '@forge/contracts/support';
import { visiblePeerProjects } from '../ecosystem/index.js';
import { isMasterCredential, permissionFactsOf } from '../permissions/index.js';
import { listProjectHeads } from '../projects/index.js';
import { no, type Outcome } from './outcome.js';
import {
  type AskRow,
  claimGrant,
  type GrantRefusal,
  grantsTo,
  releaseGrant,
} from './secret-asks.js';
import { slotLabelOf } from './secret-receipts.js';
import { writeSlot } from './secret-write.js';

export interface GrantedAsk {
  ask: string;
  project: string;
  slot: string;
  kind: SecretSlotKind;
  why: string;
  shape: SecretShape | null;
  example: string | null;
  askedAt: string;
  writeAt: string;
}

export interface GrantedWrite {
  slot: string;
  project: string;
  fingerprint: string;
  at: string;
  says: string;
}

interface Writer {
  userId: string;
  projectId: string;
  agency: ActorAgency;
  tokenId: string | null;
}

const NOTHING = 'Nothing was written.';
const writeAt = (projectId: string, ask: string) =>
  `PUT /api/projects/${projectId}/support/master-secret-grants/${ask}`;

async function notAMaster(w: Writer): Promise<Outcome<never> | null> {
  const facts = await permissionFactsOf(w.userId, w.projectId);
  if (isMasterCredential(facts, w.agency)) return null;
  return no(
    'SUPPORT_SECRET_NOT_A_MASTER',
    '',
    `a grant is for the granted project's master (an agent's credential); a person enters a value on the asking project's Variables & Secrets. ${NOTHING}`,
  );
}

const slugsOf = async (ids: readonly string[]) =>
  new Map((await listProjectHeads([...new Set(ids)])).map((p) => [p.id, p.slug]));

/** The open asks granted to the writer's project, with where each is written. */
export async function grantedAsks(w: Writer): Promise<Outcome<{ grants: GrantedAsk[] }>> {
  const refused = await notAMaster(w);
  if (refused) return refused;
  const asks = await grantsTo(w.projectId);
  const slugs = await slugsOf(asks.map((a) => a.projectId));
  return {
    ok: true,
    value: {
      grants: asks.map((a) => ({
        ask: a.id,
        project: slugs.get(a.projectId) ?? a.projectId,
        slot: slotLabelOf(a),
        kind: a.kind,
        why: a.why,
        shape: a.shape,
        example: a.example,
        askedAt: a.createdAt.toISOString(),
        writeAt: writeAt(w.projectId, a.id),
      })),
    },
  };
}

function grantRefused(why: GrantRefusal, row: AskRow | null, w: Writer): Outcome<never> {
  const again =
    "Ask the asking project's master for a fresh grant to your project (`grant` on its master-secret-links)";
  if (why === 'not_granted') {
    return no(
      'SUPPORT_SECRET_GRANT_NOT_GRANTED',
      '/ask',
      `no request granted to this project has that id; GET /api/projects/${w.projectId}/support/master-secret-grants lists those that are. ${again}, or for a write address. ${NOTHING}`,
    );
  }
  if (why === 'used') {
    return no(
      'SUPPORT_SECRET_GRANT_USED',
      '/ask',
      `this grant was used at ${row?.grant?.usedAt?.toISOString()}: it writes its slot once. ${again} to set it again. ${NOTHING}`,
    );
  }
  if (why === 'filled') {
    return no(
      'SUPPORT_SECRET_ASK_FILLED',
      '/ask',
      `this request was filled at ${row?.filledAt?.toISOString()}, so its grant is spent. ${again} to replace it. ${NOTHING}`,
    );
  }
  return no(
    'SUPPORT_SECRET_GRANT_EXPIRED',
    '/ask',
    `this request was made at ${row?.createdAt.toISOString()} and a grant lasts the week a request stays open. ${again}. ${NOTHING}`,
  );
}

/** `value` set at the slot the ask names, once, under its grant to the writer's project; never answered back. */
export async function writeUnderGrant(
  w: Writer,
  askId: string,
  value: string,
): Promise<Outcome<GrantedWrite>> {
  const refused = await notAMaster(w);
  if (refused) return refused;
  const claim = await claimGrant(askId, w.projectId, w.userId);
  if (!claim.ok) return grantRefused(claim.why, claim.row, w);
  const ask = claim.row;
  const slugs = await slugsOf([ask.projectId, w.projectId]);
  const asking = slugs.get(ask.projectId) ?? ask.projectId;
  // the grant rides the ecosystem membership: one that ended since the grant ends it too
  if (!(await visiblePeerProjects(ask.projectId)).some((p) => p.id === w.projectId)) {
    await releaseGrant(ask);
    return no(
      'SUPPORT_SECRET_GRANT_NOT_A_PEER',
      '/ask',
      `${asking} no longer shows this project as an ecosystem peer, so its grant does not hold. ${NOTHING}`,
    );
  }
  try {
    const fingerprint = await writeSlot(ask, value, {
      detail: {
        via: 'granted',
        fromProject: w.projectId,
        fromSlug: slugs.get(w.projectId) ?? null,
      },
      account: { userId: w.userId, tokenId: w.tokenId },
    });
    return {
      ok: true,
      value: {
        slot: slotLabelOf(ask),
        project: asking,
        fingerprint,
        at: new Date().toISOString(),
        says: `set once in ${asking}; the grant is spent, and the thread that asked is told by this fingerprint, never the value.`,
      },
    };
  } catch (err) {
    await releaseGrant(ask);
    throw err;
  }
}
