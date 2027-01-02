export interface UnhandledRoomMessages {
  roomId: string;
  rid: string;
  code: string;
  count: number;
  lastAt: string;
  threads?: string[];
  projectId?: string;
  firstAt?: string;
  /** The newest five refused messages, by who wrote them, where and when (ISS-2288 c182). */
  messages?: { from: string; thread: string; message: string; at: string }[];
  /** Set on a room whose receiver failed repeatedly: the cause it failed with most (ISS-2288 c184). */
  cause?: string;
  /** Set where this is a history read that could not run, never a message nobody answered. */
  check?: { answered: string; putRight?: string };
}
