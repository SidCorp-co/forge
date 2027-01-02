// The asks a room agent made through the one secret door (ISS-1348), and their one-time write URLs.
// Each is kept a week on the entry it asks for (ISS-2411); a write URL's token as its SHA-256 alone,
// claimed under the entry's row lock so two PUTs never both win, and released where its write was refused.

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { OutboxEventPayload } from '@forge/contracts/outbox-events';
import type { SecretAsk, SecretRequest, SecretShape } from '@forge/contracts/secret-slots';
import type { SecretSlotKind, SecretWriteVia } from '@forge/contracts/support';
import { db, type Tx } from '../db/client.js';
import {
  requestConnection,
  requestedConnections,
  setConnectionRequest,
} from '../integrations/index.js';
import { isUniqueViolation } from '../lib/db-errors.js';
import { emitEvent } from '../outbox/index.js';
import { requestEntry, requestedEntries, setEntryRequest } from '../project-config/index.js';

interface Holder {
  kind: 'entry' | 'connection';
  id: string;
}

interface Held {
  holder: Holder;
  requested: SecretRequest;
}

export interface AskRow {
  id: string;
  projectId: string;
  roomId: string;
  thread: string;
  kind: SecretSlotKind;
  slot: Record<string, string | null>;
  slotKey: string;
  link: string;
  why: string;
  shape: SecretShape | null;
  example: string | null;
  askedFor: string | null;
  askedByProjectId: string | null;
  askedByUserId: string | null;
  createdAt: Date;
  writeHash: string | null;
  writeExpiresAt: Date | null;
  writeUsedAt: Date | null;
  writeUsedFrom: string | null;
  filledAt: Date | null;
  filledFingerprint: string | null;
  filledVia: SecretWriteVia | null;
  filledBy: string | null;
  grant: AskGrant | null;
  holder: Holder;
}

export interface AskGrant {
  projectId: string;
  slug: string;
  usedAt: Date | null;
  usedBy: string | null;
}

/** How long a write URL stays good: long enough to find the file, short enough to be spent. */
export const SECRET_WRITE_TTL_MINUTES = 15;

/** How far back an unfilled ask still hears that its slot was filled. */
const ASK_OPEN_MS = 7 * 24 * 60 * 60_000;
const openSince = () => new Date(Date.now() - ASK_OPEN_MS);

export const tokenHashOf = (token: string) => createHash('sha256').update(token).digest('hex');

export interface NewAsk {
  /** Chosen before the insert, so the link can name the request it lands on. */
  id: string;
  projectId: string;
  roomId: string;
  thread: string;
  kind: SecretSlotKind;
  slot: Record<string, string | null>;
  slotKey: string;
  link: string;
  why: string;
  shape: SecretShape | null;
  example: string | null;
  askedFor: string | null;
  askedByProjectId?: string | null;
  askedByUserId?: string | null;
  grant?: { projectId: string; slug: string } | null;
}

/** A new ask of the same slot, for the same thread and reason: a fresh write URL on a request already made. */
export const againOf = (ask: AskRow): NewAsk => ({
  id: randomUUID(),
  projectId: ask.projectId,
  roomId: ask.roomId,
  thread: ask.thread,
  kind: ask.kind,
  slot: ask.slot,
  slotKey: ask.slotKey,
  link: ask.link,
  why: ask.why,
  shape: ask.shape,
  example: ask.example,
  askedFor: ask.askedFor,
  askedByProjectId: ask.askedByProjectId,
  askedByUserId: ask.askedByUserId,
});

function rowOf(h: Held, a: SecretAsk): AskRow {
  return {
    id: a.id,
    projectId: a.projectId,
    roomId: a.roomId,
    thread: a.thread,
    kind: h.requested.kind,
    slot: h.requested.slot,
    slotKey: h.requested.slotKey,
    link: a.link,
    why: a.why,
    shape: a.shape,
    example: a.example,
    askedFor: a.askedFor,
    askedByProjectId: a.askedByProjectId,
    askedByUserId: a.askedByUserId ?? null,
    createdAt: new Date(a.at),
    writeHash: a.write?.hash ?? null,
    writeExpiresAt: a.write ? new Date(a.write.expiresAt) : null,
    writeUsedAt: a.write?.usedAt ? new Date(a.write.usedAt) : null,
    writeUsedFrom: a.write?.usedFrom ?? null,
    filledAt: a.filled ? new Date(a.filled.at) : null,
    filledFingerprint: a.filled?.fingerprint ?? null,
    filledVia: a.filled?.via ?? null,
    filledBy: a.filled?.by ?? null,
    grant: a.grant
      ? { ...a.grant, usedAt: a.grant.usedAt ? new Date(a.grant.usedAt) : null }
      : null,
    holder: h.holder,
  };
}

