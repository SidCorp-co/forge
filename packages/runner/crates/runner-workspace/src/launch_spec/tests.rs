use std::path::PathBuf;

use super::*;

/// Pane process 4242 runs Claude Code as 5000.
struct Proc(PathBuf);

impl Proc {
    fn running(argv: &[&str], env: &[&str]) -> Self {
        let root = std::env::temp_dir().join(format!("fls-{}", uuid::Uuid::new_v4().simple()));
        let p = root.join("proc/5000");
        let tasks = root.join("proc/4242/task/4242");
        let sessions = root.join("claude/sessions");
        for d in [&p, &tasks, &sessions, &root.join("work")] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(tasks.join("children"), "5000 ").unwrap();
        std::fs::write(p.join("cmdline"), format!("{}\0", argv.join("\0"))).unwrap();
        std::fs::write(p.join("environ"), format!("{}\0", env.join("\0"))).unwrap();
        std::os::unix::fs::symlink(root.join("work"), p.join("cwd")).unwrap();
        std::fs::write(sessions.join("5000.json"), r#"{"sessionId":"conv-1"}"#).unwrap();
        Self(root)
    }

    fn capture(&self) -> Result<LaunchSpec, String> {
        let seat = Seat {
            proc_root: self.0.join("proc"),
            claude_dir: Some(self.0.join("claude")),
        };
        super::capture(&seat, 4242, "sal", "sal-agenfold")
    }
}

impl Drop for Proc {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn the_launch_keeps_its_channels_and_path_names_and_resumes_the_conversation_it_holds() {
    let proc = Proc::running(
        &[
            "/usr/bin/claude",
            "--resume",
            "older",
            "--channels",
            "plugin:rocketchat@sid",
        ],
        &[
            "ROCKETCHAT_STATE_DIR=/home/dev/.rc/sal",
            "ROCKETCHAT_TOKEN_FILE=/home/dev/.rc/token",
            "FORGE_PAT=forge_pat_abc",
            "HOME=/home/dev",
            "LANG=C",
        ],
    );
    let spec = proc.capture().expect("captured");
    assert_eq!(
        spec.env,
        vec![(
            "ROCKETCHAT_STATE_DIR".to_string(),
            "/home/dev/.rc/sal".to_string()
        )]
    );
    assert_eq!(
        spec.resume_argv(),
        [
            "/usr/bin/claude",
            "--channels",
            "plugin:rocketchat@sid",
            "--resume",
            "conv-1"
        ]
    );
    assert!(spec.cwd.ends_with("/work"), "{}", spec.cwd);
}

#[test]
fn an_argument_that_is_a_secret_or_free_text_refuses_the_launch_by_position_without_printing_it() {
    for bad in [
        "--api-key=abc123",
        "sk-ant-abc123",
        "--settings={\"env\":{}}",
        "hello there abc123",
    ] {
        let proc = Proc::running(&["/usr/bin/claude", bad], &[]);
        let why = proc.capture().expect_err("a secret argument was stored");
        assert!(why.starts_with("argument 1 "), "{why}");
        assert!(!why.contains("abc123"), "{why}");
    }
}
