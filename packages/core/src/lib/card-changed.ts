// A card's `changed` comes from the ledger `card-changes.json` (ISS-1251), stamped by `cards:stamp`.

import { createHash } from 'node:crypto';
import type {
  CapabilityCard,
  CapabilityCardFields,
  CardChanged,
} from '@forge/contracts/capability-cards';
import ledger from './card-changes.json' with { type: 'json' };

export interface CardLedgerEntry extends CardChanged {
  hash: string;
}
export type CardLedger = Readonly<Record<string, CardLedgerEntry>>;

export const CARD_LEDGER: CardLedger = ledger;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function cardHash(body: Omit<CapabilityCardFields, 'changed'>): string {
  const { changed: _derived, ...text } = body as CapabilityCardFields;
  const said = canonical(text).replace(
    /https?:\/\/[^\s"`()[\]]+(?=\/projects\/<slug>\/)/g,
    '<web>',
  );
  return createHash('sha256').update(said).digest('hex').slice(0, 16);
}

export function changedOf(
  id: string,
  body: Omit<CapabilityCardFields, 'changed'>,
  from: CardLedger = CARD_LEDGER,
): CardChanged | undefined {
  const entry = from[id];
  return entry && entry.hash === cardHash(body) ? { on: entry.on, by: entry.by } : undefined;
}

export function servedCard(id: string, owner: string, body: CapabilityCardFields): CapabilityCard {
  const { changed: _derived, ...text } = body;
  const changed = changedOf(id, text);
  return { id, owner, ...text, ...(changed ? { changed } : {}) };
}
