// The threads core exports as replay fixtures (ISS-1528, orchestrator ruling 2026-12-02): the configuration
// list the export step reads, and the one place a real thread's chat id is written. A thread is named
// by `name`, which is all a finding, a `not_run` or a log line says of it. Add a thread here only
// once its fault is one the replay must keep catching; the fixture it makes lives in core's storage
// (`support_replay_fixtures`), never in git.

export interface ReplayThread {
  /** What the thread is called in a finding: a short kebab-case name, never its chat id. */
  name: string;
  /** The thread's id as the room stores it (`support_actions.thread`). */
  thread: string;
  /** The id of the room the export reads it from, for a thread two rooms hold; unset, it reads the room holding most of its replies. */
  room?: string;
  /** What the thread is, in the exporter's words (masked like any text in the fixture). */
  label: string;
  /** The days, UTC and both inclusive, a thread longer than its case is cut to; unset, the whole thread. */
  days?: { from: string; to: string };
}

export const REPLAY_THREADS: readonly ReplayThread[] = [
  {
    name: 'adminhub-double-reply',
    thread: 'H5YtqRJbscQFayKxD',
    label: 'a room thread where the agent answered twice and in long prose',
  },
  {
    name: 'sidcrm-group',
    thread: 'Wa9bXfPdey4M8qz8b',
    label: 'a group thread of a CRM project room',
    // ISS-2318 c5: the case replayed is #SidCRM of 18 to 21 December
    days: { from: '2026-12-18', to: '2026-12-21' },
  },
];
