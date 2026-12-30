//! What a session's OWN hooks say it is doing.
//!
//! Everything else this daemon knows about a pane it learned by writing into
//! it. That is the whole defect: `tmux send-keys` reports that tmux accepted a
//! keystroke, and a pane emits no turn boundary, so "delivered" has never been
//! able to mean "a turn ran". Measured forge-vm 2026-09-10: 16 run panes held
//! an instruction sitting unsubmitted in the composer and every one of them was
//! `delivered`; one more had been stopped on a permission question for hours
//! and read as healthy.
//!
//! So the agent reports instead of being watched. Claude Code hooks call
//! `forge-runner hook` inside the pane, the frame carries the pane's own
//! capability, and this is where the answer lands. A screen read cannot replace
//! it: the same window renders an idle prompt and a finished turn identically.

use std::collections::HashMap;
use std::sync::Mutex;

/// Wall-clock milliseconds, for an event whose reporter sent no timestamp.
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

/// One hook event, narrowed to the boundaries a caller can act on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Event {
    /// A prompt was submitted and a turn began.
    PromptSubmitted,
    /// The turn ended.
    Stopped,
    StoppedFailed,
    /// Stopped on a question only a human can answer.
    PermissionRequested,
    /// A child agent started.
    SubagentStarted,
    /// A child agent finished.
    SubagentStopped,
    TeammateWentIdle,
    Compacted,
    /// A question a person was asked through the box's relay is settled: allowed, denied, run out
    /// or never asked (FB-1825). Sent by the relay hook, never registered with Claude Code, whose
    /// own waiting mark stays until the session's next prompt.
    PermissionSettled,
}

impl Event {
    pub fn from_wire(s: &str) -> Option<Self> {
        Some(match s {
            "UserPromptSubmit" => Self::PromptSubmitted,
            "Stop" => Self::Stopped,
            "StopFailure" => Self::StoppedFailed,
            "PermissionRequest" => Self::PermissionRequested,
            "SubagentStart" => Self::SubagentStarted,
            "SubagentStop" => Self::SubagentStopped,
            "TeammateIdle" => Self::TeammateWentIdle,
            "PostCompact" => Self::Compacted,
            "ForgePermissionSettled" => Self::PermissionSettled,
            _ => return None,
        })
    }

    pub fn wire(self) -> &'static str {
        match self {
            Self::PromptSubmitted => "UserPromptSubmit",
            Self::Stopped => "Stop",
            Self::StoppedFailed => "StopFailure",
            Self::PermissionRequested => "PermissionRequest",
            Self::SubagentStarted => "SubagentStart",
            Self::SubagentStopped => "SubagentStop",
            Self::TeammateWentIdle => "TeammateIdle",
            Self::Compacted => "PostCompact",
            Self::PermissionSettled => "ForgePermissionSettled",
        }
    }

    /// Every event this daemon registers with Claude Code, in the order it registers them; the
    /// relay's own [`Event::PermissionSettled`] is none of them.
    pub const ALL: [Event; 8] = [
        Event::PromptSubmitted,
        Event::Stopped,
        Event::StoppedFailed,
        Event::PermissionRequested,
        Event::SubagentStarted,
        Event::SubagentStopped,
        Event::TeammateWentIdle,
        Event::Compacted,
    ];
}

#[derive(Debug, Clone, Copy)]
pub struct Report<'a> {
    pub event: Event,
    pub at: i64,
    /// `agent_id` for a child event; `teammate_name` on `TeammateIdle`. None for a lead event.
    pub subject: Option<&'a str>,
    /// Claude Code's own `session_id` — the conversation, not Forge's session.
    pub conversation: Option<&'a str>,
    /// Claude Code's own `transcript_path`: where this conversation is written
    /// as it runs, which `transcript_age` reads the last write of.
    pub transcript: Option<&'a str>,
}