async function holders(match: Record<string, unknown>, tx: Tx = db, lock = false) {
  const entries = await requestedEntries(match, tx, lock);
  const connections = await requestedConnections(match, tx, lock);
  return [
    ...entries.map((e): Held => ({ requested: e.requested, holder: { kind: 'entry', id: e.id } })),
    ...connections.map(
      (c): Held => ({ requested: c.requested, holder: { kind: 'connection', id: c.id } }),
    ),
  ];
}

const asksOf = async (match: Record<string, unknown>) =>
  (await holders(match)).flatMap((h) => h.requested.asks.map((a) => rowOf(h, a)));

async function keepAsks(tx: Tx, h: Held, asks: SecretAsk[]): Promise<void> {
  const since = openSince().toISOString();
  const live = asks.filter((a) => a.at >= since);
  const requested = live.length > 0 ? { ...h.requested, asks: live } : null;
  if (h.holder.kind === 'entry') await setEntryRequest(tx, h.holder.id, requested);
  else await setConnectionRequest(tx, h.holder.id, requested);
}

async function requestSlot(ask: NewAsk, change: (held: SecretRequest | null) => SecretRequest) {
  return db.transaction(async (tx): Promise<Held> => {
    if (ask.kind === 'integration') {
      const c = await requestConnection(tx, ask.slot.connection ?? '', change);
      if (!c)
        throw new Error(`support: connection ${ask.slot.connection} is gone; no ask was kept`);
      return { requested: c.requested, holder: { kind: 'connection', id: c.id } };
    }
    const at =
      ask.kind === 'variable'
        ? { key: ask.slot.key ?? '', environment: ask.slot.environment ?? null }
        : { key: ask.slot.ref ?? '', environment: null };
    const e = await requestEntry(tx, { projectId: ask.projectId, ...at }, change);
    return { requested: e.requested, holder: { kind: 'entry', id: e.id } };
  });
}

/** The ask kept on its slot's entry, with a one-time write token lasting `minutes` where `presign`; the token is answered once, here. */
export async function recordAsk(
  ask: NewAsk,
  presign: boolean,
  minutes = SECRET_WRITE_TTL_MINUTES,
): Promise<{ row: AskRow; token: string | null }> {
  const token = presign ? randomBytes(32).toString('base64url') : null;
  const kept: SecretAsk = {
    id: ask.id,
    projectId: ask.projectId,
    roomId: ask.roomId,
    thread: ask.thread,
    askedByProjectId: ask.askedByProjectId ?? null,
    askedByUserId: ask.askedByUserId ?? null,
    askedFor: ask.askedFor,
    link: ask.link,
    why: ask.why,
    shape: ask.shape,
    example: ask.example,
    at: new Date().toISOString(),
    write: token
      ? {
          hash: tokenHashOf(token),
          expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
          usedAt: null,
          usedFrom: null,
        }
      : null,
    grant: ask.grant ? { ...ask.grant, usedAt: null, usedBy: null } : null,
    filled: null,
  };
  const since = openSince().toISOString();
  const change = (held: SecretRequest | null): SecretRequest => ({
    kind: ask.kind,
    slot: ask.slot,
    slotKey: ask.slotKey,
    asks: [...(held?.asks ?? []).filter((a) => a.at >= since), kept],
  });
  let h: Held;
  try {
    h = await requestSlot(ask, change);
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    h = await requestSlot(ask, change);
  }
  return { row: rowOf(h, kept), token };
}

/** The ask a write token names, claimed for its one use; null where it is unknown, spent or expired. */
export async function claimWrite(token: string, from: string): Promise<AskRow | null> {
  const hash = tokenHashOf(token);
  return db.transaction(async (tx) => {
    const [h] = await holders({ asks: [{ write: { hash } }] }, tx, true);
    const a = h?.requested.asks.find((x) => x.write?.hash === hash);
    if (!h || !a?.write || a.write.usedAt || new Date(a.write.expiresAt) <= new Date()) return null;
    const used = { ...a, write: { ...a.write, usedAt: new Date().toISOString(), usedFrom: from } };
    await keepAsks(
      tx,
      h,
      h.requested.asks.map((x) => (x.id === a.id ? used : x)),
    );
    return rowOf(h, used);
  });
}

/** A claim given back: the write it carried was refused, so nothing was set and the URL still holds. */
export async function releaseWrite(ask: AskRow): Promise<void> {
  await db.transaction(async (tx) => {
    const [h] = await holders({ asks: [{ id: ask.id }] }, tx, true);
    if (!h) return;
    const asks = h.requested.asks.map((x) =>
      x.id === ask.id && x.write
        ? { ...x, write: { ...x.write, usedAt: null, usedFrom: null } }
        : x,
    );
    await keepAsks(tx, h, asks);
  });
}

export type GrantRefusal = 'not_granted' | 'used' | 'filled' | 'expired';

