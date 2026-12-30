use std::cell::RefCell;

use super::*;

/// One notice as core took it: session, text, needs, by, answer.
type Raised = (String, String, Option<String>, String, String);

/// Core as the test plants it: what each notice carried, and whether a limit report is refused.
#[derive(Default)]
struct Told {
    raised: RefCell<Vec<Raised>>,
    limits: RefCell<Vec<Option<u64>>>,
    refuse_limit: bool,
}

impl LimitReporter for Told {
    async fn usage_limit(
        &self,
        resets: Option<u64>,
        _: &str,
    ) -> runner_platform::error::Result<()> {
        if self.refuse_limit {
            return Err(runner_platform::error::Error::Other("core is down".into()));
        }
        self.limits.borrow_mut().push(resets);
        Ok(())
    }
}

impl Core for Told {
    async fn raised(&self, p: &SessionPrompt<'_>) -> Result<(), String> {
        self.raised.borrow_mut().push((
            p.session.into(),
            p.text.into(),
            p.needs.map(str::to_string),
            p.by.into(),
            p.answer.into(),
        ));
        Ok(())
    }
}

/// Screens as the test draws them: what `read` shows, and what stands after each key.
#[derive(Default)]
struct Drawn {
    before: HashMap<String, String>,
    after: String,
    pressed: Vec<(String, Keys)>,
    unreadable: bool,
}

impl Screens for Drawn {
    async fn read(&mut self, id: &str) -> Result<String, String> {
        if self.unreadable {
            return Err("attach refused".into());
        }
        Ok(self.before.get(id).cloned().unwrap_or_default())
    }

    async fn press(&mut self, id: &str, keys: Keys) -> Result<String, String> {
        self.pressed.push((id.to_string(), keys));
        Ok(self.after.clone())
    }

    fn done(&mut self, _: &str) {}
}

const RM: &str = "────────────────────────────────────────\n Bash command\n   X=$PWD/a; rm -rf \"$X/sub\"\n   Dangerous rm operation on possibly-empty variable path\n Do you want to proceed?\n ❯ 1. Yes\n   2. No, and tell Claude what to do differently (esc)\n";
const UNKNOWN: &str = "────────────────────────────────────────\n A brand new dialog nobody has met\n ❯ 1. Accept everything\n   2. Decline\n";

fn session(id: &str, name: &str, waiting_for: Option<&str>) -> BgSession {
    serde_json::from_value(serde_json::json!({
        "id": id, "sessionId": format!("{id}-full"), "kind": "background", "name": name,
        "pid": 7, "status": if waiting_for.is_some() { "waiting" } else { "busy" },
        "waitingFor": waiting_for,
    }))
    .unwrap()
}

fn needs(_: &str) -> JobState {
    JobState {
        detail: None,
        needs: Some("approve Bash: rm -rf $X/sub".into()),
    }
}

fn placed(name: &str) -> Option<String> {
    (name == "forge-master-p").then(|| "proj-1".to_string())
}

fn on(config_dir: Option<&Path>) -> Box_<'_> {
    Box_ {
        version: "2.1.322",
        config_dir,
        job: &needs,
        project: &placed,
        parked_after: Duration::ZERO,
    }
}

#[tokio::test]
async fn a_pending_waiting_for_is_answered_from_the_catalog_and_raised_naming_the_session() {
    let roster = [
        session("aaaa1111", "forge-master-p", Some("permission prompt")),
        session("bbbb2222", "forge-master-q", None),
        session("cccc3333", "forge-chat-r", Some("permission prompt")),
    ];
    let mut screens = Drawn {
        before: HashMap::from([("aaaa1111".into(), RM.into())]),
        after: "❯ ".into(),
        ..Drawn::default()
    };
    let core = Told::default();
    let mut w = PromptWatch::default();
    let out = w.over(&roster, &on(None), &mut screens, &core).await;
    assert_eq!(out.len(), 1, "only the waiting master is answered: {out:?}");
    assert_eq!(
        screens.pressed,
        vec![("aaaa1111".to_string(), Keys::Escape)]
    );
    let raised = core.raised.borrow().clone();
    assert_eq!(raised.len(), 1, "the prompt was not raised on Forge");
    let (session, text, needs, by, answer) = &raised[0];
    assert_eq!(session, "forge-master-p");
    assert!(text.contains("Dangerous rm operation"), "{text}");
    assert_eq!(needs.as_deref(), Some("approve Bash: rm -rf $X/sub"));
    assert_eq!((by.as_str(), answer.as_str()), ("catalog", "Escape"));
    let again = w.over(&roster, &on(None), &mut screens, &core).await;
    assert_eq!(again.len(), 1);
    assert_eq!(
        core.raised.borrow().len(),
        1,
        "one standing prompt was told twice"
    );
    match &out[0] {
        Outcome::Answered {
            session,
            by,
            cleared,
            text,
            ..
        } => {
            assert_eq!(session, "forge-master-p");
            assert_eq!(*by, "catalog");
            assert!(cleared);
            assert!(text.contains("Dangerous rm operation"), "{text}");
        }
        o => panic!("{o:?}"),
    }
}

