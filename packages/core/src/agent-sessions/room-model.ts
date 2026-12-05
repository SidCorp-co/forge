// The model a support room's agent runs on, pinned in this one place (ISS-1605, REQ-120 BC-3).
// The runner passes `--model` only when the frame names one, so a frame without it ran on whatever
// default the box held. `chat-turn.ts:planTurn` reads this for every room session,
// whatever a caller asks; the master, run and judge roles are not read here.

export const ROOM_AGENT_MODEL = 'claude-fable-5-2';
