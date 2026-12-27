//! The backstop under the permission relay (ISS-1268 B3, C2): a prompt standing on a resident
//! master's background session, read and answered within one watcher cycle, and told to Forge.
//!
//! Every [`EVERY`] the box reads `claude agents --json`. A master session that waits
//! (`waitingFor`, e.g. "permission prompt") or that Claude Code's own record calls "stuck on a
//! startup dialog" stood on something its relay hook never answered. The box attaches on a pty it
//! holds (`bg_session::prompt`), reads the dialog's exact text, and answers it: from the dialog
//! catalog where the pinned version's text is known, else with Escape, which closes a Claude Code
//! dialog without accepting it; one it does not end is told stuck. The usage-limit list is core's first, so it is
//! reported before Escape, as it always was. A screen the box cannot read gets no key at all. Each
//! answer is a line in the box's dialog record under the session's project, and Forge is told with
//! the session, the text, what the session says it needs, and the answer: never silent.
//!
//! A prompt the relay hook holds reads `waiting` / `permission prompt` in the roster the whole time
//! the hook waits on a person (measured on 2.1.322), so the box leaves a session whose relay marks
//! it in flight (`permission_relay::inflight`) to the relay: that prompt is on Forge already.
//!
//! An interactive pane (an assistant, a room bot, a setup session) has no short id to attach to:
//! one that stands at a dialog for [`PARKED_FOR`] is told to the box's owner once, with how to
//! resume it, and gets no key (ISS-2284).
//!
//! This replaces the keystroke refusal over the box's tmux panes (`terminal::deny`, ISS-280), which
//! served panes no master runs in any more.

mod usage_limit;
pub use usage_limit::{LimitReporter, NoCore};

use std::collections::HashMap;
use std::path::Path;
use std::time::{Duration, Instant};

use runner_core::agent_activity::now_ms;
use runner_core::dialog_answer::{self, Asked, Via};
use runner_core::permission_relay;
use runner_transport::master::{report_session_prompt, SessionPrompt};
use runner_transport::CoreClient;
use runner_workspace::bg_session::prompt::{self, JobState, Keys};
use runner_workspace::bg_session::{launch, roster, BgSession};
use runner_workspace::composer::{self, Standing};
use runner_workspace::terminal::MASTER_PREFIX;

/// How often the roster is read: a prompt is raised within seconds of standing.
pub const EVERY: Duration = Duration::from_secs(5);

/// How long an interactive pane stands at one dialog before nobody is taken to be answering it.
pub const PARKED_FOR: Duration = Duration::from_secs(5 * 60);

/// What the box tells core: the account's limit, and a dialog it answered.
#[expect(
    async_fn_in_trait,
    reason = "a test seam implemented only inside this workspace; no caller needs its future to be Send"
)]
pub trait Core: LimitReporter {
    async fn raised(&self, p: &SessionPrompt<'_>) -> Result<(), String>;
}

impl Core for CoreClient {
    async fn raised(&self, p: &SessionPrompt<'_>) -> Result<(), String> {
        report_session_prompt(self, p)
            .await
            .map_err(|e| e.to_string())
    }
}

/// A session's screen, as the box reads and answers it.
#[expect(
    async_fn_in_trait,
    reason = "a test seam implemented only inside this workspace; no caller needs its future to be Send"
)]
pub trait Screens {
    /// The screen of session `id` (its short id) as it stands.
    async fn read(&mut self, id: &str) -> Result<String, String>;
    /// Press `keys` on it, and answer the screen after.
    async fn press(&mut self, id: &str, keys: Keys) -> Result<String, String>;
    /// Let go of it.
    fn done(&mut self, id: &str);
}

/// The box's own pty, one attach per session read.
#[derive(Default)]
pub struct Pty {
    #[cfg(unix)]
    open: HashMap<String, prompt::Attached>,
}

