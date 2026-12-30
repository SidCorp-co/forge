//! Starting, resuming, stopping and respawning a background session, and the settings file it
//! reads.
//!
//! Measured on 2.1.322 (ISS-1268, logs in `~/forge-local-docs/iss1268-chat-channels/bt/`):
//! - `claude --bg` exits 0 whatever it did; what it did is in what it printed. A started session
//!   prints `backgrounded · <id> · <name>`; an untrusted directory prints `Workspace not trusted`.
//! - `--session-id` is ignored under `--bg`: the session's id is read back from the roster.
//! - The session is claimed by a process Claude Code's background service pre-started, so it runs
//!   with the SERVICE's environment, not the launcher's. What one session needs (its project, its
//!   capability, its `PATH`) goes in its settings file's `env`, which its tools see. The launcher
//!   runs with a scrubbed environment, so a service it happens to start carries nothing of this
//!   daemon's.
//! - A stopped background session resumed WITH flags starts a copy under a new id ("keeps its own
//!   saved options"); resumed with none, it continues itself with its saved options, the settings
//!   path among them, and re-reads that file. A running one resumed starts a copy either way.

use std::path::{Path, PathBuf};
use std::time::Duration;

use super::roster;

/// What `claude --bg` and its siblings may take before the box stops waiting.
const COMMAND_WITHIN: Duration = Duration::from_secs(60);
/// How long a started session may take to appear in the roster with its full id.
const LISTED_WITHIN: Duration = Duration::from_secs(20);

/// The launcher's own environment: these and nothing else of this daemon's.
const KEPT_ENV: &[&str] = &[
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "LC_ALL",
    "XDG_RUNTIME_DIR",
    "XDG_CONFIG_HOME",
    "CLAUDE_CONFIG_DIR",
    "PATH",
];

/// Claude Code's own updater off, in the session's environment (C1: the runner owns the version).
pub const UPDATER_OFF: (&str, &str) = ("DISABLE_AUTOUPDATER", "1");

/// A session to start fresh: everything it is started with.
#[derive(Debug, Clone, Default)]
pub struct BgLaunch {
    pub name: String,
    /// Only the servers `mcp_config` names: a room agent's checkout `.mcp.json` would otherwise
    /// hold it on a startup dialog (measured in a room, ISS-1268 BR `a2d`).
    pub strict_mcp: bool,
    pub cwd: PathBuf,
    /// The runner-written settings file ([`write_settings`]).
    pub settings: PathBuf,
    pub permission_mode: String,
    pub model: Option<String>,
    pub mcp_config: Option<PathBuf>,
    pub plugin_dirs: Vec<PathBuf>,
    pub append_system_prompt: Option<String>,
    /// A conversation that is not a background session yet, continued under its own id: a
    /// stopped background one is woken by [`resume`] instead, which takes no flags.
    pub resume: Option<String>,
    /// Its first turn, as its own user turn.
    pub prompt: Option<String>,
}

/// The text of a launch, written to files beside its settings: `claude --bg` takes the system
/// prompt and the first turn as a file path, never as argv text (ISS-2234: a master that
/// inherited many runs carried a brief past `ARG_MAX` and every exec died `E2BIG`, 43 placements
/// in a row).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Carried {
    /// The file `--append-system-prompt-file` reads.
    pub append: Option<PathBuf>,
    /// The file the first turn tells the session to read.
    pub prompt: Option<PathBuf>,
}

impl Carried {
    /// Take the files back: a start that failed leaves nothing of the launch behind.
    pub fn remove(&self) {
        for p in [&self.append, &self.prompt].into_iter().flatten() {
            let _ = std::fs::remove_file(p);
        }
    }
}

/// The first turn a session whose brief is a file starts with.
fn prompt_pointer(path: &Path) -> String {
    format!(
        "Your brief for this first turn is the file {}. It was written by the forge-runner that \
         placed you, for you alone. Read it in full now and act on it as the message that \
         started you.",
        path.display()
    )
}

