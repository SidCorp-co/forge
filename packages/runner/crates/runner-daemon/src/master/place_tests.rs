//! Every placement try ends in one line naming its outcome (ISS-2283 criterion 43): sid-growth
//! was re-placed about 166 times in nine hours and only 2 tries said why they ended.

use super::*;
use tracing::field::{Field, Visit};
use tracing::{span, Event, Level, Metadata, Subscriber};

/// What the daemon said while a closure ran: the same lines the journal gets, kept in order.
#[derive(Clone, Default)]
struct Said(Arc<Mutex<Vec<(Level, String)>>>);

struct Message(String);

impl Visit for Message {
    fn record_debug(&mut self, field: &Field, value: &dyn std::fmt::Debug) {
        if field.name() == "message" {
            self.0 = format!("{value:?}");
        }
    }
}

impl Subscriber for Said {
    fn enabled(&self, _: &Metadata<'_>) -> bool {
        true
    }
    fn new_span(&self, _: &span::Attributes<'_>) -> span::Id {
        span::Id::from_u64(1)
    }
    fn record(&self, _: &span::Id, _: &span::Record<'_>) {}
    fn record_follows_from(&self, _: &span::Id, _: &span::Id) {}
    fn event(&self, event: &Event<'_>) {
        let mut m = Message(String::new());
        event.record(&mut m);
        let level = *event.metadata().level();
        self.0.lock().expect("said poisoned").push((level, m.0));
    }
    fn enter(&self, _: &span::Id) {}
    fn exit(&self, _: &span::Id) {}
}

/// The lines about `slug` that `f` said, and what it returned.
fn said_about<T>(slug: &str, f: impl FnOnce() -> T) -> (Vec<(Level, String)>, T) {
    let said = Said::default();
    let out = tracing::subscriber::with_default(said.clone(), f);
    let prefix = format!("[master] {slug}: ");
    let lines = said.0.lock().expect("said poisoned").clone();
    let lines = lines
        .into_iter()
        .filter(|(_, l)| l.starts_with(&prefix))
        .collect();
    (lines, out)
}

const SLUG: &str = "sid-growth";
const NAME: &str = "forge-master-sid-growth";

fn scratch() -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("forge-place-said-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("scratch dir");
    dir
}

/// One start try that refused with `detail`: a capability minted for it, the start refused.
fn a_start_refused(
    m: &Arc<Masters>,
    dir: &std::path::Path,
    detail: &str,
) -> (Vec<(Level, String)>, PaneState) {
    let tokens = session_tokens::SessionTokens::at(dir.join("tokens.json"));
    let session = master_api::MasterSession {
        session_id: "s-1".into(),
        name: NAME.into(),
    };
    let token = tokens.mint("s-1", "p", SLUG, NAME).expect("mint");
    let kept = Ok(dir.join("master"));
    said_about(SLUG, || {
        start_refused(
            m,
            ("p", SLUG, NAME),
            Some(&tokens),
            (&session, &token),
            detail,
            kept,
        )
    })
}

fn the_one_failure(lines: &[(Level, String)], try_n: u32) -> String {
    assert_eq!(
        lines.len(),
        1,
        "try {try_n} must end in exactly one line naming its outcome, and said {lines:#?}"
    );
    let (level, line) = &lines[0];
    assert_eq!(*level, Level::ERROR, "{line}");
    assert!(line.contains("placement failed: "), "try {try_n}: {line}");
    line.clone()
}

#[test]
fn a_start_whose_session_never_appears_ends_every_try_in_one_failure_line_naming_it() {
    let (m, dir) = (Arc::new(Masters::new()), scratch());
    let detail = "[BG_SESSION_UNLISTED] no session appeared in 30s";
    for try_n in 1..=3 {
        let (lines, pane) = a_start_refused(&m, &dir, detail);
        assert_eq!(pane, PaneState::Absent);
        let line = the_one_failure(&lines, try_n);
        assert!(line.contains("no session appeared in 30s"), "{line}");
        assert!(
            line.contains(&format!("attempt {try_n} of {SPAWN_ATTEMPTS_MAX}")),
            "{line}"
        );
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_start_that_fails_printing_nothing_says_it_printed_nothing_once_per_try() {
    let (m, dir) = (Arc::new(Masters::new()), scratch());
    let detail = "`claude --bg` exited exit status: 1 and printed nothing";
    for try_n in 1..=2 {
        let (lines, _) = a_start_refused(&m, &dir, detail);
        let line = the_one_failure(&lines, try_n);
        assert!(
            line.contains("exited exit status: 1 and printed nothing"),
            "{line}"
        );
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_try_at_the_bound_says_the_escalation_in_its_one_line() {
    let (m, dir) = (Arc::new(Masters::new()), scratch());
    let mut last = String::new();
    for try_n in 1..=SPAWN_ATTEMPTS_MAX {
        let (lines, _) =
            a_start_refused(&m, &dir, "[BG_SESSION_UNLISTED] no session appeared in 30s");
        last = the_one_failure(&lines, try_n);
    }
    assert!(
        last.contains("ESCALATION") && last.contains("restarted"),
        "{last}"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_refusal_before_the_start_is_said_on_every_try_not_only_when_it_changes() {
    let m = Arc::new(Masters::new());
    for try_n in 1..=3 {
        let why = Unplaced::CapabilityUnminted {
            detail: "the token map is read-only".into(),
        };
        let (lines, pane) = said_about(SLUG, || placement_failed(&m, "p", SLUG, why));
        assert_eq!(pane, PaneState::Absent);
        let line = the_one_failure(&lines, try_n);
        assert!(line.contains("the token map is read-only"), "{line}");
    }
    // a start the gate withholds is a try too, said every sweep the gate holds it
    m.note_spawn_failed(
        "p",
        SLUG,
        NAME,
        "[BG_SESSION_UNLISTED] no session appeared in 30s",
        master_limit::now_unix(),
    );
    for try_n in 1..=2 {
        let why = start_withheld(&m, "p").expect("the gate withholds the next start");
        let (lines, _) = said_about(SLUG, || placement_failed(&m, "p", SLUG, why));
        let line = the_one_failure(&lines, try_n);
        assert!(line.contains("next attempt is not before"), "{line}");
    }
}