#[tokio::test]
async fn an_unknown_dialog_gets_escape_never_enter_and_a_screen_unread_gets_no_key() {
    let roster = [session(
        "aaaa1111",
        "forge-master-p",
        Some("permission prompt"),
    )];
    let mut screens = Drawn {
        before: HashMap::from([("aaaa1111".into(), UNKNOWN.into())]),
        after: "❯ ".into(),
        ..Drawn::default()
    };
    let core = Told::default();
    let out = PromptWatch::default()
        .over(&roster, &on(None), &mut screens, &core)
        .await;
    assert!(
        matches!(
            &out[0],
            Outcome::Answered {
                by: "safe",
                keys: Keys::Escape,
                ..
            }
        ),
        "{out:?}"
    );

    let mut screens = Drawn {
        unreadable: true,
        ..Drawn::default()
    };
    let out = PromptWatch::default()
        .over(&roster, &on(None), &mut screens, &core)
        .await;
    assert!(matches!(&out[0], Outcome::Unread { .. }), "{out:?}");
    assert!(
        screens.pressed.is_empty(),
        "a key was pressed on a screen nobody read"
    );
}

#[tokio::test]
async fn a_dialog_one_key_does_not_clear_is_told_stuck_and_keyed_no_more() {
    let mut watch = PromptWatch::default();
    let told = Told::default();
    let mut screens = Drawn {
        before: HashMap::from([("a1".to_string(), UNKNOWN.to_string())]),
        after: UNKNOWN.to_string(),
        ..Default::default()
    };
    let roster = [session("a1", "forge-master-p", Some("dialog open"))];
    let b = on(None);
    for _ in 0..3 {
        watch.over(&roster, &b, &mut screens, &told).await;
    }
    assert_eq!(
        screens.pressed.len(),
        1,
        "keyed again: {:?}",
        screens.pressed
    );
    let raised = told.raised.borrow();
    let stuck: Vec<_> = raised.iter().filter(|r| r.3 == "stuck").collect();
    assert_eq!(stuck.len(), 1, "told stuck once: {raised:?}");
    assert!(stuck[0].1.contains("A brand new dialog"));
    assert!(stuck[0].4.contains("claude attach a1"), "{}", stuck[0].4);
}

#[tokio::test]
async fn an_account_dialog_gets_no_key_and_is_told_stuck() {
    // Both screens as Claude Code 2.1.354 drew them on a box on 2026-12-27; the second defaults to Go Back.
    const SWITCHED: &str = " This session belongs to another account\n Started as    a@x.co (Org)\n Logged in as  b@x.co (Org)\n ❯ Exit Claude Code\n   Change login\n   Copy to b@x.co (Org) and continue\n enter to confirm · esc to exit\n";
    const COPY: &str = " Copy this session to b@x.co (Org)?\n Continuing this conversation in a new account shares its history, including the files that Claude read, with that account.\n   Continue\n ❯ Go Back\n enter to confirm · esc to cancel\n";
    for account in [SWITCHED, COPY] {
        let mut watch = PromptWatch::default();
        let told = Told::default();
        let mut screens = Drawn {
            before: HashMap::from([("a1".to_string(), account.to_string())]),
            after: "❯ ".into(),
            ..Default::default()
        };
        let roster = [session("a1", "forge-master-p", Some("dialog open"))];
        for _ in 0..3 {
            watch.over(&roster, &on(None), &mut screens, &told).await;
        }
        assert!(
            screens.pressed.is_empty(),
            "keyed {:?} on {account}",
            screens.pressed
        );
        let raised = told.raised.borrow();
        assert_eq!(raised.len(), 1, "{raised:?}");
        assert_eq!(raised[0].3, "stuck");
    }
}

#[tokio::test]
async fn an_unknown_dialog_that_comes_back_is_not_escaped_again() {
    let mut watch = PromptWatch::default();
    let told = Told::default();
    let mut screens = Drawn {
        before: HashMap::from([("a1".to_string(), UNKNOWN.to_string())]),
        after: "❯ ".into(),
        ..Default::default()
    };
    let waiting = [session("a1", "forge-master-p", Some("dialog open"))];
    let free = [session("a1", "forge-master-p", None)];
    watch.over(&waiting, &on(None), &mut screens, &told).await;
    watch.over(&free, &on(None), &mut screens, &told).await;
    watch.over(&waiting, &on(None), &mut screens, &told).await;
    assert_eq!(screens.pressed.len(), 1, "{:?}", screens.pressed);
    assert_eq!(
        told.raised
            .borrow()
            .iter()
            .filter(|r| r.3 == "stuck")
            .count(),
        1
    );
}