impl BgLaunch {
    /// The flags alone, carrying no text: what a launch is told apart by (`launch_identity`).
    /// Starting a session goes through [`BgLaunch::argv_with`], which refuses text argv would hold.
    pub fn argv(&self) -> Vec<String> {
        self.flags(&Carried::default())
    }

    /// Write the launch's system prompt and first turn to files beside its settings, owner-only.
    pub fn carry(&self) -> Result<Carried, String> {
        let dir = self.settings.parent().ok_or(
            "[BG_LAUNCH_NO_CARRY_DIR] a settings path with no directory to carry the brief in",
        )?;
        let mut carried = Carried::default();
        let put = |suffix: &str, text: Option<&str>| -> Result<Option<PathBuf>, String> {
            let Some(text) = text.filter(|t| !t.is_empty()) else {
                return Ok(None);
            };
            let path = dir.join(format!("{}.{suffix}", self.name));
            write_private(&path, text.as_bytes()).map_err(|e| {
                format!(
                    "[BG_LAUNCH_CARRY_UNWRITTEN] the {suffix} of {} could not be written to {}: {e}; it is not put on the command line instead",
                    self.name,
                    path.display()
                )
            })?;
            Ok(Some(path))
        };
        carried.append = put(
            "append-system-prompt.md",
            self.append_system_prompt.as_deref(),
        )?;
        match put("prompt.md", self.prompt.as_deref()) {
            Ok(p) => carried.prompt = p,
            Err(e) => {
                carried.remove();
                return Err(e);
            }
        }
        Ok(carried)
    }

    /// The argv of a start: text the launch holds travels in `carried`'s files, and a launch
    /// whose text was not carried is refused by name, never put on the command line.
    pub fn argv_with(&self, carried: &Carried) -> Result<Vec<String>, String> {
        let holds = |t: &Option<String>| t.as_deref().is_some_and(|t| !t.is_empty());
        if (holds(&self.append_system_prompt) && carried.append.is_none())
            || (holds(&self.prompt) && carried.prompt.is_none())
        {
            return Err(format!(
                "[BG_LAUNCH_TEXT_NOT_CARRIED] {} holds a system prompt or first turn that was not written to a file, and text on the command line is refused: past ARG_MAX the exec dies `Argument list too long`",
                self.name
            ));
        }
        Ok(self.flags(carried))
    }

    fn flags(&self, carried: &Carried) -> Vec<String> {
        let mut a: Vec<String> = vec![
            "--bg".into(),
            "--name".into(),
            self.name.clone(),
            "--permission-mode".into(),
            self.permission_mode.clone(),
            "--settings".into(),
            self.settings.to_string_lossy().into_owned(),
        ];
        for dir in &self.plugin_dirs {
            a.push("--plugin-dir".into());
            a.push(dir.to_string_lossy().into_owned());
        }
        if let Some(m) = self.model.as_deref().filter(|m| !m.is_empty()) {
            a.push("--model".into());
            a.push(m.into());
        }
        if let Some(p) = &self.mcp_config {
            a.push("--mcp-config".into());
            a.push(p.to_string_lossy().into_owned());
            if self.strict_mcp {
                a.push("--strict-mcp-config".into());
            }
        }
        if let Some(f) = &carried.append {
            a.push("--append-system-prompt-file".into());
            a.push(f.to_string_lossy().into_owned());
        }
        if let Some(id) = self.resume.as_deref().filter(|s| !s.is_empty()) {
            a.push("--resume".into());
            a.push(id.into());
        }
        if let Some(f) = &carried.prompt {
            a.push("--".into());
            a.push(prompt_pointer(f));
        }
        a
    }

    /// Start it, and read back the session it became; a copy it started is stopped first.
    pub async fn start(&self) -> Result<Started, String> {
        let carried = self.carry()?;
        let started = async {
            let said = claude(&self.argv_with(&carried)?, Some(&self.cwd)).await?;
            answered(&said, &self.name, self.resume.is_some())
                .await?
                .listed()
                .await
        }
        .await;
        if started.is_err() {
            carried.remove();
        }
        started
    }
}

