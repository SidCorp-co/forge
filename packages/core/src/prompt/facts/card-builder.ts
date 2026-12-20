import {
  type CapabilityCard,
  type CapabilityCardBody,
  capabilityCardSchema,
} from '@forge/contracts/capability-cards';
import { servedCard } from '../../lib/card-changed.js';

/** A card judged whole as it is written, refused by name where it does not stand. */
export const card = (id: string, owner: string, body: CapabilityCardBody): CapabilityCard => {
  const parsed = capabilityCardSchema.safeParse(body);
  if (!parsed.success) {
    const said = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`prompt: the capability card for ${id} does not stand: ${said}`);
  }
  return servedCard(id, owner, parsed.data);
};
