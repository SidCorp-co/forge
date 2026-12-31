use std::time::{Duration, SystemTime};

use super::*;

const CWD: &str = "/home/dev/forge/projects/forge-core";
const SID: &str = "bcb2be27-6807-440a-8e35-caeb864ed163";
const T0: u64 = 1_800_000_000_000;

struct Box_ {
    root: PathBuf,
}

impl Box_ {
    /// A pane whose shell (4242) runs Claude Code (5000) with its own config directory.
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("adopted-transcript-{}", uuid::Uuid::new_v4()));
        let b = Self { root };
        b.process(4242, &[5000], None, "111");
        b.process(5000, &[], Some(&b.config()), "7565236");
        b.record(5000, SID, Some("7565236"));
        b
    }

    fn proc(&self) -> PathBuf {
        self.root.join("proc")
    }

    fn config(&self) -> PathBuf {
        self.root.join("claude-ai006")
    }

    fn process(&self, pid: u32, children: &[u32], config: Option<&Path>, start: &str) {
        let dir = self.proc().join(pid.to_string());
        std::fs::create_dir_all(dir.join("task").join(pid.to_string())).unwrap();
        let kids: Vec<String> = children.iter().map(u32::to_string).collect();
        std::fs::write(
            dir.join("task").join(pid.to_string()).join("children"),
            kids.join(" "),
        )
        .unwrap();
        let mut environ = b"HOME=/home/dev\0".to_vec();
        if let Some(c) = config {
            environ.extend_from_slice(format!("CLAUDE_CONFIG_DIR={}\0", c.display()).as_bytes());
        }
        std::fs::write(dir.join("environ"), environ).unwrap();
        // field 22 of stat, the 20th after the `)` that ends the command name (state, then 18 more)
        let after: Vec<&str> = std::iter::repeat_n("0", 18).collect();
        std::fs::write(
            dir.join("stat"),
            format!("{pid} (claude) S {} {start} 0\n", after.join(" ")),
        )
        .unwrap();
    }

    fn record(&self, pid: u32, sid: &str, start: Option<&str>) {
        let sessions = self.config().join("sessions");
        std::fs::create_dir_all(&sessions).unwrap();
        let mut rec = serde_json::json!({ "pid": pid, "sessionId": sid, "cwd": CWD });
        if let Some(s) = start {
            rec["procStart"] = s.into();
        }
        std::fs::write(sessions.join(format!("{pid}.json")), rec.to_string()).unwrap();
    }

    /// A transcript file under the folder `CWD` names, written `at` (unix ms).
    fn written(&self, rel: &str, at: u64) {
        let p = self
            .config()
            .join("projects")
            .join(project_dir_name(Path::new(CWD)))
            .join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        let f = std::fs::File::create(&p).unwrap();
        f.set_modified(SystemTime::UNIX_EPOCH + Duration::from_millis(at))
            .unwrap();
    }

    fn seat(&self) -> Seat {
        Seat {
            proc_root: self.proc(),
            claude_dir: Some(self.root.join("box-default")),
        }
    }
}

impl Drop for Box_ {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

#[test]
fn the_pane_s_own_session_is_read_never_a_newer_one_in_the_same_folder() {
    let b = Box_::new();
    b.written(&format!("{SID}.jsonl"), T0);
    b.written("44721dec-7c46-439b-8739-9fe8fcfd7dea.jsonl", T0 + 600_000);
    assert_eq!(b.seat().last_written_ms(4242), Some(T0 as i64));
}

#[test]
fn a_subagent_writing_under_the_session_is_the_session_working() {
    let b = Box_::new();
    b.written(&format!("{SID}.jsonl"), T0);
    b.written(&format!("{SID}/subagents/agent-a1.jsonl"), T0 + 1_800_000);
    b.written(
        &format!("{SID}/subagents/agent-a1.meta.json"),
        T0 + 3_600_000,
    );
    assert_eq!(
        b.seat().last_written_ms(4242),
        Some((T0 + 1_800_000) as i64)
    );
}

#[test]
fn a_record_left_by_an_earlier_process_on_the_pid_names_no_session() {
    let b = Box_::new();
    b.record(5000, SID, Some("999"));
    b.written(&format!("{SID}.jsonl"), T0);
    assert_eq!(b.seat().last_written_ms(4242), None);
}

#[test]
fn a_pane_with_no_claude_code_session_reads_none() {
    let b = Box_::new();
    b.written(&format!("{SID}.jsonl"), T0);
    assert_eq!(b.seat().last_written_ms(7777), None, "a pid with no tree");
    b.process(4242, &[], None, "111");
    assert_eq!(
        b.seat().last_written_ms(4242),
        None,
        "a shell running nothing"
    );
}

#[test]
fn a_session_without_its_own_config_directory_is_read_under_the_box_s() {
    let b = Box_::new();
    b.process(5000, &[], None, "7565236");
    let seat = Seat {
        claude_dir: Some(b.config()),
        ..b.seat()
    };
    b.written(&format!("{SID}.jsonl"), T0);
    assert_eq!(seat.last_written_ms(4242), Some(T0 as i64));
    assert_eq!(b.seat().last_written_ms(4242), None);
}