/// A session `claude --bg` said it started or woke.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Started {
    /// The short id `attach`, `stop` and `respawn` take.
    pub id: String,
    /// The conversation's id; empty until [`Started::listed`] reads it from the roster.
    pub session_id: String,
    pub said: String,
}

impl Started {
    /// This session with its full id, read from the roster once it is listed AND a process runs
    /// it: a session `claude --bg` named that the roster lists with no process ended at once, and
    /// a start that stopped there looked placed while nothing ran (ISS-2259).
    async fn listed(self) -> Result<Self, String> {
        await_live(self, LISTED_WITHIN, Duration::from_millis(500), || {
            roster::list_all()
        })
        .await
    }
}

/// Poll `read` until the roster lists `started` with a live process, or `within` passes: the
/// failure names whether the session never appeared or appeared and ended, with the roster's
/// own state for it, so a placement never ends without a cause (ISS-2259).
async fn await_live<F, Fut>(
    mut started: Started,
    within: Duration,
    step: Duration,
    mut read: F,
) -> Result<Started, String>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<Vec<roster::BgSession>, roster::RosterError>>,
{
    let deadline = std::time::Instant::now() + within;
    let mut seen_ended: Option<String> = None;
    let mut unread: Option<String> = None;
    loop {
        match read().await {
            Ok(all) => {
                if let Some(s) = all.iter().find(|s| s.id.as_deref() == Some(&started.id)) {
                    if s.is_live() {
                        started.session_id = s.session_id.clone();
                        return Ok(started);
                    }
                    seen_ended = Some(format!(
                        "state {}, status {}",
                        s.state.as_deref().unwrap_or("unknown"),
                        s.status.as_deref().unwrap_or("unknown")
                    ));
                }
            }
            Err(e) => unread = Some(e.to_string()),
        }
        if std::time::Instant::now() >= deadline {
            let why = match (seen_ended, unread) {
                (Some(ended), _) => format!(
                    "the session {} was listed with no process running it ({ended}): it ended as it started",
                    started.id
                ),
                (None, Some(e)) => format!(
                    "no session appeared in {}s: the roster could not be read: {e}",
                    within.as_secs()
                ),
                (None, None) => format!("no session appeared in {}s", within.as_secs()),
            };
            return Err(format!("[BG_SESSION_UNLISTED] {why}"));
        }
        tokio::time::sleep(step).await;
    }
}

/// What `said`, the output of a `claude --bg` for the session named `name`, says it did. A copy
/// is refused by name: two sessions would then hold one master's conversation.
pub fn started_from(said: &str, name: &str, resuming: bool) -> Result<Started, String> {
    if said.contains("started a copy") {
        return Err(format!(
            "[BG_RESUME_COPIED] Claude Code started a copy of {name}'s conversation instead of \
             continuing it: {}",
            said.trim()
        ));
    }
    let line = said
        .lines()
        .find_map(|l| l.trim().strip_prefix("backgrounded \u{b7} "));
    if said.trim().is_empty() {
        return Err(format!(
            "[BG_SESSION_UNSTARTED] `claude --bg{}` for {name} exited 0 and printed nothing, so \
             no session was started",
            if resuming { " --resume" } else { "" }
        ));
    }
    let Some(line) = line else {
        return Err(format!(
            "[BG_SESSION_UNSTARTED] `claude --bg{}` for {name} did not say it backgrounded a \
             session: {}",
            if resuming { " --resume" } else { "" },
            said.trim()
        ));
    };
    let id = line.split(" \u{b7} ").next().unwrap_or_default().trim();
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(format!(
            "[BG_SESSION_UNSTARTED] `claude --bg` printed no session id for {name}: {}",
            said.trim()
        ));
    }
    Ok(Started {
        id: id.to_string(),
        session_id: String::new(),
        said: said.trim().to_string(),
    })
}

