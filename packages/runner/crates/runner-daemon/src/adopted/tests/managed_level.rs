//! The managed level (ISS-2408).

use super::*;

#[derive(Default)]
struct Acted {
    started: RefCell<Vec<LaunchSpec>>,
    keys: RefCell<Vec<Vec<String>>>,
}

impl Hands for Acted {
    async fn start(&self, spec: &LaunchSpec) -> std::result::Result<(), String> {
        self.started.borrow_mut().push(spec.clone());
        Ok(())
    }

    async fn keys(&self, _: &str, _: &str, keys: &[&str]) -> std::result::Result<(), String> {
        self.keys
            .borrow_mut()
            .push(keys.iter().map(|k| (*k).to_string()).collect());
        Ok(())
    }
}

const ACCOUNT: &str = "This session belongs to another account\n\n  \u{276f} 1. Change login\n    2. Continue\n\nEsc to cancel\n";

fn launch() -> LaunchSpec {
    LaunchSpec {
        socket: "roto".into(),
        session: "roto-crm".into(),
        cwd: "/f".into(),
        argv: vec!["claude".into()],
        env: Vec::new(),
        resume_id: "conv-1".into(),
    }
}

fn manage(led: &Ledger, answers: &[(&str, &str)]) {
    led.set_launch("roto", &serde_json::to_string(&launch()).unwrap())
        .unwrap();
    led.manage(
        "roto",
        &Managed {
            holder: "forge".into(),
            alert_after_ms: 600_000,
            answers: answers
                .iter()
                .map(|(k, o)| ((*k).to_string(), (*o).to_string()))
                .collect(),
        },
    )
    .unwrap();
}

/// One look and the acts that follow it, as the daemon's tick runs them.
async fn tick(led: &mut Ledger, tmux: &Fake, hands: &Acted, core: &Told, w: &mut Watch, at: i64) {
    let seen = w
        .pass(led, tmux, &Activities::new(), &seat(), core, at)
        .await;
    managed::act(led, tmux, hands, &seat(), &seen, at).await;
}

#[tokio::test]
async fn a_watch_only_session_is_never_answered_or_restarted_through_a_dialog_and_a_kill() {
    let tmux = Fake::showing(ACCOUNT);
    let mut led = ledger();
    adopted(&mut led, &tmux).await;
    led.set_launch("roto", &serde_json::to_string(&launch()).unwrap())
        .unwrap();
    let (hands, core, mut w) = (Acted::default(), Told::default(), Watch::default());
    tick(&mut led, &tmux, &hands, &core, &mut w, NOW_MS).await;
    *tmux.gone.borrow_mut() = true;
    tick(&mut led, &tmux, &hands, &core, &mut w, NOW_MS + 15_000).await;
    assert!(
        hands.started.borrow().is_empty(),
        "a watched session was restarted"
    );
    assert!(
        hands.keys.borrow().is_empty(),
        "a watched session was typed into"
    );
    let first = core.reports.borrow()[0][0].clone();
    assert_eq!((first.level, first.state), ("watch", "stalled"));
}

#[tokio::test]
async fn a_managed_session_that_is_gone_is_started_from_its_launch_and_the_restart_reported() {
    let tmux = Fake::showing(AT_PROMPT);
    let mut led = ledger();
    adopted(&mut led, &tmux).await;
    manage(&led, &[]);
    let (hands, core, mut w) = (Acted::default(), Told::default(), Watch::default());
    *tmux.gone.borrow_mut() = true;
    for i in 0..6 {
        tick(&mut led, &tmux, &hands, &core, &mut w, NOW_MS + i * 15_000).await;
    }
    assert_eq!(hands.started.borrow()[0], launch());
    assert_eq!(hands.started.borrow().len(), 3, "restarts are bounded");
    let acts: Vec<String> = core
        .reports
        .borrow()
        .iter()
        .flat_map(|r| r[0].acts.iter().map(|a| a.act.clone()))
        .collect();
    assert!(
        acts.iter()
            .any(|a| a == "restart_failed" || a == "restarted"),
        "{acts:?}"
    );
}

#[tokio::test]
async fn an_allowlisted_dialog_is_answered_once_and_an_unlisted_one_only_reported() {
    let tmux = Fake::showing(ACCOUNT);
    let mut led = ledger();
    adopted(&mut led, &tmux).await;
    manage(&led, &[("usage_limit", "Stop")]);
    let (hands, core, mut w) = (Acted::default(), Told::default(), Watch::default());
    tick(&mut led, &tmux, &hands, &core, &mut w, NOW_MS).await;
    assert!(
        hands.keys.borrow().is_empty(),
        "an unlisted dialog was answered"
    );
    manage(&led, &[("account_switch", "Continue")]);
    for i in 1..3 {
        tick(&mut led, &tmux, &hands, &core, &mut w, NOW_MS + i * 15_000).await;
    }
    assert_eq!(
        *hands.keys.borrow(),
        vec![vec!["Down".to_string(), "Enter".to_string()]]
    );
    assert!(core
        .reports
        .borrow()
        .iter()
        .any(|r| r[0].acts.iter().any(|a| a.act == "answered")));
}

