//! A resident session by its name (`forge-master-<slug>`, `forge-chat-<slug>`): whether it runs,
//! which process, which incarnation, its end, its placement and a message into it. The questions
//! the box used to ask tmux of a pane, asked of the roster.

use runner_platform::proc::start_ticks;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::launch::{self, BgLaunch, Started};
use super::peer::{self, Priority, Receipt, Refused};
use super::prune;
use super::roster::{self, BgSession, RosterError};

/// How long a woken session's live record may take to appear before a message to it is refused.
const RECORD_WITHIN: Duration = Duration::from_secs(15);

/// What the roster says of the session named `name`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Presence {
    /// A process runs it.
    Alive(BgSession),
    /// The roster was read and no process runs a session by that name.
    Gone,
    /// The roster could not be read, so nothing here says it ended.
    Unanswered(String),
}

pub async fn presence(name: &str) -> Presence {
    let read = listed(name).await;
    let mut seen = SEEN
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    match &read {
        Presence::Alive(s) => {
            if let Some((pid, start)) = s.pid.and_then(|p| Some((p, start_ticks(p)?))) {
                seen.insert(name.to_string(), (pid, start));
            }
        }
        Presence::Gone => {
            if let Some((pid, start)) = seen.get(name) {
                if start_ticks(*pid).as_ref() == Some(start) {
                    return Presence::Unanswered(format!(
                        "the session list leaves {name} out while its process {pid} still runs"
                    ));
                }
                seen.remove(name);
            }
        }
        Presence::Unanswered(_) => {}
    }
    read
}

static SEEN: std::sync::LazyLock<std::sync::Mutex<HashMap<String, (u32, String)>>> =
    std::sync::LazyLock::new(Default::default);

async fn listed(name: &str) -> Presence {
    match roster::list().await {
        Ok(all) => roster::named(&all, name)
            .filter(|s| s.is_live())
            .map_or(Presence::Gone, |s| Presence::Alive(s.clone())),
        Err(RosterError(why)) => Presence::Unanswered(why),
    }
}

/// Whether a process runs the session named `name`; an unread roster answers `false`.
pub async fn alive(name: &str) -> bool {
    matches!(presence(name).await, Presence::Alive(_))
}

/// The process that runs it.
pub async fn pid(name: &str) -> Option<u32> {
    match presence(name).await {
        Presence::Alive(s) => s.pid,
        _ => None,
    }
}

/// Which incarnation runs under `name`, equal only to itself: the conversation, the process
/// and when the session started. A respawn is a new incarnation of the same conversation.
pub async fn incarnation(name: &str) -> Option<String> {
    match presence(name).await {
        Presence::Alive(s) => Some(incarnation_of(&s)),
        _ => None,
    }
}

/// When the process running `name` started, on the wall clock in milliseconds. The roster writes
/// `startedAt` as epoch milliseconds; a value under 10^11 can only be epoch seconds and is read so.
pub async fn started_at_ms(name: &str) -> Option<i64> {
    match presence(name).await {
        Presence::Alive(s) => started_ms_of(&s),
        _ => None,
    }
}

pub fn started_ms_of(s: &BgSession) -> Option<i64> {
    s.started_at
        .filter(|t| *t > 0)
        .map(|t| if t < 100_000_000_000 { t * 1000 } else { t })
}

pub fn incarnation_of(s: &BgSession) -> String {
    format!(
        "{}:{}:{}",
        s.session_id,
        s.pid.unwrap_or(0),
        s.started_at.unwrap_or(0)
    )
}

/// Stop every live session named `name`, and answer for none running after: a stop that did not
/// take is said, never read as taken (ISS-1208). Each session stopped is then taken off the
/// background list, its conversation kept ([`super::prune`], ISS-2382).
pub async fn kill(name: &str) -> Result<(), String> {
    let all = roster::list().await.map_err(|e| e.to_string())?;
    let live: Vec<&BgSession> = all
        .iter()
        .filter(|s| s.is_background() && s.is_live() && s.name.as_deref() == Some(name))
        .collect();
    let mut refused = Vec::new();
    let mut stopped = Vec::new();
    for s in live {
        if let Some(id) = s.id.as_deref() {
            if let Err(e) = launch::stop(id).await {
                refused.push(format!("{id}: {e}"));
            }
            stopped.push(id.to_string());
        }
    }
    match listed(name).await {
        Presence::Gone => {
            SEEN.lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .remove(name);
            remove_stopped(name, &stopped).await;
            Ok(())
        }
        Presence::Alive(s) => Err(format!(
            "[BG_STOP_REFUSED] {name} still runs as {} after `claude stop`{}",
            s.id.unwrap_or_default(),
            if refused.is_empty() {
                String::new()
            } else {
                format!(": {}", refused.join("; "))
            }
        )),
        Presence::Unanswered(why) => Err(format!(
            "whether {name} still runs after `claude stop` could not be read: {why}"
        )),
    }
}