/// No pseudo-terminal to attach on: every read is refused naming that, so a pass tells core it
/// could not read the prompt rather than pressing anything.
#[cfg(not(unix))]
impl Screens for Pty {
    async fn read(&mut self, id: &str) -> Result<String, String> {
        Err(format!(
            "{id}: a prompt is read on a pseudo-terminal, which this platform has no attach for"
        ))
    }

    async fn press(&mut self, id: &str, _: Keys) -> Result<String, String> {
        Err(format!("{id} is not attached"))
    }

    fn done(&mut self, _: &str) {}
}

#[cfg(unix)]
impl Screens for Pty {
    async fn read(&mut self, id: &str) -> Result<String, String> {
        let a = prompt::Attached::open(id)?;
        let a = self.open.entry(id.to_string()).or_insert(a);
        Ok(a.screen(prompt::SETTLE).await)
    }

    async fn press(&mut self, id: &str, keys: Keys) -> Result<String, String> {
        let a = self
            .open
            .get_mut(id)
            .ok_or_else(|| format!("{id} is not attached"))?;
        a.press(keys)?;
        Ok(a.screen(prompt::SETTLE).await)
    }

    fn done(&mut self, id: &str) {
        self.open.remove(id);
    }
}

/// What one pass did about one session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// Answered from the catalog or with Escape; `cleared` where the dialog went.
    Answered {
        session: String,
        text: String,
        by: &'static str,
        keys: Keys,
        cleared: bool,
    },
    /// Nothing was pressed: the screen could not be read, or the limit could not be reported.
    Unread {
        session: String,
        why: String,
    },
    Stuck {
        session: String,
        text: String,
    },
}

/// What the box decides to press on a screen, before it presses.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Plan {
    /// Nothing readable is drawn: press nothing.
    Unread,
    /// The account's usage-limit list: tell core, then Escape.
    Limit {
        reset: Option<String>,
    },
    Account {
        text: String,
    },
    /// A dialog: the catalog's answer, or Escape where it is unknown.
    Press {
        text: String,
        entry: Option<&'static prompt::Entry>,
    },
}

/// What to do about `screen` on Claude Code `version`.
pub fn plan(version: &str, screen: &str) -> Plan {
    let text = prompt::dialog_text(screen);
    if text.trim().is_empty() {
        return Plan::Unread;
    }
    if let Standing::UsageLimit { reset, .. } = composer::standing(screen) {
        return Plan::Limit { reset };
    }
    if account_dialog(&text) {
        return Plan::Account { text };
    }
    Plan::Press {
        entry: prompt::known(version, screen),
        text,
    }
}

/// What the box reads beside the roster: the Claude Code version, its own config dir, a
/// session's job record by its short id, and the project a session was placed for by its name.
pub struct Box_<'a> {
    pub version: &'a str,
    pub config_dir: Option<&'a Path>,
    pub job: &'a (dyn Fn(&str) -> JobState + Sync),
    pub project: &'a (dyn Fn(&str) -> Option<String> + Sync),
    pub parked_after: Duration,
}

/// The watcher, holding what it last raised per session so one standing prompt is told once.
#[derive(Default)]
pub struct PromptWatch {
    raised: HashMap<String, String>,
    held: HashMap<String, Held>,
    parked: HashMap<String, Instant>,
    unread_said: Option<String>,
}

const HELD_FOR: Duration = Duration::from_secs(10 * 60);

#[derive(Clone)]
struct Held {
    text: String,
    told: bool,
    at: Instant,
}

fn record(
    dir: &Path,
    project: Option<&str>,
    text: &str,
    entry: Option<&'static prompt::Entry>,
    line: &str,
) {
    let asked = Asked {
        tool: Some(entry.map_or("dialog", |e| e.name).to_string()),
        what: text.lines().next().map(str::to_string),
        agent: None,
        agent_type: None,
    };
    dialog_answer::record_line(dir, now_ms(), project, &asked, line, Via::Watcher);
}