export async function claimGrant(
  id: string,
  projectId: string,
  userId: string,
): Promise<{ ok: true; row: AskRow } | { ok: false; why: GrantRefusal; row: AskRow | null }> {
  return db.transaction(async (tx) => {
    const [h] = await holders({ asks: [{ id }] }, tx, true);
    const a = h?.requested.asks.find((x) => x.id === id);
    if (!h || !a?.grant || a.grant.projectId !== projectId) {
      return { ok: false, why: 'not_granted', row: null };
    }
    const why: GrantRefusal | null = a.grant.usedAt
      ? 'used'
      : a.filled
        ? 'filled'
        : a.at < openSince().toISOString()
          ? 'expired'
          : null;
    if (why) return { ok: false, why, row: rowOf(h, a) };
    const used = { ...a, grant: { ...a.grant, usedAt: new Date().toISOString(), usedBy: userId } };
    await keepAsks(
      tx,
      h,
      h.requested.asks.map((x) => (x.id === a.id ? used : x)),
    );
    return { ok: true, row: rowOf(h, used) };
  });
}

export async function releaseGrant(ask: AskRow): Promise<void> {
  await db.transaction(async (tx) => {
    const [h] = await holders({ asks: [{ id: ask.id }] }, tx, true);
    if (!h) return;
    const asks = h.requested.asks.map((x) =>
      x.id === ask.id && x.grant ? { ...x, grant: { ...x.grant, usedAt: null, usedBy: null } } : x,
    );
    await keepAsks(tx, h, asks);
  });
}

export async function grantsTo(projectId: string): Promise<AskRow[]> {
  const since = openSince();
  return (await asksOf({ asks: [{ grant: { projectId } }] }))
    .filter(
      (a) =>
        a.grant?.projectId === projectId && !a.grant.usedAt && !a.filledAt && a.createdAt >= since,
    )
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/** What a write token names, whatever its state: for the refusal of a spent or expired one. */
export async function askOfToken(token: string): Promise<AskRow | null> {
  const hash = tokenHashOf(token);
  return (await asksOf({ asks: [{ write: { hash } }] })).find((a) => a.writeHash === hash) ?? null;
}

/** The asks of `slotKey` still open to hear that it was filled. */
export async function openAsksOfSlot(slotKey: string): Promise<AskRow[]> {
  const since = openSince();
  return (await asksOf({ slotKey }))
    .filter((a) => !a.filledAt && a.createdAt >= since)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/**
 * The asks `asks` marked filled by `fill`, in `tx` with the note that tells their thread: those still
 * unfilled, so a pass that fills one first leaves this one nothing to tell again.
 */
export async function fillAsks(
  tx: Tx,
  asks: readonly AskRow[],
  fill: { fingerprint: string; via: SecretWriteVia; by: string | null; at: Date },
): Promise<AskRow[]> {
  const [first] = asks;
  if (!first) return [];
  const ids = new Set(asks.map((a) => a.id));
  const [h] = await holders({ slotKey: first.slotKey }, tx, true);
  if (!h) return [];
  const filled = { ...fill, at: fill.at.toISOString() };
  const told = h.requested.asks.flatMap((a) =>
    ids.has(a.id) && !a.filled ? [{ ...a, filled }] : [],
  );
  if (told.length === 0) return [];
  const byId = new Map(told.map((a) => [a.id, a]));
  await keepAsks(
    tx,
    h,
    h.requested.asks.map((a) => byId.get(a.id) ?? a),
  );
  return told.map((a) => rowOf(h, a));
}

/** The asks made of a project in the last week, newest first: its Secrets page's requests. */
export async function asksOfProject(projectId: string): Promise<AskRow[]> {
  const since = openSince();
  return (await asksOf({ asks: [{ projectId }] }))
    .filter((a) => a.projectId === projectId && a.createdAt >= since)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

/** One ask of a project, by its id. */
export async function askOf(projectId: string, id: string): Promise<AskRow | null> {
  return (
    (await asksOf({ asks: [{ id }] })).find((a) => a.id === id && a.projectId === projectId) ?? null
  );
}

/** The newest unfilled ask in a thread of a room, for a secret pasted there instead (ISS-1348 c4). */
export async function openAskIn(roomId: string, thread: string): Promise<AskRow | null> {
  const since = openSince();
  const open = (await asksOf({ asks: [{ roomId, thread }] })).filter(
    (a) => a.roomId === roomId && a.thread === thread && !a.filledAt && a.createdAt >= since,
  );
  return open.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null;
}

/** A slot's fill fact a write built and did not emit itself (an integration's credential), told to its asks. */
export async function emitSlotFilled(
  filled: OutboxEventPayload<'secret.slotFilled'>,
  tx: Tx = db,
): Promise<void> {
  await emitEvent(tx, 'secret.slotFilled', filled);
}