/// Take the sessions `stopped` off the background list once the roster reads them ended. The
/// session is gone either way, so a roster that cannot be read here is said, not returned.
async fn remove_stopped(name: &str, stopped: &[String]) {
    if stopped.is_empty() {
        return;
    }
    match roster::list_all().await {
        Ok(all) => {
            prune::remove(&prune::ended(&all, stopped), |id| async move {
                launch::rm(&id).await
            })
            .await;
        }
        Err(e) => tracing::warn!(
            "[master] {name}: its stopped sessions {} stay on the background list: {e}",
            stopped.join(", ")
        ),
    }
}

/// Take every ended entry named `name` off the background list but the conversation `keep`'s
/// ([`super::prune::stale`]), and answer the roster as it stands after.
pub(crate) async fn sweep(name: &str, keep: Option<&str>) -> Result<Vec<BgSession>, RosterError> {
    let all = roster::list_all().await?;
    let gone = prune::remove(&prune::stale(&all, name, keep), |id| async move {
        launch::rm(&id).await
    })
    .await
    .removed;
    Ok(all
        .into_iter()
        .filter(|s| !s.id.as_ref().is_some_and(|id| gone.contains(id)))
        .collect())
}

/// What became of one message to the session named `name`.
#[derive(Debug)]
pub enum Delivery {
    /// Its receipt stands in the session's transcript.
    Delivered(Receipt),
    /// The roster was read and no process runs a session by that name.
    Gone,
    /// Neither: refused by name, nothing typed anywhere.
    Refused(Refused),
}

/// Send `text` into the session named `name`.
pub async fn deliver(name: &str, text: &str, priority: Priority) -> Delivery {
    let s = match presence(name).await {
        Presence::Alive(s) => s,
        Presence::Gone => return Delivery::Gone,
        Presence::Unanswered(why) => {
            return Delivery::Refused(Refused::NoLiveProcess(format!(
                "the roster could not say whether {name} runs: {why}"
            )))
        }
    };
    match peer::send(&s.session_id, text, priority).await {
        Ok(r) => {
            forget_unconfirmed(name);
            Delivery::Delivered(r)
        }
        Err(Refused::Unconfirmed(said)) => {
            Delivery::Refused(Refused::Unconfirmed(unconfirmed_said(name, &said, &s)))
        }
        Err(e) => Delivery::Refused(e),
    }
}

/// Why a live session takes no message yet, from what the roster says of it: the cause a bare
/// "no line naming it" never gave (ISS-2258).
pub fn unconfirmed_cause(s: &BgSession) -> String {
    match (s.waiting(), s.status.as_deref()) {
        (Some(w), _) => format!(
            "it waits on {w}, and a session blocked on a person takes no message until that is answered"
        ),
        (None, Some("busy")) => "it is busy mid-turn, and a message sent `next` is taken when that turn ends".into(),
        (None, Some("idle")) => "it is idle yet wrote no line naming the message: its transcript is not where this box reads it, or its peer socket took the frame and dropped it".into(),
        (None, other) => format!(
            "its roster status is {}, which this box reads as neither taking nor refusing a message",
            other.unwrap_or("not given")
        ),
    }
}

static UNCONFIRMED_SAID: std::sync::Mutex<Vec<(String, String)>> =
    std::sync::Mutex::new(Vec::new());

fn forget_unconfirmed(name: &str) {
    UNCONFIRMED_SAID
        .lock()
        .expect("unconfirmed poisoned")
        .retain(|(n, _)| n != name);
}

