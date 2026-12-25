// Where a park's question reached the product decider it is owed to, or why it reached none (ISS-2112):
// the questions module's `DeciderDelivery`, in the shape the issues module's port hands back.

export type ParkDelivery =
  | { reached: true; via: 'room' | 'dm'; where: string; venue: 'named' | 'default' }
  | { reached: false; cause: string; restoredBy: string };

/** What puts a committed question to its decider where the project's `decisionVenue` says; a missing route is the result, never a throw. */
export interface ParkDeliveryArgs {
  projectId: string;
  questionId: string;
  deciderId: string;
}