/// How long a background child whose end this box has not heard is still
/// counted as running, from its start (ISS-858). A child's end reaches this box
/// by a hook that can be lost, and only time tells a lost end from a child
/// still running; three hours outlasts the builds and gates a direct-mode
/// master runs in the background. Every reader of a held child reads this one
/// bound: what the pane is doing (ISS-1054) and whether it may be replaced.
pub const BACKGROUND_END_CEILING_MS: i64 = 3 * 60 * 60 * 1000;

/// What a session is doing, as the session itself last reported.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Doing {
    /// A turn is running, or a child of it is.
    Working,
    /// Stopped on a question a human owes an answer to.
    AwaitingPermission,
    /// The lead ended its turn, and a child it started has reported no end.
    ///
    /// Not `Working`: a child's end reaches this box by a hook that can be
    /// lost, and nothing this daemon registers fires while a child works, so a
    /// background child still running and one whose `SubagentStop` never
    /// arrived read identically here. Only silence tells them apart, and how
    /// long a reader waits on it is the reader's policy (ISS-1232).
    AwaitingChildren,
    /// Nothing running, nothing asked.
    Idle,
}

/// One session's reported activity.
#[derive(Debug, Clone)]
pub struct Activity {
    pub last_event: Event,
    pub last_event_at: i64,
    /// When the running turn began. `None` once it has ended.
    pub turn_started_at: Option<i64>,
    pub children: std::collections::BTreeSet<String>,
    /// Every child this conversation started and has not reported the end
    /// of, with when it started: `children` without its strip. A background
    /// agent outlives the lead's next turn, which is what strips `children`,
    /// so a reader that must not end a pane under a running child reads this
    /// and bounds it itself (ISS-858).
    pub background: std::collections::BTreeMap<String, i64>,
    /// The conversation these claims belong to (Claude Code's `session_id`).
    pub conversation: Option<String>,
    /// Where that conversation is written, as its hooks last named it. The one
    /// thing here a reader can age while a turn runs, since nothing this
    /// daemon registers fires between a turn's start and its end (ISS-1244).
    pub transcript: Option<String>,
    /// Who stopped on a question a person owes, each until its relay settles it: the lead (`""`)
    /// or a child by its agent id. A new prompt, a turn's end or a compaction clears them all.
    awaiting_permission: std::collections::BTreeSet<String>,
    /// That the lead's last boundary this daemon saw ENDED its turn. Children
    /// this daemon holds without having seen that are still `Working`: after a
    /// restart the lead may be mid-turn behind them.
    lead_ended: bool,
    /// Bumped by every accepted event, so a caller can prove a NEW turn began
    /// rather than reading a turn that was already running as its own.
    pub sequence: u64,
    pub turn_ended_failed: bool,
    pub prompts: u64,
    /// Turns the lead began, prompted or not. A turn Claude Code starts on its
    /// own — taking up a task notification when a background agent or shell
    /// finishes — fires no `UserPromptSubmit`, so `prompts` never counts it;
    /// it is counted here from the first boundary only a running turn
    /// reports, met after the lead's previous turn ended.
    pub turns: u64,
    /// When the newest turn began, kept after it ends so a reader arriving
    /// after a short turn can still date it: its prompt, or for a turn no
    /// prompt began, the end of the turn before it — the latest instant this
    /// box can prove it began after.
    pub turn_began_at: Option<i64>,
    /// When the lead's last turn ended.
    lead_ended_at: Option<i64>,
}

impl Doing {
    pub fn wire(self) -> &'static str {
        match self {
            Self::Working => "working",
            Self::AwaitingPermission => "awaiting_permission",
            Self::AwaitingChildren => "awaiting_children",
            Self::Idle => "idle",
        }
    }

    pub fn from_wire(s: &str) -> Option<Self> {
        Some(match s {
            "working" => Self::Working,
            "awaiting_permission" => Self::AwaitingPermission,
            "awaiting_children" => Self::AwaitingChildren,
            "idle" => Self::Idle,
            _ => return None,
        })
    }
}

impl Activity {
    /// When the lead's last turn ended, as its hooks said; `None` where none
    /// has been heard ending.
    pub fn lead_ended_at(&self) -> Option<i64> {
        self.lead_ended_at
    }