/// The short id of the copy `said` says Claude Code started instead of continuing a
/// conversation: `Some(None)` where it says it started one and names no id this can read.
pub fn copy_in(said: &str) -> Option<Option<String>> {
    if !said.contains("started a copy") {
        return None;
    }
    let named = said.split("started a copy as ").nth(1).map(|rest| {
        rest.chars()
            .take_while(char::is_ascii_alphanumeric)
            .collect::<String>()
    });
    let printed = said
        .lines()
        .find_map(|l| l.trim().strip_prefix("backgrounded \u{b7} "))
        .and_then(|l| l.split(" \u{b7} ").next())
        .map(|id| id.trim().to_string());
    Some(
        named
            .into_iter()
            .chain(printed)
            .find(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric())),
    )
}

/// Stop the copy `id` with `stop`, and answer for it gone by the roster `live` reads after: a
/// stop that did not take is said, never read as taken (ISS-1208).
pub(crate) async fn stop_copy<S, L>(id: &str, stop: S, live: L) -> Result<(), String>
where
    S: std::future::Future<Output = Result<(), String>>,
    L: std::future::Future<Output = Result<Vec<roster::BgSession>, roster::RosterError>>,
{
    let stopped = stop.await;
    let said = stopped.err().map(|e| format!(" ({e})")).unwrap_or_default();
    match live.await {
        Ok(all)
            if all
                .iter()
                .any(|s| s.id.as_deref() == Some(id) && s.is_live()) =>
        {
            Err(format!("it still runs after `claude stop {id}`{said}"))
        }
        Ok(_) => Ok(()),
        Err(e) => Err(format!(
            "whether it still runs after `claude stop {id}` could not be read{said}: {e}"
        )),
    }
}

/// The refusal a copy is answered with, once the stop of it was tried: `BG_RESUME_COPIED` where
/// the copy is gone, `BG_COPY_LEFT_RUNNING` where two sessions still hold one conversation.
pub fn copy_refusal(
    said: &str,
    name: &str,
    copy: Option<&str>,
    stopped: Result<(), String>,
) -> String {
    let said = said.trim();
    match (copy, stopped) {
        (Some(id), Ok(())) => format!(
            "[BG_RESUME_COPIED] Claude Code started a copy of {name}'s conversation instead of \
             continuing it, and the copy {id} was stopped at once: {said}"
        ),
        (Some(id), Err(why)) => format!(
            "[BG_COPY_LEFT_RUNNING] Claude Code started a copy {id} of {name}'s conversation \
             instead of continuing it, and it could not be stopped: {why}. Two sessions hold one \
             conversation until `claude stop {id}` ends the copy: {said}"
        ),
        (None, _) => format!(
            "[BG_COPY_LEFT_RUNNING] Claude Code started a copy of {name}'s conversation instead \
             of continuing it and named no id this box can stop it by: {said}"
        ),
    }
}

/// What `said` says this box started, with a copy it reports stopped before it is refused.
async fn answered(said: &str, name: &str, resuming: bool) -> Result<Started, String> {
    let Some(copy) = copy_in(said) else {
        return started_from(said, name, resuming);
    };
    let stopped = match copy.as_deref() {
        Some(id) => stop_copy(id, stop(id), roster::list()).await,
        None => Err("no id".into()),
    };
    Err(copy_refusal(said, name, copy.as_deref(), stopped))
}

/// Continue the stopped background session `session_id` in `cwd`, with the options it was
/// started with: its settings file is re-read, so a caller rewrites that file first.
pub async fn resume(session_id: &str, name: &str, cwd: &Path) -> Result<Started, String> {
    let said = claude(
        &["--bg".into(), "--resume".into(), session_id.into()],
        Some(cwd),
    )
    .await?;
    let mut s = answered(&said, name, true).await?;
    s.session_id = session_id.to_string();
    Ok(s)
}