fn account_dialog(text: &str) -> bool {
    let t = text.to_lowercase();
    [
        "session belongs to another",
        "change login",
        "copy this session to",
        "conversation in a new account",
        "select login method",
        "please run /login",
        "oauth token has expired",
    ]
    .iter()
    .any(|m| t.contains(m))
}

/// An interactive pane at a dialog it cannot leave by itself, as the roster names it.
fn parked(s: &BgSession) -> bool {
    s.kind.as_deref() == Some("interactive")
        && s.is_live()
        && s.status.as_deref() == Some("waiting")
        && s.waiting_for.as_deref() == Some("dialog open")
        && s.state.as_deref() == Some("blocked")
}

fn parked_key(s: &BgSession) -> String {
    format!("pane:{}", s.session_id)
}

/// A resident master's session that waits on something only a person or this box answers.
fn waiting<'a>(s: &'a BgSession, job: &JobState) -> Option<&'a str> {
    let ours = s
        .name
        .as_deref()
        .is_some_and(|n| n.starts_with(&format!("{MASTER_PREFIX}-")));
    if !(ours && s.is_background() && s.is_live()) {
        return None;
    }
    s.waiting()
        .or(job.stuck_at_startup().then_some("a startup dialog"))
}

/// The project a session was placed for: its settings file's `FORGE_PROJECT_ID`.
fn project_of(name: &str) -> Option<String> {
    let path = launch::settings_path(name).ok()?;
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    v["env"]["FORGE_PROJECT_ID"]
        .as_str()
        .filter(|p| !p.is_empty())
        .map(str::to_string)
}

impl PromptWatch {
    /// One pass over the roster as it stands.
    pub async fn pass(&mut self, core: &impl Core) -> Vec<Outcome> {
        let roster = match roster::list().await {
            Ok(r) => {
                self.unread_said = None;
                r
            }
            Err(e) => {
                let why = e.to_string();
                if self.unread_said.as_deref() != Some(&why) {
                    tracing::warn!("[prompt] {why}: no prompt on a master session was looked for");
                    self.unread_said = Some(why);
                }
                return Vec::new();
            }
        };
        let version = match runner_workspace::bg_session::version::pinned() {
            Some(v) => v,
            None => runner_workspace::bg_session::version::installed()
                .await
                .unwrap_or_default(),
        };
        let dir = runner_platform::config::config_dir();
        let box_ = Box_ {
            version: &version,
            config_dir: dir.as_deref(),
            job: &prompt::job_state,
            project: &project_of,
            parked_after: PARKED_FOR,
        };
        self.over(&roster, &box_, &mut Pty::default(), core).await
    }