    /// What the session is doing now: [`Activity::doing_at`] read at the
    /// wall clock.
    pub fn doing(&self) -> Doing {
        self.doing_at(now_ms())
    }

    /// What the session is doing at `now` (wall-clock ms). A lead whose turn
    /// is over while a background agent it started has reported no end is
    /// `AwaitingChildren`, though its next turn stripped `children` (ISS-1054):
    /// a direct-mode master builds through such an agent, and reading it idle
    /// both shows its project idle and has the box nudge it with another pass
    /// over its own running builder. Bounded as ISS-858 bounds it: an agent
    /// started [`BACKGROUND_END_CEILING_MS`] or longer ago no longer counts.
    pub fn doing_at(&self, now: i64) -> Doing {
        if !self.awaiting_permission.is_empty() {
            return Doing::AwaitingPermission;
        }
        if self.turn_started_at.is_some() {
            return Doing::Working;
        }
        match (self.children.is_empty(), self.lead_ended) {
            (false, true) => Doing::AwaitingChildren,
            (false, false) => Doing::Working,
            (true, _) if self.background_running(now) => Doing::AwaitingChildren,
            (true, _) => Doing::Idle,
        }
    }

    /// Whether a background child this conversation started has reported no
    /// end and started less than [`BACKGROUND_END_CEILING_MS`] before `now`.
    pub fn background_running(&self, now: i64) -> bool {
        self.background
            .values()
            .any(|&at| now.saturating_sub(at) < BACKGROUND_END_CEILING_MS)
    }
}

/// Whether `r` is the first word of a lead turn no prompt began: the lead had
/// ended its last turn, and what arrived is a boundary only a running lead
/// turn reports — its own end, a question it stopped on, or a child it
/// started. A child's question while the lead waits on it is the child's, and
/// a compaction or a child's end begins nothing.
fn began_unprompted(a: &Activity, r: Report<'_>) -> bool {
    if !a.lead_ended || a.turn_started_at.is_some() {
        return false;
    }
    match r.event {
        Event::Stopped | Event::StoppedFailed => r.subject.is_none(),
        Event::PermissionRequested => r.subject.is_none() && a.children.is_empty(),
        Event::SubagentStarted => true,
        Event::PromptSubmitted
        | Event::SubagentStopped
        | Event::TeammateWentIdle
        | Event::Compacted
        | Event::PermissionSettled => false,
    }
}

/// A refusal a session's pane was answered on a call it cannot work past: its own credential
/// refused by its own project, so nothing the pane does can be recorded and a rerun of the same
/// prompt on the same box is refused the same way. Reported by the pane's `forge-runner api`,
/// which is the one process that saw the answer (`control::Request::CredentialRefused`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    /// The refusal's code as core sent it, e.g. `PAT_PROJECT_OUTSIDE_FENCE`.
    pub code: String,
    /// Core's own words for it, which name the credential and what it reaches.
    pub detail: String,
    /// When the pane reported it, in wall-clock ms.
    pub at: i64,
}

#[derive(Default)]
pub struct Activities(
    Mutex<HashMap<String, Activity>>,
    Mutex<HashMap<String, Refused>>,
);

impl Activities {
    pub fn new() -> Self {
        Self::default()
    }

