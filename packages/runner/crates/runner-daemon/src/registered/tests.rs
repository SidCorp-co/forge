use std::cell::RefCell;

use super::*;

const SID: &str = "01a2cd8b-6128-7342-a979-0f51093fc345";
// captured from Soi's rollout on sid-xeon-1 (2026-12-31)
const STARTED: &str = r#"{"timestamp":"2026-12-31T20:28:03.516Z","ordinal":1217,"type":"event_msg","payload":{"type":"task_started","turn_id":"01a2cdc9-ca38-74a1-a35a-cac596553ddd","started_at":1798748883,"model_context_window":258400,"collaboration_mode_kind":"default"}}"#;
const COMPLETE: &str = r#"{"timestamp":"2026-12-31T20:28:08.855Z","ordinal":1226,"type":"event_msg","payload":{"type":"task_complete","turn_id":"01a2cdc9-ca38-74a1-a35a-cac596553ddd","last_agent_message":"noted","started_at":1798748883,"completed_at":1798748888,"duration_ms":5339}}"#;

#[derive(Default)]
struct Told(RefCell<Vec<Vec<AgentReport>>>);

impl Core for Told {
    async fn report(&self, agents: &[AgentReport]) -> std::result::Result<(), String> {
        self.0.borrow_mut().push(agents.to_vec());
        Ok(())
    }
}

struct Soi {
    root: PathBuf,
    row: Registered,
}

impl Soi {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("forge-reg-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(root.join("home/sessions/2027/01/01")).unwrap();
        std::fs::write(root.join("session-id"), format!("{SID}\n")).unwrap();
        std::fs::write(
            root.join("conversation.md"),
            "\n### 2026-12-31 20:28:02Z — roto\n\nNotes from roto.\n",
        )
        .unwrap();
        let row = Registered {
            name: "soi".into(),
            project: "galewshot".into(),
            manager: "master".into(),
            program: "codex".into(),
            session_id_file: root.join("session-id").display().to_string(),
            caller_log: Some(root.join("conversation.md").display().to_string()),
            codex_home: root.join("home").display().to_string(),
            stale_after_ms: 3_600_000,
            registered_at: 0,
        };
        Soi { root, row }
    }
    fn rollout(&self, lines: &[&str]) {
        let p = self.root.join(format!(
            "home/sessions/2027/01/01/rollout-2027-01-01T02-19-53-{SID}.jsonl"
        ));
        std::fs::write(p, format!("{}\n", lines.join("\n"))).unwrap();
    }
}

impl Drop for Soi {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn now() -> i64 {
    runner_core::agent_activity::now_ms()
}

#[tokio::test]
async fn each_call_is_told_once_as_it_changes_and_a_lost_id_reads_gone() {
    let soi = Soi::new();
    let core = Told::default();
    let mut watch = Watch::default();
    soi.rollout(&[STARTED]);
    let first = watch
        .pass(std::slice::from_ref(&soi.row), &core, now())
        .await;
    assert_eq!(first[0].state, "working");
    assert_eq!(
        first[0].last_turn.as_ref().and_then(|t| t.by.as_deref()),
        Some("roto")
    );
    watch
        .pass(std::slice::from_ref(&soi.row), &core, now())
        .await;
    assert_eq!(
        core.0.borrow().len(),
        1,
        "an unchanged look is not sent again"
    );

    soi.rollout(&[STARTED, COMPLETE]);
    let done = watch
        .pass(std::slice::from_ref(&soi.row), &core, now())
        .await;
    assert_eq!(done[0].state, "idle");
    assert_eq!(
        done[0].last_turn,
        Some(LastTurn {
            at: 1_798_748_888_000,
            by: Some("roto".into()),
            summary: Some("noted".into()),
        })
    );
    assert_eq!(done[0].session_id.as_deref(), Some(SID));
    assert_eq!(core.0.borrow().len(), 2);

    std::fs::remove_file(soi.root.join("session-id")).unwrap();
    let lost = watch
        .pass(std::slice::from_ref(&soi.row), &core, now())
        .await;
    assert_eq!(lost[0].state, "gone");
    assert!(lost[0]
        .reason
        .as_deref()
        .is_some_and(|r| r.contains("session id file")));
    assert_eq!(lost[0].transcript, None);
    assert_eq!(core.0.borrow().len(), 3);
    let body = runner_transport::registered_agents::report_body(&lost);
    assert_eq!(body["agents"][0]["sessionIdFile"], soi.row.session_id_file);
    assert_eq!(body["agents"][0]["lastTurn"], serde_json::Value::Null);
}