    /// The pass over `roster`, with what the box reads, its screens and core given.
    pub async fn over(
        &mut self,
        roster: &[BgSession],
        b: &Box_<'_>,
        screens: &mut impl Screens,
        core: &impl Core,
    ) -> Vec<Outcome> {
        let (version, config_dir) = (b.version, b.config_dir);
        let mut out = Vec::new();
        let mut standing = Vec::new();
        for s in roster {
            if parked(s) {
                standing.push(parked_key(s));
                out.extend(self.tell_parked(s, b.parked_after, core).await);
                continue;
            }
            let (Some(id), Some(name)) = (s.id.as_deref(), s.name.as_deref()) else {
                continue;
            };
            let state = (b.job)(id);
            let Some(waits) = waiting(s, &state) else {
                continue;
            };
            standing.push(id.to_string());
            // the relay hook holds this prompt and answers it by its own timeout: never keyed over
            if config_dir.is_some_and(|d| permission_relay::inflight(d, &s.session_id)) {
                continue;
            }
            let o = self
                .answer(
                    id,
                    name,
                    waits,
                    &state,
                    (version, (b.project)(name)),
                    screens,
                    core,
                    config_dir,
                )
                .await;
            screens.done(id);
            out.push(o);
        }
        self.raised.retain(|id, _| standing.contains(id));
        self.parked.retain(|id, _| standing.contains(id));
        self.held
            .retain(|id, h| standing.contains(id) || h.at.elapsed() < HELD_FOR);
        out
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "one session's whole answer, read once"
    )]
    async fn answer(
        &mut self,
        id: &str,
        name: &str,
        waits: &str,
        state: &JobState,
        (version, project): (&str, Option<String>),
        screens: &mut impl Screens,
        core: &impl Core,
        config_dir: Option<&Path>,
    ) -> Outcome {
        let screen = match screens.read(id).await {
            Ok(s) => s,
            Err(why) => {
                return self
                    .unread(name, id, waits, state, &why, project, core)
                    .await
            }
        };
        if let Some(o) = self
            .still_stuck(id, name, &screen, state, project.as_deref(), core)
            .await
        {
            return o;
        }
        let mut limit = false;
        let (text, entry, keys) = match plan(version, &screen) {
            Plan::Unread => {
                let why = format!("`claude attach {id}` drew no dialog it could read");
                return self
                    .unread(name, id, waits, state, &why, project, core)
                    .await;
            }
            Plan::Account { text } => {
                self.hold(id, &text);
                self.tell_stuck(id, name, &text, state, project.as_deref(), core)
                    .await;
                return Outcome::Stuck {
                    session: name.to_string(),
                    text,
                };
            }
            Plan::Limit { reset } => {
                limit = true;
                let secs = reset.as_deref().and_then(|r| {
                    usage_limit::resets_in_seconds(r, runner_platform::clock::now_secs())
                });
                let detail = format!("Claude Code usage-limit list on {name}");
                if let Err(e) = core.usage_limit(secs, &detail).await {
                    let why = format!("core was not told the account is capped ({e}), so the list is left standing");
                    return self
                        .unread(name, id, waits, state, &why, project, core)
                        .await;
                }
                tracing::warn!("{}", usage_limit::dismissed_line(name, secs));
                (prompt::dialog_text(&screen), None, Keys::Escape)
            }
            Plan::Press { text, entry } => (text, entry, entry.map_or(Keys::Escape, |e| e.answer)),
        };
        let after = screens.press(id, keys).await;
        let cleared = after
            .as_deref()
            .is_ok_and(|a| prompt::dialog_text(a) != text);
        let by = if entry.is_some() { "catalog" } else { "safe" };
        let line = format!(
            "{} {name}'s dialog with {}{}: {}",
            if cleared {
                "answered"
            } else {
                "pressed, still standing:"
            },
            keys.wire(),
            entry
                .map(|e| format!(" (catalog: {})", e.name))
                .unwrap_or_default(),
            text.lines().next().unwrap_or_default()
        );
        if let Some(dir) = config_dir {
            record(dir, project.as_deref(), &text, entry, &line);
        }
        tracing::warn!("[prompt] {line}");
        self.raise(
            id,
            project.as_deref(),
            name,
            &text,
            state,
            by,
            keys.wire(),
            core,
        )
        .await;
        if !cleared || (entry.is_none() && !limit) {
            self.hold(id, &text);
        }
        if !cleared {
            self.tell_stuck(id, name, &text, state, project.as_deref(), core)
                .await;
        }
        Outcome::Answered {
            session: name.to_string(),
            text,
            by,
            keys,
            cleared,
        }
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "the unread outcome names all it could not do"
    )]
    async fn unread(
        &mut self,
        name: &str,
        id: &str,
        waits: &str,
        state: &JobState,
        why: &str,
        project: Option<String>,
        core: &impl Core,
    ) -> Outcome {
        let text = format!("{name} waits on {waits}; {why}");
        self.raise(
            id,
            project.as_deref(),
            name,
            &text,
            state,
            "unread",
            "no key",
            core,
        )
        .await;
        Outcome::Unread {
            session: name.to_string(),
            why: why.to_string(),
        }
    }

    /// Told once while it stands, and only after `after`: a person may be at an open menu.
    async fn tell_parked(
        &mut self,
        s: &BgSession,
        after: Duration,
        core: &impl Core,
    ) -> Option<Outcome> {
        let key = parked_key(s);
        let since = *self.parked.entry(key.clone()).or_insert_with(Instant::now);
        if since.elapsed() < after || self.raised.contains_key(&key) {
            return None;
        }
        let name = s.name.clone().unwrap_or_else(|| s.session_id.clone());
        let folder = s
            .cwd
            .as_deref()
            .map_or_else(|| "an unnamed folder".into(), |c| c.display().to_string());
        let text = format!(
            "{name}, an interactive Claude pane in {folder}, stands at a dialog only a person \
             answers (account or login): `claude agents` reads it waiting, dialog open, blocked"
        );
        let answer = format!(
            "answer it in its terminal, or carry it on with `claude --resume {}` in its folder",
            s.session_id
        );
        let p = SessionPrompt {
            project_id: None,
            session: &name,
            text: &text,
            needs: None,
            by: "parked",
            answer: &answer,
        };
        if let Err(e) = core.raised(&p).await {
            tracing::error!("[prompt] {name}: Forge was not told ({e}) it is stuck");
            return None;
        }
        tracing::warn!("[prompt] {text}; no key pressed");
        self.raised.insert(key, text.clone());
        Some(Outcome::Stuck {
            session: name,
            text,
        })
    }

    async fn still_stuck(
        &mut self,
        id: &str,
        name: &str,
        screen: &str,
        state: &JobState,
        project: Option<&str>,
        core: &impl Core,
    ) -> Option<Outcome> {
        let Held {
            text: held, told, ..
        } = self.held.get(id).cloned()?;
        if prompt::dialog_text(screen) != held {
            self.held.remove(id);
            return None;
        }
        if !told {
            self.tell_stuck(id, name, &held, state, project, core).await;
        }
        Some(Outcome::Stuck {
            session: name.to_string(),
            text: held,
        })
    }

    fn hold(&mut self, id: &str, text: &str) {
        let held = Held {
            text: text.to_string(),
            told: false,
            at: Instant::now(),
        };
        self.held.insert(id.to_string(), held);
    }

    async fn tell_stuck(
        &mut self,
        id: &str,
        name: &str,
        text: &str,
        state: &JobState,
        project: Option<&str>,
        core: &impl Core,
    ) {
        let Some(project) = project else {
            return;
        };
        let answer = format!("a person at this box answers it with `claude attach {id}`");
        let p = SessionPrompt {
            project_id: Some(project),
            session: name,
            text,
            needs: state.needs.as_deref(),
            by: "stuck",
            answer: &answer,
        };
        match core.raised(&p).await {
            Ok(()) => {
                if let Some(h) = self.held.get_mut(id) {
                    h.told = true;
                }
            }
            Err(e) => tracing::error!("[prompt] {name}: Forge was not told ({e}) it is stuck"),
        }
    }

    /// Tell Forge, once per standing text per session.
    #[expect(clippy::too_many_arguments, reason = "the one notice's every field")]
    async fn raise(
        &mut self,
        id: &str,
        project: Option<&str>,
        name: &str,
        text: &str,
        state: &JobState,
        by: &str,
        answer: &str,
        core: &impl Core,
    ) {
        if self.raised.get(id).map(String::as_str) == Some(text) {
            return;
        }
        let Some(project) = project else {
            tracing::error!(
                "[prompt] {name}: its settings name no FORGE_PROJECT_ID, so Forge cannot be told of: {text}"
            );
            return;
        };
        let p = SessionPrompt {
            project_id: Some(project),
            session: name,
            text,
            needs: state.needs.as_deref(),
            by,
            answer,
        };
        match core.raised(&p).await {
            Ok(()) => {
                self.raised.insert(id.to_string(), text.to_string());
            }
            Err(e) => tracing::error!("[prompt] {name}: Forge was not told ({e}) of: {text}"),
        }
    }
}

#[cfg(test)]
mod tests;