    /// Record what a session reported, and return its state after it.
    pub fn record(&self, session_id: &str, r: Report<'_>) -> Activity {
        let (event, at) = (r.event, r.at);
        let mut map = self.0.lock().expect("activities poisoned");
        let a = map.entry(session_id.to_string()).or_insert(Activity {
            last_event: event,
            last_event_at: at,
            turn_started_at: None,
            children: std::collections::BTreeSet::new(),
            background: std::collections::BTreeMap::new(),
            conversation: None,
            transcript: None,
            awaiting_permission: std::collections::BTreeSet::new(),
            lead_ended: false,
            sequence: 0,
            turn_ended_failed: false,
            prompts: 0,
            turns: 0,
            turn_began_at: None,
            lead_ended_at: None,
        });
        if let Some(seen) = r.conversation {
            if a.conversation.as_deref().is_some_and(|had| had != seen) {
                a.turn_started_at = None;
                a.children.clear();
                a.background.clear();
                a.awaiting_permission.clear();
                a.lead_ended = false;
                // The old conversation's file ages nothing about this one.
                a.transcript = None;
            }
            a.conversation = Some(seen.to_string());
        }
        // Absolute or not at all: a relative path would be read against the
        // daemon's own cwd, which is nothing to do with the pane.
        if let Some(path) = r
            .transcript
            .filter(|p| std::path::Path::new(p).is_absolute())
        {
            a.transcript = Some(path.to_string());
        }
        a.last_event = event;
        a.last_event_at = at;
        a.sequence += 1;
        if began_unprompted(a, r) {
            a.turns += 1;
            a.turn_began_at = Some(a.lead_ended_at.unwrap_or(at));
            a.lead_ended = false;
        }
        let child_only = a.turn_started_at.is_none() && !a.children.is_empty();
        if child_only
            && !matches!(
                event,
                Event::SubagentStarted | Event::SubagentStopped | Event::TeammateWentIdle
            )
        {
            a.children.clear();
        }
        match event {
            Event::PromptSubmitted => {
                a.turn_started_at = Some(at);
                a.awaiting_permission.clear();
                a.lead_ended = false;
                a.prompts += 1;
                a.turns += 1;
                a.turn_began_at = Some(at);
            }
            Event::PermissionRequested => {
                a.awaiting_permission
                    .insert(r.subject.unwrap_or_default().to_string());
            }
            Event::PermissionSettled => {
                a.awaiting_permission.remove(r.subject.unwrap_or_default());
            }
            Event::Stopped | Event::StoppedFailed | Event::Compacted => {
                a.turn_started_at = None;
                a.awaiting_permission.clear();
                a.turn_ended_failed = event == Event::StoppedFailed;
                // A compaction ends nothing, so it leaves the lead where it stood.
                if event != Event::Compacted {
                    a.lead_ended = true;
                    a.lead_ended_at = Some(at);
                }
            }
            Event::SubagentStarted => {
                if let Some(id) = r.subject {
                    a.children.insert(id.to_string());
                    a.background.entry(id.to_string()).or_insert(at);
                }
            }
            Event::SubagentStopped | Event::TeammateWentIdle => {
                if let Some(id) = r.subject {
                    a.children.remove(id);
                    a.background.remove(id);
                }
            }
        }
        a.clone()
    }

    /// Keep the first credential refusal a session's pane reported: the first is what stopped it,
    /// and a later one is the same refusal met again.
    pub fn refuse(&self, session_id: &str, refused: Refused) {
        self.1
            .lock()
            .expect("refusals poisoned")
            .entry(session_id.to_string())
            .or_insert(refused);
    }

    /// The credential refusal this session's pane reported, or `None` if it reported none.
    pub fn refused(&self, session_id: &str) -> Option<Refused> {
        self.1
            .lock()
            .expect("refusals poisoned")
            .get(session_id)
            .cloned()
    }

    /// Let go of what a finished session reported, so a map that lives as long as the daemon
    /// does not keep every refusal it was ever told.
    pub fn forget_refusal(&self, session_id: &str) {
        self.1.lock().expect("refusals poisoned").remove(session_id);
    }

