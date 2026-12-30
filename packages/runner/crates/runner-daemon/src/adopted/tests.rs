//! ISS-2384: an adopted session is adopted only where it stands, watched only by reading, heard
//! from its own hooks, read stuck only while its dialog is drawn, and let go without being touched.

use std::cell::RefCell;
use std::path::PathBuf;

use runner_workspace::adopted_pane::{Answer, SystemTmux, READ_VERBS};

use super::*;

/// A real Claude Code permission dialog, captured from a tmux pane (`composer/tests.rs`).
const DIALOG: &str =
    include_str!("../../../runner-workspace/assets/composer/permission-bash-2.1.292.txt");
/// A composer at rest: its rules, its empty prompt and its footer.
const AT_PROMPT: &str = "\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\n\u{276f} \n\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\n  ? for shortcuts\n";
/// A turn running over the composer.
const WORKING: &str = "\u{273b} Pondering\u{2026} (12s \u{b7} esc to interrupt)\n\n\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\n\u{276f} \n\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\n";

/// A ledger of the test's own, in memory, so nothing is left on disk.
fn ledger() -> Ledger {
    Ledger::open(std::path::Path::new(":memory:")).unwrap()
}

/// tmux as a test draws it: what the pane shows, whether it is there, and every call it was asked.
struct Fake {
    calls: RefCell<Vec<Vec<String>>>,
    screen: RefCell<String>,
    gone: RefCell<bool>,
    socket_path: String,
}

impl Fake {
    fn showing(screen: &str) -> Self {
        Self {
            calls: RefCell::default(),
            screen: RefCell::new(screen.to_string()),
            gone: RefCell::new(false),
            socket_path: "/tmp/tmux-1000/roto".into(),
        }
    }

    fn verbs(&self) -> Vec<String> {
        self.calls.borrow().iter().map(|c| c[0].clone()).collect()
    }
}

impl Tmux for Fake {
    async fn ask(&self, _socket: &str, args: &[&str]) -> std::result::Result<Answer, String> {
        self.calls
            .borrow_mut()
            .push(args.iter().map(|a| (*a).to_string()).collect());
        if *self.gone.borrow() {
            return Ok(Answer {
                ok: false,
                stdout: String::new(),
                stderr: "can't find pane: %0".into(),
            });
        }
        let stdout = match args[0] {
            "display-message" if args[4].starts_with("#{pane_id}\t#{session_name}") => format!(
                "%0\troto-crm\t4242\t/home/dev/forge/projects/forge-core\t{}\n",
                self.socket_path
            ),
            "display-message" => "%0\t0\t1700000000\n".to_string(),
            "capture-pane" => self.screen.borrow().clone(),
            _ => String::new(),
        };
        Ok(Answer {
            ok: true,
            stdout,
            stderr: String::new(),
        })
    }
}

/// Core as the test plants it: every report it took, and whether it refuses.
#[derive(Default)]
struct Told {
    reports: RefCell<Vec<Vec<AdoptedReport>>>,
    refuse: bool,
}

impl Core for Told {
    async fn report(&self, sessions: &[AdoptedReport]) -> std::result::Result<(), String> {
        if self.refuse {
            return Err("core is down".into());
        }
        self.reports.borrow_mut().push(sessions.to_vec());
        Ok(())
    }
}

fn req<'a>(socket: &'a str, target: &'a str, name: &'a str) -> AdoptRequest<'a> {
    AdoptRequest {
        socket,
        target,
        name,
        role: "ops",
    }
}

async fn adopted(led: &mut Ledger, tmux: &Fake) -> Adopted {
    adopt(led, tmux, &req("roto", "roto-crm", "roto"))
        .await
        .unwrap()
        .expect("the fake pane was not adopted")
}

const NOW_MS: i64 = 1_700_000_030_000;
const NOW_SECS: u64 = 1_700_000_030;

// ---- a real tmux server ------------------------------------------------------------------------

/// A tmux server of the test's own on a socket path, ended with the test.
struct Server(PathBuf);