/// The unconfirmed refusal for `name`, naming its cause in full the first time it stands and
/// as one short line each time after, until a delivery to it is confirmed.
fn unconfirmed_said(name: &str, said: &str, s: &BgSession) -> String {
    let cause = unconfirmed_cause(s);
    let mut held = UNCONFIRMED_SAID.lock().expect("unconfirmed poisoned");
    if held.iter().any(|(n, c)| n == name && *c == cause) {
        return format!("{name} is still unconfirmed for the cause named before: {cause}");
    }
    held.retain(|(n, _)| n != name);
    held.push((name.to_string(), cause.clone()));
    format!("{said}; cause: {cause}")
}

/// [`deliver`] to a conversation just woken: its live record may take a moment to be written.
pub async fn deliver_when_up(session_id: &str, text: &str, priority: Priority) -> Delivery {
    let deadline = std::time::Instant::now() + RECORD_WITHIN;
    loop {
        match peer::send(session_id, text, priority).await {
            Ok(r) => return Delivery::Delivered(r),
            Err(Refused::NoLiveProcess(_)) if std::time::Instant::now() < deadline => {
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
            Err(e) => return Delivery::Refused(e),
        }
    }
}

/// Settings env that keeps a master's fixed load small (ISS-1633): `ENABLE_TOOL_SEARCH` defers
/// every MCP tool behind a search so only the ones the pass calls are loaded, and the account's
/// claude.ai connectors (a store, documents, mail, meetings) are not attached to a pane that
/// serves one project through the servers that project declares in its own MCP config.
pub const MASTER_LOAD_ENV: &[(&str, &str)] = &[
    ("ENABLE_TOOL_SEARCH", "true"),
    ("ENABLE_CLAUDEAI_MCP_SERVERS", "false"),
];

/// `env` with [`MASTER_LOAD_ENV`] added where the project's own environment does not already
/// name the variable: a value the project set is the project's.
pub fn master_load_env(env: &[(String, String)]) -> Vec<(String, String)> {
    let mut out = env.to_vec();
    for (k, v) in MASTER_LOAD_ENV {
        if !out.iter().any(|(name, _)| name == k) {
            out.push(((*k).to_string(), (*v).to_string()));
        }
    }
    out
}

/// The model a pass on the tier `tier` is started on: the small model for `small`, and the box's
/// default (none named) for `large` and for a core that names no tier (REQ-122 BC-5).
pub fn model_for_tier(tier: Option<&str>) -> Option<&'static str> {
    match tier {
        Some("small") => Some("haiku"),
        _ => None,
    }
}

/// What a master is placed with.
pub struct Place<'a> {
    pub name: &'a str,
    pub cwd: &'a Path,
    /// Its own environment, which its settings file carries.
    pub env: &'a [(String, String)],
    pub mcp_config: Option<&'a Path>,
    pub plugin_dirs: &'a [PathBuf],
    pub plugins_off: &'a [String],
    /// The conversation it continues, where it has one.
    pub resume: Option<&'a str>,
    /// The `--model` it starts on, or `None` for the box's own default.
    pub model: Option<&'a str>,
    /// What it is told first: its launch prompt, or the first message of a woken conversation.
    pub brief: &'a str,
    /// What holds its conversation beyond its own turn, read before a tmux pane holding it is
    /// ended ([`super::cutover`]).
    pub work: &'a super::cutover::Work<'a>,
}

/// What [`place`] did.
#[derive(Debug)]
pub enum Placed {
    /// A session by the name already runs; nothing was started.
    AlreadyUp,
    /// A session was started, its brief its first turn.
    Started(Started),
    /// A stopped conversation was woken, and its brief sent as a message.
    Woken(Started, Delivery),
}