    /// What this session last reported, or `None` if it never has.
    pub fn get(&self, session_id: &str) -> Option<Activity> {
        self.0
            .lock()
            .expect("activities poisoned")
            .get(session_id)
            .cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lead(a: &Activities, event: Event, at: i64) -> Activity {
        a.record(
            "s",
            Report {
                event,
                at,
                subject: None,
                conversation: Some("c"),
                transcript: None,
            },
        )
    }

    fn child(a: &Activities, event: Event, at: i64) -> Activity {
        a.record(
            "s",
            Report {
                event,
                at,
                subject: Some("agent-1"),
                conversation: Some("c"),
                transcript: None,
            },
        )
    }

    #[test]
    fn a_turn_no_prompt_began_is_counted_at_its_end_and_dated_after_the_last() {
        let a = Activities::new();
        lead(&a, Event::PromptSubmitted, 1_000);
        lead(&a, Event::Stopped, 2_000);
        let seen = lead(&a, Event::Stopped, 9_000);
        assert_eq!(seen.prompts, 1);
        assert_eq!(seen.turns, 2, "a task-notification turn was not counted");
        assert_eq!(seen.turn_began_at, Some(2_000));
        assert_eq!(seen.doing(), Doing::Idle);
    }

    #[test]
    fn a_child_started_after_the_lead_ended_begins_a_turn_that_is_working() {
        let a = Activities::new();
        lead(&a, Event::PromptSubmitted, 1_000);
        lead(&a, Event::Stopped, 2_000);
        let seen = child(&a, Event::SubagentStarted, 5_000);
        assert_eq!(seen.turns, 2);
        assert_eq!(seen.doing(), Doing::Working);
        let ended = lead(&a, Event::Stopped, 6_000);
        assert_eq!(ended.turns, 2, "one unprompted turn was counted twice");
    }

    #[test]
    fn what_a_waiting_lead_hears_from_its_children_begins_no_turn() {
        let a = Activities::new();
        lead(&a, Event::PromptSubmitted, 1_000);
        child(&a, Event::SubagentStarted, 1_500);
        lead(&a, Event::Stopped, 2_000);
        let asked = child(&a, Event::PermissionRequested, 3_000);
        assert_eq!(asked.turns, 1);
        let gone = child(&a, Event::SubagentStopped, 4_000);
        assert_eq!(gone.turns, 1);
        assert_eq!(lead(&a, Event::Compacted, 4_500).turns, 1);
    }

    #[test]
    fn a_first_stop_heard_from_an_adopted_pane_counts_nothing() {
        let a = Activities::new();
        let seen = lead(&a, Event::Stopped, 2_000);
        assert_eq!(
            seen.turns, 0,
            "a turn begun before this daemon heard the pane was counted as its own"
        );
    }

    #[test]
    fn a_child_the_leads_next_turn_strips_is_still_held_as_background() {
        let a = Activities::new();
        lead(&a, Event::PromptSubmitted, 1_000);
        child(&a, Event::SubagentStarted, 1_100);
        lead(&a, Event::Stopped, 2_000);
        lead(&a, Event::PromptSubmitted, 3_000);
        let seen = lead(&a, Event::Stopped, 4_000);
        assert!(seen.children.is_empty(), "the next turn left children");
        assert_eq!(seen.background.get("agent-1"), Some(&1_100));
        assert_eq!(seen.lead_ended_at(), Some(4_000));
        let gone = child(&a, Event::SubagentStopped, 5_000);
        assert!(
            gone.background.is_empty(),
            "a child's reported end left it held"
        );
    }

    #[test]
    fn a_prompted_turn_counts_once_however_it_ends() {
        let a = Activities::new();
        lead(&a, Event::PromptSubmitted, 1_000);
        lead(&a, Event::Compacted, 1_200);
        let seen = lead(&a, Event::StoppedFailed, 2_000);
        assert_eq!((seen.prompts, seen.turns), (1, 1));
        assert_eq!(seen.turn_began_at, Some(1_000));
    }

    /// ISS-1054's plant: a lead starts a background agent, ends its turn, takes
    /// a new prompt and ends that turn too, with the agent still running. Its
    /// next turn stripped `children`, and the pane read idle while its builder
    /// worked; it is awaiting that child until the child ends.
    #[test]
    fn a_lead_whose_background_agent_runs_past_its_next_turn_awaits_it() {
        const T0: i64 = 1_793_498_400_000;
        let a = Activities::new();
        lead(&a, Event::PromptSubmitted, T0);
        child(&a, Event::SubagentStarted, T0 + 100);
        lead(&a, Event::Stopped, T0 + 2_000);
        lead(&a, Event::PromptSubmitted, T0 + 3_000);
        let seen = lead(&a, Event::Stopped, T0 + 4_000);
        assert!(seen.children.is_empty());
        assert_eq!(
            seen.doing_at(T0 + 10 * 60_000),
            Doing::AwaitingChildren,
            "a lead whose background agent still runs read idle"
        );
        let gone = child(&a, Event::SubagentStopped, T0 + 11 * 60_000);
        assert_eq!(gone.doing_at(T0 + 12 * 60_000), Doing::Idle);
    }

    /// A background agent whose end was never heard holds its lead up to the
    /// ceiling from its start, and no further (ISS-858's bound).
    #[test]
    fn a_background_agent_whose_end_is_never_heard_counts_until_the_ceiling() {
        const T0: i64 = 1_793_498_400_000;
        let a = Activities::new();
        lead(&a, Event::PromptSubmitted, T0);
        child(&a, Event::SubagentStarted, T0 + 100);
        lead(&a, Event::Stopped, T0 + 2_000);
        lead(&a, Event::PromptSubmitted, T0 + 3_000);
        let seen = lead(&a, Event::Stopped, T0 + 4_000);
        let ceiling = T0 + 100 + BACKGROUND_END_CEILING_MS;
        assert_eq!(seen.doing_at(ceiling - 1), Doing::AwaitingChildren);
        assert_eq!(seen.doing_at(ceiling), Doing::Idle);
    }

    /// A turn of its own still reads working, and a question still reads asked,
    /// whatever runs in the background.
    #[test]
    fn a_running_turn_or_a_question_reads_as_itself_over_a_background_agent() {
        const T0: i64 = 1_793_498_400_000;
        let a = Activities::new();
        lead(&a, Event::PromptSubmitted, T0);
        child(&a, Event::SubagentStarted, T0 + 100);
        lead(&a, Event::Stopped, T0 + 2_000);
        let working = lead(&a, Event::PromptSubmitted, T0 + 3_000);
        assert_eq!(working.doing_at(T0 + 3_500), Doing::Working);
        let asked = lead(&a, Event::PermissionRequested, T0 + 4_000);
        assert_eq!(asked.doing_at(T0 + 4_500), Doing::AwaitingPermission);
    }

    /// FB-1825: a relayed question once settled no longer reads as one, the lead's or a
    /// background child's, with no next turn; one still unanswered goes on reading asked.
    #[test]
    fn a_settled_relayed_question_stops_reading_as_waiting_and_an_open_one_does_not() {
        const T0: i64 = 1_793_498_400_000;
        let a = Activities::new();
        lead(&a, Event::PromptSubmitted, T0);
        child(&a, Event::SubagentStarted, T0 + 100);
        lead(&a, Event::Stopped, T0 + 1_000);
        let other = |event, at| {
            a.record(
                "s",
                Report {
                    event,
                    at,
                    subject: Some("agent-2"),
                    conversation: Some("c"),
                    transcript: None,
                },
            )
        };
        let asked = child(&a, Event::PermissionRequested, T0 + 2_000);
        assert_eq!(asked.doing_at(T0 + 2_500), Doing::AwaitingPermission);
        other(Event::PermissionRequested, T0 + 2_600);
        let one_left = child(&a, Event::PermissionSettled, T0 + 3_000);
        assert_eq!(one_left.doing_at(T0 + 3_500), Doing::AwaitingPermission);
        let settled = other(Event::PermissionSettled, T0 + 4_000);
        assert_eq!(settled.doing_at(T0 + 4_500), Doing::AwaitingChildren);
        assert_eq!(settled.turns, 1, "a settle begins no turn");
        let ended = child(&a, Event::SubagentStopped, T0 + 5_000);
        assert_eq!(ended.doing_at(T0 + 5_500), Doing::Idle);
        assert!(!Event::ALL.contains(&Event::PermissionSettled));
        assert_eq!(
            Event::from_wire("ForgePermissionSettled"),
            Some(Event::PermissionSettled)
        );
    }
}