impl Server {
    fn start(sessions: &[(&str, &str)]) -> Option<Self> {
        if std::process::Command::new("tmux")
            .arg("-V")
            .output()
            .is_err()
        {
            assert_eq!(
                std::env::var("FORGE_TEST_SKIP_TMUX").as_deref(),
                Ok("1"),
                "TMUX_NOT_ON_PATH: this test needs a real tmux server; install tmux, or set FORGE_TEST_SKIP_TMUX=1 to skip it by name"
            );
            eprintln!("SKIPPED: tmux is not on PATH and FORGE_TEST_SKIP_TMUX=1");
            return None;
        }
        let dir = std::env::temp_dir().join(format!("fad-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = Self(dir.join("s"));
        for (name, cmd) in sessions {
            let out = std::process::Command::new("tmux")
                .arg("-S")
                .arg(&s.0)
                .args([
                    "new-session",
                    "-d",
                    "-x",
                    "120",
                    "-y",
                    "40",
                    "-s",
                    name,
                    cmd,
                ])
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stderr)
            );
        }
        Some(s)
    }

    fn socket(&self) -> String {
        self.0.to_string_lossy().into_owned()
    }

    fn has(&self, name: &str) -> bool {
        std::process::Command::new("tmux")
            .arg("-S")
            .arg(&self.0)
            .args(["has-session", "-t", &format!("={name}")])
            .output()
            .unwrap()
            .status
            .success()
    }