/// Place the master `p.name`: the pinned version checked, its settings written, and a stopped
/// background conversation woken where it has one, else a session started (resuming the
/// conversation where one is named).
pub async fn place(p: &Place<'_>) -> Result<Placed, String> {
    match presence(p.name).await {
        Presence::Alive(_) => {
            // what an earlier runner left listed goes now, not at this resident's next placement
            if let Err(e) = sweep(p.name, None).await {
                tracing::warn!("[master] {}: its ended sessions stay listed: {e}", p.name);
            }
            return Ok(Placed::AlreadyUp);
        }
        Presence::Unanswered(why) => {
            return Err(format!(
                "whether {} already runs could not be read, so none is started beside it: {why}",
                p.name
            ))
        }
        Presence::Gone => {}
    }
    super::version::ensure_pinned().await?;
    let settings = launch::settings_path(p.name)?;
    let hooks = super::relay::relay_hooks().ok_or_else(|| {
        format!(
            "[PERMISSION_RELAY_UNINSTALLABLE] this runner cannot name its own binary, so {} would \
             start with no permission relay and a prompt there would wait on nobody; it is not started",
            p.name
        )
    })?;
    let mut doc = launch::settings_doc(p.env, p.plugins_off, Some(hooks));
    deny_channel_reads(&mut doc);
    launch::write_settings(&settings, &doc)?;
    // the last step before a start: a pane ended here is resumed now, never left ended (ISS-1304)
    super::cutover::make_way(p.name, p.resume, p.work).await?;
    let mut launch = BgLaunch {
        name: p.name.to_string(),
        cwd: p.cwd.to_path_buf(),
        settings,
        permission_mode: "bypassPermissions".into(),
        mcp_config: p.mcp_config.map(Path::to_path_buf),
        plugin_dirs: p.plugin_dirs.to_vec(),
        prompt: Some(p.brief.to_string()),
        model: p.model.map(str::to_string),
        // what makes the owner's relayed word the owner's, and a teammate's "approved" nothing (B4)
        append_system_prompt: Some(super::relay::SESSION_AUTHORITY.to_string()),
        ..BgLaunch::default()
    };
    launch.resume = p.resume.map(str::to_string);
    begin(launch, p.resume, p.brief).await
}

/// Begin the resident `launch` names, its ended entries swept first: the stopped background
/// session holding `resume` woken with its saved options where the list still holds it, else
/// `launch` started, continuing `resume` under its own id where one is named (`claude --resume`
/// finds a conversation whose entry was removed).
pub(crate) async fn begin(
    launch: BgLaunch,
    resume: Option<&str>,
    brief: &str,
) -> Result<Placed, String> {
    let left = match (sweep(&launch.name, resume).await, resume) {
        (Ok(left), _) => left,
        (Err(e), Some(_)) => return Err(e.to_string()),
        (Err(e), None) => {
            tracing::warn!(
                "[master] {}: its ended sessions stay listed: {e}",
                launch.name
            );
            Vec::new()
        }
    };
    let stopped_bg =
        resume.is_some_and(|id| left.iter().any(|s| s.is_background() && s.session_id == id));
    if let (Some(id), true) = (resume, stopped_bg) {
        let woke = launch::resume(id, &launch.name, &launch.cwd).await?;
        let told = deliver_when_up(id, brief, Priority::Next).await;
        return Ok(Placed::Woken(woke, told));
    }
    launch.start().await.map(Placed::Started)
}

/// The latest background session named `name`, live or stopped: what its end is read from.
pub async fn session_named(name: &str) -> Result<BgSession, String> {
    let all = roster::list_all().await.map_err(|e| e.to_string())?;
    roster::named(&all, name)
        .cloned()
        .ok_or_else(|| format!("the roster holds no background session named {name}"))
}

/// Write what the background session `session` printed lately (`claude logs`) to `path`.
pub async fn keep_logs(session: &BgSession, path: &Path) -> Result<(), String> {
    let id = session.id.as_deref().ok_or_else(|| {
        format!(
            "session {} has no short id to read logs by",
            session.session_id
        )
    })?;
    let said = launch::logs(id).await?;
    std::fs::write(path, said).map_err(|e| format!("{}: {e}", path.display()))
}

/// Whether this box can host a resident session at all: a `claude` it can run.
pub fn host_available() -> bool {
    let bin = runner_platform::process::resolve_claude_bin();
    std::path::Path::new(bin).is_file() || which::which(bin).is_ok()
}

/// The launch a master is started with, as its placement inputs digest it: what changes it is
/// what makes a running master outdated.
pub fn launch_identity(
    mcp_config: Option<&Path>,
    plugin_dirs: &[PathBuf],
    plugins_off: &[String],
) -> Vec<String> {
    let mut argv = BgLaunch {
        permission_mode: "bypassPermissions".into(),
        mcp_config: mcp_config.map(Path::to_path_buf),
        plugin_dirs: plugin_dirs.to_vec(),
        ..BgLaunch::default()
    }
    .argv();
    argv.extend(plugins_off.iter().map(|p| format!("off:{p}")));
    argv.push(format!("crossSessionInbound:{}", "accept"));
    argv
}

fn deny_channel_reads(doc: &mut serde_json::Value) {
    doc["permissions"]["deny"] = serde_json::json!(["Read(~/.claude/channels/**)"]);
}