#[tokio::test]
async fn a_prompt_the_relay_holds_is_left_to_the_relay() {
    let dir = std::env::temp_dir().join(format!("forge-prompt-watch-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let roster = [session(
        "aaaa1111",
        "forge-master-p",
        Some("permission prompt"),
    )];
    permission_relay::mark_inflight(&dir, "aaaa1111-full", "q-1");
    let mut screens = Drawn {
        before: HashMap::from([("aaaa1111".into(), RM.into())]),
        ..Drawn::default()
    };
    let core = Told::default();
    let out = PromptWatch::default()
        .over(&roster, &on(Some(&dir)), &mut screens, &core)
        .await;
    assert!(out.is_empty() && screens.pressed.is_empty(), "{out:?}");
    permission_relay::clear_inflight(&dir, "aaaa1111-full");
    let out = PromptWatch::default()
        .over(&roster, &on(Some(&dir)), &mut screens, &core)
        .await;
    assert_eq!(
        out.len(),
        1,
        "a prompt with no relay holding it was left standing"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_usage_limit_list_is_core_s_before_any_key() {
    let screen = "────────────────────────────────────────\n You've hit your limit\n ❯ 1. Stop and wait for limit to reset\n   2. Wait here, then continue automatically at 3:40pm (Asia/Saigon)\n   3. Ask your admin\n";
    assert!(
        matches!(plan("2.1.322", screen), Plan::Limit { .. }),
        "{:?}",
        plan("2.1.322", screen)
    );
    assert_eq!(plan("2.1.322", "\n\n"), Plan::Unread);
}

fn pane(kind: &str, waiting_for: &str, state: &str) -> BgSession {
    serde_json::from_value(serde_json::json!({
        "sessionId": "2c755609-5774-477b-bbbc-7ea1277b9b0e", "kind": kind, "name": "roto-sidchat",
        "cwd": "/p/roto", "pid": 7, "status": "waiting", "waitingFor": waiting_for, "state": state,
    }))
    .unwrap()
}

#[tokio::test]
async fn an_interactive_pane_at_a_dialog_is_reported_stuck_once_and_gets_no_key() {
    let roster = [pane("interactive", "dialog open", "blocked")];
    let mut screens = Drawn::default();
    let core = Told::default();
    let mut w = PromptWatch::default();
    let out = w.over(&roster, &on(None), &mut screens, &core).await;
    assert!(matches!(&out[..], [Outcome::Stuck { .. }]), "{out:?}");
    w.over(&roster, &on(None), &mut screens, &core).await;
    let raised = core.raised.borrow().clone();
    assert_eq!(raised.len(), 1, "told once while it stands: {raised:?}");
    let (session, text, _, by, answer) = &raised[0];
    assert_eq!((session.as_str(), by.as_str()), ("roto-sidchat", "parked"));
    assert!(text.contains("/p/roto"), "{text}");
    assert!(
        answer.contains("claude --resume 2c755609-5774-477b-bbbc-7ea1277b9b0e"),
        "how to resume it: {answer}"
    );
    assert!(
        answer.chars().count() <= 200,
        "core refuses a longer answer"
    );
    assert!(screens.pressed.is_empty(), "no key: {:?}", screens.pressed);
}

#[tokio::test]
async fn a_pane_not_yet_at_the_parked_bound_or_waiting_on_something_else_is_not_reported() {
    let core = Told::default();
    let mut w = PromptWatch::default();
    let later = Box_ {
        parked_after: Duration::from_secs(3600),
        ..on(None)
    };
    let fresh = [pane("interactive", "dialog open", "blocked")];
    w.over(&fresh, &later, &mut Drawn::default(), &core).await;
    for s in [
        pane("interactive", "permission prompt", "blocked"),
        pane("interactive", "dialog open", "working"),
        pane("background", "dialog open", "blocked"),
    ] {
        w.over(&[s], &on(None), &mut Drawn::default(), &core).await;
    }
    assert!(
        core.raised.borrow().is_empty(),
        "{:?}",
        core.raised.borrow()
    );
}

/// ISS-2384 criterion 2: an operator's interactive session the box adopted waits on a dialog in
/// the roster like a master would, and the watcher that keys masters' dialogs presses nothing on
/// it, ever: an adopted pane is its operator's to answer.
#[tokio::test]
async fn an_adopted_interactive_session_waiting_on_a_dialog_is_never_keyed() {
    let adopted: BgSession = serde_json::from_value(serde_json::json!({
        "id": "r0t0", "sessionId": "r0t0-full", "kind": "interactive", "name": "roto",
        "pid": 7, "status": "waiting", "waitingFor": "permission prompt",
        "cwd": "/home/dev/forge/projects/forge-core",
    }))
    .unwrap();
    let mut screens = Drawn {
        before: HashMap::from([("r0t0".to_string(), RM.to_string())]),
        after: "❯ ".into(),
        ..Drawn::default()
    };
    let told = Told::default();
    let mut watch = PromptWatch::default();
    for _ in 0..3 {
        watch
            .over(
                std::slice::from_ref(&adopted),
                &on(None),
                &mut screens,
                &told,
            )
            .await;
    }
    assert!(
        screens.pressed.is_empty(),
        "the prompt watcher keyed an adopted session: {:?}",
        screens.pressed
    );
}
