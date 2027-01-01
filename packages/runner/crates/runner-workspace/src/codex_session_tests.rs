//! Lines captured from Soi's own files on sid-xeon-1 (ISS-2414): its Codex rollout and its
//! wrapper's `log/conversation.md`, as they stood on 2026-12-31.

use super::*;

const SID: &str = "01a2cd8b-6128-7342-a979-0f51093fc345";
const STARTED: &str = r#"{"timestamp":"2026-12-31T20:28:03.516Z","ordinal":1217,"type":"event_msg","payload":{"type":"task_started","turn_attribution":{"turn_id":"01a2cdc9-ca38-74a1-a35a-cac596553ddd","turn_trigger":"exec","parent_turn_id":null,"initiating_agent_path":null,"root_turn_id":"01a2cdc9-ca38-74a1-a35a-cac596553ddd"},"turn_id":"01a2cdc9-ca38-74a1-a35a-cac596553ddd","root_turn_id":"01a2cdc9-ca38-74a1-a35a-cac596553ddd","started_at":1798748883,"model_context_window":258400,"collaboration_mode_kind":"default"}}"#;
const COMPLETE: &str = r#"{"timestamp":"2026-12-31T20:28:08.855Z","ordinal":1226,"type":"event_msg","payload":{"type":"task_complete","root_turn_id":"01a2cdc9-ca38-74a1-a35a-cac596553ddd","turn_id":"01a2cdc9-ca38-74a1-a35a-cac596553ddd","last_agent_message":"noted","started_at":1798748883,"completed_at":1798748888,"duration_ms":5339,"time_to_first_token_ms":5137}}"#;
const ABORTED: &str = r#"{"timestamp":"2026-12-31T20:20:15.676Z","ordinal":837,"type":"event_msg","payload":{"type":"turn_aborted","root_turn_id":"01a2cdc2-7928-7cb2-aff8-a7276f7f28bf","turn_id":"01a2cdc2-7928-7cb2-aff8-a7276f7f28bf","reason":"interrupted","started_at":1798748404,"completed_at":1798748415,"duration_ms":11666}}"#;
const OTHER: &str = r#"{"timestamp":"2026-12-31T20:28:05.000Z","ordinal":1220,"type":"event_msg","payload":{"type":"token_count","info":null}}"#;
const LOG: &str = "\n### 2026-12-31 20:27:43Z — codex\n\n# Competitor research and fidelity audit — 31 December 2026\n\n### 2026-12-31 20:28:02Z — roto\n\nNotes from roto for your record, no action now.\n\n### 2026-12-31 20:28:08Z — codex\n\nnoted\n";

struct Soi {
    root: PathBuf,
}

impl Soi {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("forge-codex-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(root.join("home/sessions/2027/01/01")).unwrap();
        std::fs::create_dir_all(root.join("state")).unwrap();
        std::fs::write(root.join("state/session-id"), format!("{SID}\n")).unwrap();
        std::fs::write(root.join("conversation.md"), LOG).unwrap();
        Soi { root }
    }
    fn rollout(&self) -> PathBuf {
        self.root.join(format!(
            "home/sessions/2027/01/01/rollout-2027-01-01T02-19-53-{SID}.jsonl"
        ))
    }
    fn write(&self, lines: &[&str]) {
        std::fs::write(self.rollout(), format!("{}\n", lines.join("\n"))).unwrap();
    }
    fn look(&self, stale_after_ms: i64, now_ms: i64) -> Seen {
        let sid = self.root.join("state/session-id");
        let log = self.root.join("conversation.md");
        let home = self.root.join("home");
        observe(
            &Where {
                session_id_file: &sid,
                caller_log: Some(&log),
                codex_home: &home,
                known_transcript: None,
                stale_after_ms,
            },
            now_ms,
        )
    }
}