    fn capture(&self, name: &str) -> String {
        let out = std::process::Command::new("tmux")
            .arg("-S")
            .arg(&self.0)
            .args(["capture-pane", "-p", "-t", &format!("={name}:")])
            .output()
            .unwrap();
        String::from_utf8_lossy(&out.stdout).into_owned()
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = std::process::Command::new("tmux")
            .arg("-S")
            .arg(&self.0)
            .arg("kill-server")
            .output();
        if let Some(dir) = self.0.parent() {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

/// Wait until the pane has drawn what its command prints.
fn drawn(server: &Server, name: &str, marker: &str) {
    for _ in 0..100 {
        if server.capture(name).contains(marker) {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    panic!("{name} never drew {marker:?}: {}", server.capture(name));
}

// ---- criterion 1 -------------------------------------------------------------------------------

#[tokio::test]
async fn an_adoption_names_a_live_pane_and_each_refusal_names_its_cause_recording_nothing() {
    let Some(server) = Server::start(&[("roto-crm", "sleep 600"), ("forge-master-p", "sleep 600")])
    else {
        return;
    };
    let sock = server.socket();
    let mut led = ledger();

    let a = adopt(&mut led, &SystemTmux, &req(&sock, "roto-crm", "roto"))
        .await
        .unwrap()
        .expect("a live pane was refused");
    assert!(a.pane_id.starts_with('%'), "{a:?}");
    assert_eq!(a.session, "roto-crm");
    assert_eq!(a.socket_path, sock, "tmux answered another socket path");
    assert!(a.pane_pid.is_some());
    assert_eq!(
        a.attach_command(),
        format!("tmux -S {sock} attach -t roto-crm")
    );

    let missing_socket = format!("{sock}-none");
    let cases = [
        (
            req(&missing_socket, "roto-crm", "x"),
            "ADOPT_SOCKET_NOT_FOUND",
        ),
        (
            req(&sock, "no-such-session", "x"),
            "ADOPT_SESSION_NOT_FOUND",
        ),
        (
            req(&sock, "roto-crm", "roto-again"),
            "ADOPT_PANE_ALREADY_ADOPTED",
        ),
        (req(&sock, "forge-master-p", "x"), "ADOPT_PANE_IS_MASTER"),
        (req(&sock, "roto-crm", "bad name!"), "ADOPT_INPUT_INVALID"),
    ];
    for (r, code) in cases {
        let refused = adopt(&mut led, &SystemTmux, &r)
            .await
            .unwrap()
            .expect_err(&format!("{code} was not refused"));
        assert_eq!(refused.code(), code, "{refused}");
        assert!(refused.to_string().starts_with(code), "{refused}");
    }
    assert_eq!(
        led.adopted_sessions().unwrap(),
        vec![a],
        "a refused adoption recorded something"
    );
}

// ---- criterion 2 -------------------------------------------------------------------------------

#[tokio::test]
async fn every_look_at_an_adopted_pane_is_a_read_whether_it_shows_a_dialog_or_is_gone() {
    let tmux = Fake::showing(DIALOG);
    let mut led = ledger();
    adopted(&mut led, &tmux).await;
    let (activity, core) = (Activities::new(), Told::default());
    let mut w = Watch::default();
    w.pass(&mut led, &tmux, &activity, &core, NOW_MS, NOW_SECS)
        .await;
    *tmux.screen.borrow_mut() = AT_PROMPT.into();
    w.pass(
        &mut led,
        &tmux,
        &activity,
        &core,
        NOW_MS + 15_000,
        NOW_SECS + 15,
    )
    .await;
    *tmux.gone.borrow_mut() = true;
    for i in 0..3 {
        w.pass(
            &mut led,
            &tmux,
            &activity,
            &core,
            NOW_MS + 30_000 + i,
            NOW_SECS + 30,
        )
        .await;
    }
    let verbs = tmux.verbs();
    assert!(verbs.len() > 5, "the watch never looked: {verbs:?}");
    for verb in &verbs {
        assert!(
            READ_VERBS.contains(&verb.as_str()),
            "the watch asked an adopted pane's tmux `{verb}`: {:?}",
            tmux.calls.borrow()
        );
    }
}

#[tokio::test]
async fn a_watched_pane_on_a_real_server_stands_untouched_under_its_dialog() {
    let fixture =
        std::env::temp_dir().join(format!("fad-dialog-{}.txt", uuid::Uuid::new_v4().simple()));
    std::fs::write(&fixture, DIALOG).unwrap();
    let cmd = format!("cat {}; sleep 600", fixture.display());
    let Some(server) = Server::start(&[("ops", &cmd)]) else {
        return;
    };
    drawn(&server, "ops", "Do you want to proceed?");
    let sock = server.socket();
    let mut led = ledger();
    adopt(&mut led, &SystemTmux, &req(&sock, "ops", "ops"))
        .await
        .unwrap()
        .unwrap();
    let before = server.capture("ops");
    let (activity, core) = (Activities::new(), Told::default());
    let mut w = Watch::default();
    for i in 0..3 {
        let seen = w
            .pass(
                &mut led,
                &SystemTmux,
                &activity,
                &core,
                NOW_MS + i,
                NOW_SECS,
            )
            .await;
        assert!(
            matches!(seen[0].health, Some(Health::Stuck { source: "pane", .. })),
            "{seen:?}"
        );
    }
    assert!(server.has("ops"), "the watch ended the adopted session");
    assert_eq!(
        server.capture("ops"),
        before,
        "the watch typed into or redrew the adopted pane"
    );
    let _ = std::fs::remove_file(&fixture);
}

// ---- criterion 3 -------------------------------------------------------------------------------

fn pane() -> AdoptedPane {
    AdoptedPane {
        socket_path: "/tmp/tmux-1000/roto".into(),
        pane_id: "%0".into(),
    }
}

#[tokio::test]
async fn a_hook_event_from_the_adopted_pane_is_heard_and_one_from_a_pane_nobody_adopted_is_refused()
{
    let tmux = Fake::showing(AT_PROMPT);
    let mut led = ledger();
    let activity = Activities::new();
    let names = HookNames::default();

    let refused = record_event(&led, &activity, &pane(), "Stop", &names, None)
        .unwrap()
        .expect_err("an event from a pane nobody adopted was recorded");
    assert_eq!(refused.code(), "SESSION_NOT_ADOPTED", "{refused}");
    assert!(refused.to_string().contains("%0"), "{refused}");
    assert!(activity.get(&activity_key("roto")).is_none());

    adopted(&mut led, &tmux).await;
    let inside: BTreeSet<u32> = [1, 4242, 5000].into();
    let (name, doing) = record_event(
        &led,
        &activity,
        &pane(),
        "UserPromptSubmit",
        &names,
        Some(&inside),
    )
    .unwrap()
    .expect("the adopted pane's own event was refused");
    assert_eq!((name.as_str(), doing), ("roto", Doing::Working));

    let outside: BTreeSet<u32> = [1, 77].into();
    let refused = record_event(&led, &activity, &pane(), "Stop", &names, Some(&outside))
        .unwrap()
        .expect_err("an event from outside the adopted pane was recorded");
    assert_eq!(refused.code(), "SESSION_EVENT_NOT_FROM_PANE");
    let other = AdoptedPane {
        pane_id: "%9".into(),
        ..pane()
    };
    assert_eq!(
        record_event(&led, &activity, &other, "Stop", &names, None)
            .unwrap()
            .unwrap_err()
            .code(),
        "SESSION_NOT_ADOPTED"
    );
}

#[tokio::test]
async fn the_hooks_and_the_pane_reach_core_in_the_master_pane_s_shape() {
    let tmux = Fake::showing(WORKING);
    let mut led = ledger();
    adopted(&mut led, &tmux).await;
    let activity = Activities::new();
    record_event(
        &led,
        &activity,
        &pane(),
        "UserPromptSubmit",
        &HookNames::default(),
        None,
    )
    .unwrap()
    .unwrap();
    let core = Told::default();
    let mut w = Watch::default();
    let now = agent_activity::now_ms();
    w.pass(&mut led, &tmux, &activity, &core, now, NOW_SECS)
        .await;
    let sent = core.reports.borrow()[0][0].clone();
    assert_eq!(sent.state, "alive");
    assert_eq!(sent.attach_command, "tmux -L roto attach -t roto-crm");
    assert_eq!(
        (sent.name.as_str(), sent.role.as_str(), sent.folder.as_str()),
        ("roto", "ops", "/home/dev/forge/projects/forge-core")
    );
    assert_eq!(sent.pane.as_ref().map(|p| p.doing), Some("working"));
    assert!(
        sent.last_activity_ago_ms.is_some_and(|a| a < 60_000),
        "{sent:?}"
    );
    let body = runner_transport::adopted::report_body(&[sent]);
    assert_eq!(body["sessions"][0]["pane"]["doing"], "working");
    assert_eq!(
        body["sessions"][0]["attachCommand"],
        "tmux -L roto attach -t roto-crm"
    );

    // the prompt at rest and the hooks' Stop: waiting on its operator
    *tmux.screen.borrow_mut() = AT_PROMPT.into();
    record_event(
        &led,
        &activity,
        &pane(),
        "Stop",
        &HookNames::default(),
        None,
    )
    .unwrap()
    .unwrap();
    let seen = w
        .pass(&mut led, &tmux, &activity, &core, now + 1, NOW_SECS)
        .await;
    assert_eq!(seen[0].health, Some(Health::WaitingPrompt));
    assert_eq!(core.reports.borrow().len(), 2, "a moved state was not sent");
    let seen = w
        .pass(&mut led, &tmux, &activity, &core, now + 2, NOW_SECS)
        .await;
    assert_eq!(seen[0].health, Some(Health::WaitingPrompt));
    assert_eq!(
        core.reports.borrow().len(),
        2,
        "an unchanged state was sent again at once"
    );
}

#[test]
fn the_hook_names_its_pane_from_tmux_s_own_variables() {
    assert_eq!(
        AdoptedPane::of_env(Some("/tmp/tmux-1000/roto,31337,0"), Some("%3")),
        Some(AdoptedPane {
            socket_path: "/tmp/tmux-1000/roto".into(),
            pane_id: "%3".into()
        })
    );
    assert_eq!(AdoptedPane::of_env(None, Some("%3")), None);
    assert_eq!(AdoptedPane::of_env(Some("/s,1,0"), None), None);
    assert_eq!(AdoptedPane::of_env(Some(",1,0"), Some("%3")), None);
}

// ---- criterion 4 -------------------------------------------------------------------------------

#[tokio::test]
async fn a_dialog_that_closes_clears_stuck_on_the_next_look_though_the_hooks_last_said_permission()
{
    let tmux = Fake::showing(DIALOG);
    let mut led = ledger();
    adopted(&mut led, &tmux).await;
    let activity = Activities::new();
    record_event(
        &led,
        &activity,
        &pane(),
        "PermissionRequest",
        &HookNames::default(),
        None,
    )
    .unwrap()
    .unwrap();
    let core = Told::default();
    let mut w = Watch::default();

    let seen = w
        .pass(&mut led, &tmux, &activity, &core, NOW_MS, NOW_SECS)
        .await;
    match &seen[0].health {
        Some(Health::Stuck { dialog, source }) => {
            assert_eq!(*source, "pane");
            assert!(
                dialog.contains("Bash command") && dialog.contains("proceed"),
                "{dialog}"
            );
        }
        other => panic!("a dialog on screen read {other:?}"),
    }
    assert_eq!(core.reports.borrow()[0][0].state, "stuck");

    // the dialog was answered by a person: the screen shows the prompt, the hooks still read
    // awaiting_permission until the session's next turn boundary
    *tmux.screen.borrow_mut() = AT_PROMPT.into();
    assert_eq!(
        activity.get(&activity_key("roto")).unwrap().doing(),
        Doing::AwaitingPermission
    );
    let seen = w
        .pass(&mut led, &tmux, &activity, &core, NOW_MS + 15_000, NOW_SECS)
        .await;
    assert_eq!(
        seen[0].health,
        Some(Health::WaitingPrompt),
        "a dialog gone from the screen still read stuck"
    );
    let last = core.reports.borrow().last().unwrap()[0].clone();
    assert_eq!((last.state, last.dialog), ("waiting_prompt", None));
}

#[test]
fn a_screen_that_cannot_be_read_falls_back_to_the_hooks_dialog() {
    let a = Activities::new();
    let h = a.record(
        "k",
        Report {
            event: Event::PermissionRequested,
            at: 1,
            subject: None,
            conversation: None,
            transcript: None,
        },
    );
    assert!(matches!(
        health(&PaneRead::Unread("x".into()), Some(&h)),
        Health::Stuck {
            source: "hooks",
            ..
        }
    ));
    assert_eq!(
        health(
            &PaneRead::Seen {
                screen: AT_PROMPT.into(),
                idle: None
            },
            Some(&h)
        ),
        Health::WaitingPrompt
    );
}

// ---- criteria 5 and 6 --------------------------------------------------------------------------

#[tokio::test]
async fn a_pane_that_exits_reads_gone_and_stays_gone() {
    let tmux = Fake::showing(AT_PROMPT);
    let mut led = ledger();
    adopted(&mut led, &tmux).await;
    *tmux.gone.borrow_mut() = true;
    let (activity, core) = (Activities::new(), Told::default());
    let mut w = Watch::default();
    for i in 0..2 {
        let seen = w
            .pass(
                &mut led,
                &tmux,
                &activity,
                &core,
                NOW_MS + i * RESEND_EVERY_MS,
                NOW_SECS,
            )
            .await;
        assert!(matches!(seen[0].health, Some(Health::Gone(_))), "{seen:?}");
    }
    assert!(core.reports.borrow().iter().all(|r| r[0].state == "gone"));
    assert_eq!(
        led.adopted_sessions().unwrap().len(),
        1,
        "a gone session was dropped"
    );
}

#[tokio::test]
async fn a_release_is_told_as_released_without_a_look_at_the_pane_then_forgotten() {
    let tmux = Fake::showing(AT_PROMPT);
    let mut led = ledger();
    adopted(&mut led, &tmux).await;
    led.release_adopted("roto").unwrap().unwrap();
    let calls_before = tmux.calls.borrow().len();
    let activity = Activities::new();

    let down = Told {
        refuse: true,
        ..Told::default()
    };
    let mut w = Watch::default();
    w.pass(&mut led, &tmux, &activity, &down, NOW_MS, NOW_SECS)
        .await;
    assert_eq!(
        led.adopted_sessions().unwrap().len(),
        1,
        "a release core never heard was forgotten"
    );

    let core = Told::default();
    let seen = w
        .pass(&mut led, &tmux, &activity, &core, NOW_MS + 1, NOW_SECS)
        .await;
    assert_eq!(seen[0].health, None);
    assert_eq!(
        tmux.calls.borrow().len(),
        calls_before,
        "a released pane was looked at"
    );
    let told = core.reports.borrow()[0][0].clone();
    assert_eq!((told.state, told.dialog), ("released", None));
    assert!(
        led.adopted_sessions().unwrap().is_empty(),
        "the told release was kept"
    );
    w.pass(
        &mut led,
        &tmux,
        &activity,
        &core,
        NOW_MS + RESEND_EVERY_MS * 2,
        NOW_SECS,
    )
    .await;
    assert_eq!(core.reports.borrow().len(), 1, "an empty box was reported");
}
