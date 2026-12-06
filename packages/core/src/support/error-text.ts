/**
 * An error as a person reads it: its message, then the message of each `cause` beneath it. A
 * drizzle query error's own message is the statement and its params; the database's reason (a
 * unique violation, a timeout, a dropped connection) is only in its `cause`.
 */
export function errorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const parts = [err.message];
  let cause: unknown = err.cause;
  for (let depth = 0; cause !== undefined && cause !== null && depth < 4; depth += 1) {
    const text = cause instanceof Error ? cause.message : String(cause);
    if (!parts.includes(text)) parts.push(text);
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return parts.join('\ncaused by: ');
}