/// Stop the session `id`; its conversation is kept.
pub async fn stop(id: &str) -> Result<(), String> {
    claude(&["stop".into(), id.into()], None).await.map(drop)
}

/// Take the ended session `id` off the background list; its conversation is kept, and
/// `claude --resume` still finds it ([`super::prune`]).
pub async fn rm(id: &str) -> Result<(), String> {
    claude(&["rm".into(), id.into()], None).await.map(drop)
}

/// Restart the session `id` on the installed Claude Code, keeping its conversation.
pub async fn respawn(id: &str) -> Result<String, String> {
    claude(&["respawn".into(), id.into()], None).await
}

/// What the session `id` printed lately (`claude logs`).
pub async fn logs(id: &str) -> Result<String, String> {
    claude(&["logs".into(), id.into()], None).await
}

/// Run `claude <args>` with the launcher's scrubbed environment, its output answered whole.
async fn claude(args: &[String], cwd: Option<&Path>) -> Result<String, String> {
    let cmd = claude_command(args, cwd, scope_prefix().as_deref());
    output(cmd, args.first().map_or("", String::as_str)).await
}

/// The memory a daemon's scope may hold before systemd kills in it (ISS-2194): the share of the
/// box's RAM, or `infinity`, read from `FORGE_CLAUDE_SCOPE_MEMORY_MAX`. The default leaves the
/// rest of the box (this runner, the panes unit, the database) alive when sessions run away; a
/// 107.2G peak on one shared cgroup with no cap OOM-killed the whole daemon on 2026-12-22.
const SCOPE_MEMORY_MAX_DEFAULT: &str = "70%";
const SCOPE_TASKS_MAX: &str = "50%";

/// The `systemd-run` words that put a launched `claude` in a transient scope of its own, outside
/// this runner's service cgroup: a restart of the runner's unit (`KillMode=control-group`) then
/// ends only the runner, not the background daemon `claude --bg` starts nor the sessions it
/// hosts (ISS-2194). `None` where there is no user systemd (macOS, Windows, a bare container):
/// the command runs as a child of the runner, as before.
fn scope_prefix() -> Option<Vec<String>> {
    // a test never creates a scope on the box it runs on
    if !cfg!(target_os = "linux") || cfg!(test) {
        return None;
    }
    let bin = which::which("systemd-run").ok()?;
    let runtime = std::env::var_os("XDG_RUNTIME_DIR")?;
    if !Path::new(&runtime).join("systemd").exists() {
        return None;
    }
    let max = std::env::var("FORGE_CLAUDE_SCOPE_MEMORY_MAX")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| SCOPE_MEMORY_MAX_DEFAULT.to_string());
    Some(scope_words(&bin.to_string_lossy(), &max))
}

fn scope_words(systemd_run: &str, memory_max: &str) -> Vec<String> {
    vec![
        systemd_run.into(),
        "--user".into(),
        "--scope".into(),
        "--collect".into(),
        "--quiet".into(),
        "--description=forge claude background daemon".into(),
        format!("--property=MemoryMax={memory_max}"),
        format!("--property=TasksMax={SCOPE_TASKS_MAX}"),
        "--".into(),
    ]
}

/// The command for `claude <args>`: behind `scope` (the `systemd-run` words) where there is one.
fn claude_command(
    args: &[String],
    cwd: Option<&Path>,
    scope: Option<&[String]>,
) -> tokio::process::Command {
    let claude = super::claude_bin();
    let mut cmd = match scope {
        Some([first, rest @ ..]) => {
            let mut c = tokio::process::Command::new(first);
            c.args(rest).arg(&claude);
            c
        }
        _ => tokio::process::Command::new(&claude),
    };
    cmd.args(args)
        .env_clear()
        .envs(
            KEPT_ENV
                .iter()
                .filter_map(|k| Some((*k, std::env::var_os(k)?))),
        )
        .env(UPDATER_OFF.0, UPDATER_OFF.1)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    cmd
}