#[cfg(test)]
mod load_env_tests {
    use super::*;

    #[test]
    fn a_masters_settings_refuse_reading_channel_token_files() {
        let mut doc = serde_json::json!({ "env": {} });
        super::deny_channel_reads(&mut doc);
        assert_eq!(doc["permissions"]["deny"][0], "Read(~/.claude/channels/**)");
    }

    #[test]
    fn a_master_defers_its_tools_and_drops_account_connectors_unless_the_project_set_them() {
        let own = vec![("ENABLE_TOOL_SEARCH".to_string(), "auto".to_string())];
        let got = master_load_env(&own);
        assert!(got.contains(&("ENABLE_TOOL_SEARCH".to_string(), "auto".to_string())));
        assert!(!got.contains(&("ENABLE_TOOL_SEARCH".to_string(), "true".to_string())));
        assert!(got.contains(&(
            "ENABLE_CLAUDEAI_MCP_SERVERS".to_string(),
            "false".to_string()
        )));
        let empty = master_load_env(&[]);
        assert_eq!(empty.len(), MASTER_LOAD_ENV.len());
    }
}

#[cfg(test)]
mod tier_tests {
    use super::*;

    #[test]
    fn a_pass_that_only_reads_runs_on_the_small_model_and_every_other_on_the_boxs_default() {
        assert_eq!(model_for_tier(Some("small")), Some("haiku"));
        assert_eq!(model_for_tier(Some("large")), None);
        assert_eq!(model_for_tier(None), None);
    }
}

#[cfg(test)]
mod unconfirmed_tests {
    use super::*;

    fn session(status: &str, waiting_for: Option<&str>) -> BgSession {
        BgSession {
            id: Some("ab".into()),
            session_id: "s".into(),
            cwd: None,
            kind: Some("background".into()),
            name: None,
            pid: Some(1),
            status: Some(status.into()),
            state: None,
            waiting_for: waiting_for.map(Into::into),
            started_at: None,
        }
    }

    #[test]
    fn an_unconfirmed_nudge_names_its_cause_in_full_once_then_in_one_line() {
        let busy = session("busy", None);
        let first = unconfirmed_said("m-a", "message x stood 15s with no line", &busy);
        assert!(first.contains("busy mid-turn"), "{first}");
        assert!(first.starts_with("message x stood 15s"), "{first}");
        let again = unconfirmed_said("m-a", "message y stood 15s with no line", &busy);
        assert!(
            again.contains("still unconfirmed for the cause named before"),
            "{again}"
        );
        assert!(!again.contains("stood 15s"), "{again}");
        // another cause is a new thing to say, in full
        let waiting = session("waiting", Some("permission prompt"));
        let other = unconfirmed_said("m-a", "message z stood 15s with no line", &waiting);
        assert!(
            other.contains("permission prompt") && other.contains("stood 15s"),
            "{other}"
        );
        // a confirmed delivery resets: the next one says it in full again
        forget_unconfirmed("m-a");
        assert!(unconfirmed_said("m-a", "m", &busy).contains("cause: it is busy"));
    }
}

#[cfg(all(test, target_os = "linux"))]
#[path = "resident_prune_tests.rs"]
mod prune_tests;

#[cfg(all(test, target_os = "linux"))]
mod unlisted_tests {
    use super::*;
    use crate::bg_session::fake_claude::FakeClaude;

    fn roster_of(name: &str, pid: u32) -> String {
        format!(
            r#"[{{"pid":{pid},"id":"ab12","kind":"background","sessionId":"s-1","name":"{name}","status":"busy"}}]"#
        )
    }

    #[tokio::test]
    async fn a_session_left_out_of_the_list_is_not_gone_while_its_process_runs() {
        let mut process = std::process::Command::new("sleep")
            .arg("60")
            .spawn()
            .unwrap();
        let name = "forge-master-unlisted";
        let fake = FakeClaude::new("unlisted", &roster_of(name, process.id()));
        assert!(matches!(presence(name).await, Presence::Alive(_)));
        fake.roster("[]");
        match presence(name).await {
            Presence::Unanswered(why) => assert!(why.contains(&process.id().to_string()), "{why}"),
            _ => panic!("a session whose process runs read as gone or alive"),
        }
        process.kill().unwrap();
        process.wait().unwrap();
        assert!(matches!(presence(name).await, Presence::Gone));
    }
}
