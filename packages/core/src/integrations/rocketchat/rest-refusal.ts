/** What the chat server answered a read it refused: no status where it never answered. */
export interface ChatReadRefusal {
  status: number | null;
  /** The server's own error code (`error-room-not-found`), where it sent one. */
  errorType?: string;
}

// an id-shaped code only: this reaches a master's brief, so none of the server's prose does
const CODE = /^error-[a-z0-9-]{1,60}$/i;

function refusalOf(status: number | null, body?: unknown): ChatReadRefusal {
  const said = (body ?? {}) as { errorType?: unknown };
  const errorType =
    typeof said.errorType === 'string' && CODE.test(said.errorType) ? said.errorType : undefined;
  return { status, ...(errorType ? { errorType } : {}) };
}

export function unread(
  told: ((r: ChatReadRefusal) => void) | undefined,
  status: number | null,
  body?: unknown,
): null {
  told?.(refusalOf(status, body));
  return null;
}