/// What `cmd`, a `claude <verb> …`, printed, answered whole once it exits 0 within
/// [`COMMAND_WITHIN`].
pub(crate) async fn output(mut cmd: tokio::process::Command, verb: &str) -> Result<String, String> {
    let out = tokio::time::timeout(COMMAND_WITHIN, cmd.output())
        .await
        .map_err(|_| format!("`claude {verb}` did not end within {COMMAND_WITHIN:?}"))?
        .map_err(|e| {
            format!(
                "`claude {verb}` could not be run: {e} (io error kind: {:?})",
                e.kind()
            )
        })?;
    let said = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stderr),
        String::from_utf8_lossy(&out.stdout)
    );
    if !out.status.success() {
        return Err(match said.trim() {
            "" => format!("`claude {verb}` exited {} and printed nothing", out.status),
            said => format!("`claude {verb}` exited {}: {said}", out.status),
        });
    }
    Ok(said)
}

/// The settings a background session reads, as the runner writes them: peer messages taken
/// under bypass, no worktree isolation, the plugins this launch turns off, the permission relay
/// hooks ([`super::relay`]), and the session's own environment.
pub fn settings_doc(
    env: &[(String, String)],
    plugins_off: &[String],
    relay_hooks: Option<serde_json::Value>,
) -> serde_json::Value {
    let mut env_map: serde_json::Map<String, serde_json::Value> = env
        .iter()
        .map(|(k, v)| (k.clone(), serde_json::Value::String(v.clone())))
        .collect();
    env_map.insert(UPDATER_OFF.0.into(), UPDATER_OFF.1.into());
    let mut doc = serde_json::json!({
        "crossSessionInbound": "accept",
        "worktree": { "bgIsolation": "none" },
        "env": env_map,
    });
    if !plugins_off.is_empty() {
        doc["enabledPlugins"] = plugins_off
            .iter()
            .map(|id| (id.clone(), serde_json::Value::Bool(false)))
            .collect::<serde_json::Map<_, _>>()
            .into();
    }
    if let Some(hooks) = relay_hooks {
        doc["hooks"] = hooks;
        // the checkout-wide PermissionRequest hook then answers nothing beside the relay (ISS-1268 B3)
        let (key, on) = super::relay::RELAY_ENV;
        doc["env"][key] = on.into();
    }
    doc
}

/// Where the settings of the session named `name` are kept: this runner's own directory, read
/// by this user alone, at one path for the session's life, since a resume re-reads it there.
pub fn settings_path(name: &str) -> Result<PathBuf, String> {
    let dir = runner_platform::config::base_dir()
        .map_err(|e| format!("this runner's directory: {e}"))?
        .join("bg-sessions");
    Ok(dir.join(format!("{name}.settings.json")))
}

/// Write `body` to `path`, readable by this user alone, creating its directory.
pub(crate) fn write_private(path: &Path, body: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    #[cfg(unix)]
    {
        use std::io::Write as _;
        use std::os::unix::fs::OpenOptionsExt as _;
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(path)?;
        f.write_all(body)
    }
    #[cfg(not(unix))]
    std::fs::write(path, body)
}