#[tokio::test]
async fn a_window_that_opens_and_closes_while_core_is_down_is_told_once_core_is_back() {
    let tmux = Fake::showing(ACCOUNT);
    let mut led = ledger();
    adopted(&mut led, &tmux).await;
    let down = Told {
        refuse: true,
        ..Told::default()
    };
    let (hands, mut w) = (Acted::default(), Watch::default());
    tick(&mut led, &tmux, &hands, &down, &mut w, NOW_MS).await;
    *tmux.screen.borrow_mut() = AT_PROMPT.into();
    tick(&mut led, &tmux, &hands, &down, &mut w, NOW_MS + 15_000).await;
    let core = Told::default();
    tick(&mut led, &tmux, &hands, &core, &mut w, NOW_MS + 30_000).await;
    let told = core.reports.borrow()[0][0].episodes.clone();
    assert_eq!(told.len(), 1);
    assert_eq!(told[0].stop.kind, "account_switch");
    assert_eq!(
        (told[0].first_seen_at, told[0].cleared_at),
        (NOW_MS, Some(NOW_MS + 15_000))
    );
    assert!(
        led.stops("roto").unwrap().is_empty(),
        "a told window was kept"
    );
}

#[tokio::test]
async fn a_killed_managed_session_on_a_real_server_stands_again_resuming_its_conversation() {
    let dir = std::env::temp_dir().join(format!("fad-run-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).unwrap();
    let script = dir.join("claude.sh");
    std::fs::write(
        &script,
        "echo \"ran $* state=$ROCKETCHAT_STATE_DIR\"\nsleep 600\n",
    )
    .unwrap();
    let cmd = format!("sh {}", script.display());
    let Some(server) = Server::start(&[("roto-crm", &cmd), ("keep", "sleep 600")]) else {
        return;
    };
    let sock = server.socket();
    let mut led = ledger();
    adopt(&mut led, &SystemTmux, &req(&sock, "roto-crm", "roto"))
        .await
        .unwrap()
        .unwrap();
    manage(&led, &[]);
    let spec = LaunchSpec {
        socket: sock.clone(),
        cwd: dir.to_string_lossy().into_owned(),
        argv: vec!["sh".into(), script.to_string_lossy().into_owned()],
        env: vec![("ROCKETCHAT_STATE_DIR".into(), "/var/rc".into())],
        ..launch()
    };
    led.set_launch("roto", &serde_json::to_string(&spec).unwrap())
        .unwrap();
    let killed = std::process::Command::new("tmux")
        .args(["-S", &sock, "kill-session", "-t", "=roto-crm"])
        .status()
        .unwrap();
    assert!(killed.success());
    let (core, mut w) = (Told::default(), Watch::default());
    let seen = w
        .pass(
            &mut led,
            &SystemTmux,
            &Activities::new(),
            &seat(),
            &core,
            NOW_MS,
        )
        .await;
    managed::act(&mut led, &SystemTmux, &SystemTmux, &seat(), &seen, NOW_MS).await;
    drawn(&server, "roto-crm", "ran --resume conv-1 state=/var/rc");
    let seen = w
        .pass(
            &mut led,
            &SystemTmux,
            &Activities::new(),
            &seat(),
            &core,
            NOW_MS + 1,
        )
        .await;
    assert!(
        !matches!(seen[0].health, Some(Health::Gone(_))),
        "the restarted session still reads gone: {seen:?}"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_second_dialog_of_the_same_kind_is_a_record_of_its_own_and_a_moved_highlight_is_not() {
    const OVERWRITE: &str = include_str!(
        "../../../../runner-workspace/assets/composer/permission-overwrite-2.1.292.txt"
    );
    let tmux = Fake::showing(DIALOG);
    let mut led = ledger();
    adopted(&mut led, &tmux).await;
    let (hands, core, mut w) = (Acted::default(), Told::default(), Watch::default());
    tick(&mut led, &tmux, &hands, &core, &mut w, NOW_MS).await;
    *tmux.screen.borrow_mut() = OVERWRITE.into();
    tick(&mut led, &tmux, &hands, &core, &mut w, NOW_MS + 15_000).await;
    let moved = OVERWRITE.replacen("\u{276f}", " ", 1).replacen(
        "   \u{1b}[38;5;246m3.",
        " \u{276f} \u{1b}[38;5;246m3.",
        1,
    );
    assert_ne!(moved, OVERWRITE, "the highlight was not moved");
    *tmux.screen.borrow_mut() = moved;
    tick(&mut led, &tmux, &hands, &core, &mut w, NOW_MS + 30_000).await;
    let told = |look: usize| -> Vec<(String, i64, Option<i64>, String)> {
        core.reports.borrow()[look][0]
            .episodes
            .iter()
            .map(|e| {
                (
                    e.stop.kind.clone(),
                    e.first_seen_at,
                    e.cleared_at,
                    e.stop.text.clone(),
                )
            })
            .collect()
    };
    let second = told(1);
    let at: Vec<_> = second
        .iter()
        .map(|(k, f, c, _)| (k.as_str(), *f, *c))
        .collect();
    assert_eq!(
        at,
        [
            ("permission", NOW_MS, Some(NOW_MS + 15_000)),
            ("permission", NOW_MS + 15_000, None)
        ]
    );
    assert!(second[0].3.starts_with("Bash command"), "{}", second[0].3);
    assert!(second[1].3.starts_with("Overwrite file"), "{}", second[1].3);
    let third = told(2);
    assert_eq!(
        third.len(),
        1,
        "a moved highlight opened a record: {third:?}"
    );
    assert_eq!((third[0].1, third[0].2), (NOW_MS + 15_000, None));
}