impl Drop for Soi {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

const HOUR: i64 = 3_600_000;

fn now() -> i64 {
    let since = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap();
    i64::try_from(since.as_millis()).unwrap()
}

#[test]
fn a_completed_turn_reads_idle_with_its_time_caller_and_summary() {
    let b = Soi::new();
    b.write(&[ABORTED, STARTED, OTHER, COMPLETE]);
    let seen = b.look(HOUR, now());
    assert_eq!(seen.state, "idle");
    assert_eq!(seen.reason, None);
    assert_eq!(seen.session_id.as_deref(), Some(SID));
    assert_eq!(seen.transcript.as_deref(), Some(b.rollout().as_path()));
    assert_eq!(
        seen.last_turn,
        Some(Turn {
            at_ms: 1_798_748_888_000,
            by: Some("roto".into()),
            summary: Some("noted".into()),
        })
    );
}

#[test]
fn a_started_turn_with_no_end_reads_working_then_stale_once_its_transcript_is_quiet() {
    let b = Soi::new();
    b.write(&[COMPLETE, STARTED, OTHER]);
    let moved = modified_ms(&b.rollout()).unwrap();
    let working = b.look(HOUR, moved + 1000);
    assert_eq!(working.state, "working");
    assert_eq!(working.reason, None);
    assert_eq!(
        working.last_turn.as_ref().map(|t| t.at_ms),
        Some(1_798_748_883_000)
    );
    assert_eq!(
        working.last_turn.and_then(|t| t.by).as_deref(),
        Some("roto")
    );
    let stale = b.look(HOUR, moved + 2 * HOUR);
    assert_eq!(stale.state, "stale");
    assert_eq!(
        stale.reason.as_deref(),
        Some(
            "its turn started at 2026-12-31T20:28:03Z and its transcript has not moved for 120 min"
        )
    );
}

#[test]
fn an_aborted_turn_reads_failed_with_its_reason() {
    let b = Soi::new();
    b.write(&[COMPLETE, ABORTED]);
    let seen = b.look(HOUR, now());
    assert_eq!(seen.state, "failed");
    assert_eq!(
        seen.reason.as_deref(),
        Some("its last turn was aborted (interrupted)")
    );
}

#[test]
fn the_wrappers_failed_exit_logged_after_the_turn_reads_failed() {
    let b = Soi::new();
    b.write(&[STARTED]);
    let log = format!(
        "{LOG}\n### 2026-12-31 20:40:00Z — roto\n\nRetest please.\n\n### 2026-12-31 20:50:00Z — codex (error)\n\n_(no answer: timed out after 600s (events: /x/state/turns/20261231T204000Z.jsonl))_\n"
    );
    std::fs::write(b.root.join("conversation.md"), log).unwrap();
    let seen = b.look(HOUR, now());
    assert_eq!(seen.state, "failed");
    assert_eq!(
        seen.reason.as_deref(),
        Some("the wrapper's last call failed: (no answer: timed out after 600s (events: /x/state/turns/20261231T204000Z.jsonl))")
    );
    assert_eq!(
        seen.last_turn,
        Some(Turn {
            at_ms: ms_of("2026-12-31 20:50:00Z").unwrap(),
            by: Some("roto".into()),
            summary: None,
        })
    );
}

#[test]
fn a_missing_or_empty_session_id_or_transcript_reads_gone_with_the_reason() {
    let b = Soi::new();
    let none = b.look(HOUR, now());
    assert_eq!(none.state, "gone");
    assert!(none
        .reason
        .as_deref()
        .is_some_and(|r| r.starts_with(&format!("no transcript of session {SID} under "))));
    b.write(&[COMPLETE]);
    std::fs::write(b.root.join("state/session-id"), "  \n").unwrap();
    let empty = b.look(HOUR, now());
    assert_eq!(empty.state, "gone");
    assert!(empty
        .reason
        .as_deref()
        .is_some_and(|r| r.ends_with("is empty")));
    std::fs::remove_file(b.root.join("state/session-id")).unwrap();
    let missing = b.look(HOUR, now());
    assert_eq!(missing.state, "gone");
    assert!(missing
        .reason
        .as_deref()
        .is_some_and(|r| r.contains("cannot be read (")));
}

#[test]
fn a_turn_event_far_from_the_end_is_still_found() {
    let b = Soi::new();
    let filler = vec![OTHER; 12_000];
    let mut lines = vec![STARTED, COMPLETE];
    lines.extend(filler);
    b.write(&lines);
    assert!(std::fs::metadata(b.rollout()).unwrap().len() > 4 * FIRST_WINDOW);
    assert_eq!(b.look(HOUR, now()).state, "idle");
}

#[test]
fn the_summary_is_one_line_without_markdown_and_at_most_its_length() {
    let said = "# Competitor research and fidelity audit — 31 December 2026\n\n**My conclusion for roto and Sal:** The strongest opportunity";
    assert_eq!(
        summary_of(said).as_deref(),
        Some("Competitor research and fidelity audit — 31 December 2026")
    );
    let long = "word ".repeat(100);
    let cut = summary_of(&long).unwrap();
    assert_eq!(cut.chars().count(), SUMMARY_CHARS);
    assert!(cut.ends_with('…'));
    assert_eq!(summary_of("\n\n  \n"), None);
}

#[test]
fn the_caller_is_the_last_heading_the_session_did_not_write() {
    let b = Soi::new();
    let calls = read_calls(&b.root.join("conversation.md"));
    assert_eq!(calls.caller.as_deref(), Some("roto"));
    assert_eq!(calls.failed, None);
    assert_eq!(ms_of("2026-12-31 20:28:02Z"), Some(1_798_748_882_000));
    assert_eq!(iso_of(1_798_748_882_000), "2026-12-31T20:28:02Z");
}