/// Write `doc` to `path`, owner-only: it carries the session's capability.
pub fn write_settings(path: &Path, doc: &serde_json::Value) -> Result<(), String> {
    let dir = path.parent().ok_or("a settings path with no directory")?;
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let tmp = path.with_extension("json.tmp");
    let body = serde_json::to_vec_pretty(doc).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::io::Write as _;
        use std::os::unix::fs::OpenOptionsExt as _;
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)
            .map_err(|e| format!("{}: {e}", tmp.display()))?;
        f.write_all(&body)
            .map_err(|e| format!("{}: {e}", tmp.display()))?;
    }
    #[cfg(not(unix))]
    std::fs::write(&tmp, &body).map_err(|e| format!("{}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("{}: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bg(id: &str, pid: Option<u32>) -> roster::BgSession {
        roster::BgSession {
            id: Some(id.into()),
            session_id: format!("full-{id}"),
            cwd: None,
            kind: Some("background".into()),
            name: None,
            pid,
            status: Some("idle".into()),
            state: Some("done".into()),
            waiting_for: None,
            started_at: None,
        }
    }

    fn started(id: &str) -> Started {
        Started {
            id: id.into(),
            session_id: String::new(),
            said: String::new(),
        }
    }

    const TICK: Duration = Duration::from_millis(5);

    #[tokio::test]
    async fn a_session_listed_with_no_process_is_a_placement_failure_naming_it() {
        let err = await_live(started("ab12"), Duration::from_millis(30), TICK, || async {
            Ok(vec![bg("ab12", None)])
        })
        .await
        .unwrap_err();
        assert!(err.starts_with("[BG_SESSION_UNLISTED] "), "{err}");
        assert!(err.contains("no process running it"), "{err}");
    }

    #[tokio::test]
    async fn a_session_that_never_appears_says_no_session_appeared_in_the_bound() {
        let err = await_live(started("ab12"), Duration::from_millis(30), TICK, || async {
            Ok(vec![])
        })
        .await
        .unwrap_err();
        assert_eq!(err, "[BG_SESSION_UNLISTED] no session appeared in 0s");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_start_that_fails_printing_nothing_says_it_printed_nothing() {
        let mut silent = tokio::process::Command::new("sh");
        silent.args(["-c", "exit 1"]);
        let err = output(silent, "--bg").await.unwrap_err();
        assert_eq!(
            err,
            "`claude --bg` exited exit status: 1 and printed nothing"
        );
        let mut said = tokio::process::Command::new("sh");
        said.args(["-c", "echo nope >&2; exit 1"]);
        let err = output(said, "--bg").await.unwrap_err();
        assert_eq!(err, "`claude --bg` exited exit status: 1: nope");
        let e = started_from("", "forge-master-p", false).unwrap_err();
        assert!(
            e.starts_with("[BG_SESSION_UNSTARTED]") && e.contains("printed nothing"),
            "{e}"
        );
    }

    #[tokio::test]
    async fn a_session_that_gets_its_process_late_is_placed() {
        let n = std::sync::atomic::AtomicU32::new(0);
        let got = await_live(started("ab12"), Duration::from_secs(2), TICK, || {
            let live = n.fetch_add(1, std::sync::atomic::Ordering::SeqCst) >= 2;
            async move { Ok(vec![bg("ab12", live.then_some(77))]) }
        })
        .await
        .unwrap();
        assert_eq!(got.session_id, "full-ab12");
    }

    #[test]
    fn a_claude_command_starts_with_the_systemd_run_scope_wrapper_where_there_is_one() {
        let words = scope_words("/usr/bin/systemd-run", "70%");
        let args = vec!["--bg".to_string(), "--name".to_string(), "m".to_string()];
        let cmd = claude_command(&args, None, Some(&words));
        let std = cmd.as_std();
        assert_eq!(std.get_program(), "/usr/bin/systemd-run");
        let got: Vec<String> = std
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(&got[..3], ["--user", "--scope", "--collect"]);
        assert!(got.contains(&"--property=MemoryMax=70%".to_string()));
        let sep = got.iter().position(|a| a == "--").expect("a separator");
        assert_eq!(
            &got[sep + 2..],
            args.as_slice(),
            "claude's own args follow it"
        );
    }

    #[test]
    fn without_a_scope_the_command_is_claude_itself() {
        let args = vec!["stop".to_string(), "x".to_string()];
        let cmd = claude_command(&args, None, None);
        let std = cmd.as_std();
        assert_ne!(std.get_program(), "systemd-run");
        let got: Vec<String> = std
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(got, args);
    }

    #[test]
    fn a_started_session_is_read_from_what_claude_printed_and_a_refusal_by_its_words() {
        let said = "Starting background service…\nbackgrounded \u{b7} a1afa5a5 \u{b7} forge-master-p\n  claude agents             list sessions\n";
        assert_eq!(
            started_from(said, "forge-master-p", false).unwrap().id,
            "a1afa5a5"
        );
        let woke = "note: woke session a1afa5a5 with its saved options (--name).\nbackgrounded \u{b7} a1afa5a5 \u{b7} forge-master-p (idle \u{2014} send a prompt to start)\n";
        assert_eq!(
            started_from(woke, "forge-master-p", true).unwrap().id,
            "a1afa5a5"
        );
        let untrusted = "Workspace not trusted. Run `claude` in /x once and accept the trust prompt, then retry.\n";
        let e = started_from(untrusted, "forge-master-p", false).unwrap_err();
        assert!(
            e.starts_with("[BG_SESSION_UNSTARTED]") && e.contains("not trusted"),
            "{e}"
        );
        let copy = "note: session a1afa5a5 is already running in the background, so this started a copy as 0eb283e6.\nbackgrounded \u{b7} 0eb283e6 \u{b7} forge-master-p\n";
        let e = started_from(copy, "forge-master-p", true).unwrap_err();
        assert!(e.starts_with("[BG_RESUME_COPIED]"), "{e}");
    }

    #[test]
    fn the_settings_carry_inbound_peer_messages_the_session_env_and_the_updater_off() {
        let doc = settings_doc(
            &[("FORGE_PROJECT_ID".into(), "p1".into())],
            &["forge@forge-local".into()],
            None,
        );
        assert_eq!(doc["crossSessionInbound"], "accept");
        assert_eq!(doc["worktree"]["bgIsolation"], "none");
        assert_eq!(doc["env"]["FORGE_PROJECT_ID"], "p1");
        assert_eq!(doc["env"]["DISABLE_AUTOUPDATER"], "1");
        assert_eq!(doc["enabledPlugins"]["forge@forge-local"], false);
        assert!(doc.get("hooks").is_none());
        assert!(doc["env"].get("FORGE_PERMISSION_RELAY").is_none());
        let relayed = settings_doc(
            &[],
            &[],
            Some(serde_json::json!({ "PermissionRequest": [] })),
        );
        assert_eq!(
            relayed["env"]["FORGE_PERMISSION_RELAY"], "1",
            "a relayed session's checkout-wide hook would deny beside its relay"
        );
    }

    #[test]
    fn a_launch_names_the_session_and_ends_its_flags_before_the_prompt() {
        let l = BgLaunch {
            name: "forge-master-p".into(),
            cwd: "/co".into(),
            settings: "/r/s.json".into(),
            permission_mode: "bypassPermissions".into(),
            model: Some("opus".into()),
            plugin_dirs: vec!["/plug".into()],
            prompt: Some("--not-a-flag brief".into()),
            ..BgLaunch::default()
        };
        let c = Carried {
            prompt: Some("/r/forge-master-p.prompt.md".into()),
            append: Some("/r/forge-master-p.append-system-prompt.md".into()),
        };
        let a = l.argv_with(&c).unwrap();
        assert_eq!(&a[..3], ["--bg", "--name", "forge-master-p"]);
        assert!(a.windows(2).any(|w| w == ["--plugin-dir", "/plug"]));
        assert_eq!(a[a.len() - 2], "--");
        assert!(a[a.len() - 1].contains("/r/forge-master-p.prompt.md"));
        assert!(
            !a.iter().any(|x| x.contains("--not-a-flag brief")),
            "the brief's text is on the command line: {a:?}"
        );
        let refused = l.argv_with(&Carried::default()).unwrap_err();
        assert!(
            refused.starts_with("[BG_LAUNCH_TEXT_NOT_CARRIED]"),
            "{refused}"
        );
    }
}

#[cfg(all(test, unix))]
#[path = "copy_tests.rs"]
mod copy_tests;
