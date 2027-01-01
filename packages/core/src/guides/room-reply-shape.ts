// The shape a room post keeps (guide `room-reply`), held where both the master's pass and support read it (REQ-112).

export const REPLY_MAX_LINES = 5;

export const OPERATIONS_REPLY_MAX_LINES = 3;

export const ROOM_REPLY_SHAPE = `outcome first, at most ${REPLY_MAX_LINES} lines (operations room ${OPERATIONS_REPLY_MAX_LINES}); a question is one block: question, an option and cost per line, \`I recommend <option>: <why>\`, \`Reply 1 or 2\`; a screen gets a marked screenshot, a flow or choice a picture`;
