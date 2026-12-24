// Where each notification a fire produced went (ISS-1225 c8): the person it reached, on which channel,
// and whether it was read, so a record that says `notifications: 1` also says whether it reached anyone.
// A notification with no delivery row reached nobody and says so (`delivered: false`, empty `sentTo`),
// never a quiet count.

import type { FireProducedItems } from '@forge/contracts/automation-standing';

type Note = Pick<
  FireProducedItems['notifications'][number],
  'id' | 'type' | 'title' | 'createdAt'
> & {
  projectId: string | null;
};

export interface DeliveryRow {
  notificationId: string;
  userId: string;
  channel: string;
  createdAt: Date;
  readAt: Date | null;
}

/** Each notification with the deliveries that carried it, oldest delivery first; a person named by `names`, else by id. */
export function withTargets(
  notes: readonly Note[],
  deliveries: readonly DeliveryRow[],
  names: ReadonlyMap<string, string>,
): FireProducedItems['notifications'] {
  return notes.map((n) => {
    const sentTo = deliveries
      .filter((d) => d.notificationId === n.id)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((d) => ({
        userId: d.userId,
        name: names.get(d.userId) ?? d.userId,
        channel: d.channel,
        deliveredAt: d.createdAt.toISOString(),
        readAt: d.readAt?.toISOString() ?? null,
      }));
    return { ...n, sentTo, delivered: sentTo.length > 0 };
  });
}
