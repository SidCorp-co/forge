//! The local socket a session on this box talks to, and why it carries one verb.
//!
//! It used to be how a master claimed work: `prepare`, `start`, `discard`,
//! `release`, `run_open`, `ask`, `decide` — a job pool reached through a unix
//! socket so the claim and the spawn happened in one process. None of that
//! exists now. A run is a subagent the master dispatches inside its own
//! session, so there is nothing on this box left to claim, hold or hand back.
//! This paragraph used to end "and the lease `forge claim` takes on the issue
//! is the whole record of it". That stopped being true on 2026-09-13, when a
//! declaration became the record of what was handed out; the sentence stood
//! here unread until ISS-1094.
//!
//! What survived that removal was the one verb that never acted: a session
//! telling the daemon what its own hooks just reported.
//!
//! Since ISS-1050 there are two more, and they are DECLARATIONS rather than
//! claims. A master says "I am about to hand these issues to a subagent" and
//! "that one is finished". Neither selects work from a queue, neither spawns a
//! process, and neither moves an issue's status — they write a row in this
//! box's own registry so that, when the master dies, something on disk still
//! says what it was carrying. The old `run_open` took a job from a pool and
//! then started it; these take nothing and start nothing.

mod client;
pub use client::*;
#[cfg(unix)]
mod bind;
#[cfg(unix)]
mod cut;
#[cfg(unix)]
mod declare_open;
#[cfg(unix)]
mod hooks;
#[cfg(unix)]
mod runs;
pub const RESUME_CHOICES: &[&str] = &["continue", "restart", "leave"];
#[cfg(unix)]
use bind::*;
#[cfg(unix)]
use hooks::*;
#[cfg(unix)]
use runs::*;

#[cfg(unix)]
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
#[cfg(unix)]
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
#[cfg(unix)]
use tokio::net::{UnixListener, UnixStream};

#[cfg(unix)]
use crate::session_tokens::Holder;
use crate::session_tokens::SessionTokens;

pub fn socket_path() -> Option<PathBuf> {
    Some(
        runner_platform::config::base_dir()
            .ok()?
            .join("control.sock"),
    )
}

/// What a hook payload names beside its event, carried from the pane's hook to
/// the daemon as one value, so a field the payload gains is added in one place.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct HookNames {
    /// `agent_id` for a child event; `teammate_name` on `TeammateIdle`.
    pub agent_id: Option<String>,
    /// Claude Code's own `session_id` — the conversation, not Forge's session.
    pub conversation_id: Option<String>,
    pub agent_type: Option<String>,
    /// Claude Code's own `transcript_path`.
    pub transcript_path: Option<String>,
}

#[cfg(unix)]
#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Request {
    #[serde(rename_all = "camelCase")]
    AgentEvent {
        token: String,
        event: String,
        #[serde(default)]
        at_ms: Option<i64>,
        #[serde(default)]
        agent_id: Option<String>,
        /// Claude Code's own `session_id` — which conversation these claims belong to.
        #[serde(default)]
        conversation_id: Option<String>,
        #[serde(default)]
        agent_type: Option<String>,
        /// Claude Code's own `transcript_path` — where that conversation is written.
        #[serde(default)]
        transcript_path: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    RunDeclare {
        token: String,
        project_id: String,
        issue_keys: Vec<String>,
        worktree_path: String,
        /// The shipped role the master will dispatch for this run. Absent from an older client.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        role: Option<String>,
        /// The requirement a judge run judges at the requirement, with no issue (ISS-735).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        requirement: Option<String>,
        /// The run's plain-words name (`--name`, ISS-2094).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        /// The branch the box is to cut the run's tree on (`--cut`); absent adopts a tree that
        /// already stands (ISS-1016).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cut: Option<String>,
        /// The ref the cut starts from, where `cut` is given.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<String>,
        /// What a scope builder owns (ISS-1637).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        scope: Option<String>,
        /// The builder the master resumed for this run: bound at declaration.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    RunChoice {
        token: String,
        run_id: String,
        /// `continue`, `restart` or `leave`, and nothing else.
        choice: String,
        /// Why, in the master's own words. Stored and printed, never parsed.
        why: String,
    },
    #[serde(rename_all = "camelCase")]
    DispatchGate {
        token: String,
        #[serde(default)]
        agent_id: Option<String>,
        #[serde(default)]
        subagent_type: Option<String>,
        #[serde(default)]
        tool_use_id: Option<String>,
        /// The master's own conversation, where a promised call's result is written.
        #[serde(default)]
        transcript_path: Option<String>,
    },
    /// "That run is finished" — or "the subagent I declared never started".
    #[serde(rename_all = "camelCase")]
    RunClose {
        token: String,
        run_id: String,
        #[serde(default)]
        reason: Option<String>,
    },
    /// "My own project refused this pane's credential": sent by the pane's `forge-runner api`,
    /// the one process that read the answer, so the job ends on the refusal by name instead of on
    /// the silence after its agent stops (`runner_core::job_exit::CREDENTIAL_REFUSED`).
    #[serde(rename_all = "camelCase")]
    CredentialRefused {
        token: String,
        code: String,
        detail: String,
    },
}

#[cfg(unix)]
impl Request {
    fn token(&self) -> &str {
        match self {
            Request::AgentEvent { token, .. }
            | Request::RunDeclare { token, .. }
            | Request::RunChoice { token, .. }
            | Request::DispatchGate { token, .. }
            | Request::RunClose { token, .. }
            | Request::CredentialRefused { token, .. } => token,
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimReply {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The dispatch gate refused the hand-off itself, which the pane's hook
    /// prints as a deny ([`gate_denial`]); unset on every other reply.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub deny: bool,
}

#[cfg(unix)]
impl ClaimReply {
    fn refused(reason: impl Into<String>) -> Self {
        Self {
            ok: false,
            job_id: None,
            agent_session_id: None,
            issue_key: None,
            reason: Some(reason.into()),
            deny: false,
        }
    }

    /// The dispatch gate's refusal of a hand-off, which the hook denies.
    fn denied(reason: impl Into<String>) -> Self {
        Self {
            deny: true,
            ..Self::refused(reason)
        }
    }
}

pub struct Control {
    /// Which session is on the other end of a frame.
    pub tokens: SessionTokens,
    /// What each session's hooks have reported about itself.
    pub activity: Arc<runner_core::agent_activity::Activities>,
    /// Which project each live master pane serves, for bounding a declaration.
    pub masters: Arc<crate::master::Masters>,
    pub ledger: Arc<std::sync::Mutex<Option<runner_core::ledger::Ledger>>>,
    /// The boot this daemon is in, which scopes every row it writes.
    pub boot_id: String,
    pub config_dir: Option<PathBuf>,
    pub promises: std::sync::Mutex<GateMemory>,
    /// Whether this daemon is admitting new runs at all.
    pub drain: Arc<crate::drain::Drain>,
    /// The box's process table, read for the Claude Code process above
    /// whatever connects, which is the process a subagent runs in.
    pub hosts: Arc<dyn runner_platform::subagent_host::Hosts>,
    /// Core, asked one read-only question when a master declares a run (`preflight_refusal`).
    /// Nothing else on the socket reaches core: a declaration is still a row on this box.
    pub core: Option<Arc<runner_transport::CoreClient>>,
}

#[derive(Default)]
pub struct GateMemory {
    /// Which dispatch each pending declaration has been promised to. The
    /// gate reads it only over the control socket, which is unix's.
    #[cfg(unix)]
    promised: std::collections::HashMap<String, Promise>,
    #[cfg(unix)]
    allowed: std::collections::HashSet<String>,
    /// The tool call whose subagent took each run, kept once the promise is
    /// spent, so a refusal can name what holds a run (ISS-1366).
    #[cfg(unix)]
    started_by: std::collections::HashMap<String, String>,
    /// The last role inventory this daemon read whole, which decides which
    /// dispatch an unread inventory's promise may go to (ISS-1390).
    #[cfg(unix)]
    last_roles: Option<std::collections::BTreeSet<String>>,
}

#[cfg(unix)]
impl GateMemory {
    /// Keep the tool call whose subagent took `run_id`, forgetting each run
    /// the ledger reads ended or gone: only a held run's refusal names it.
    fn took(&mut self, led: &runner_core::ledger::Ledger, run_id: &str, tool_use: String) {
        self.started_by.retain(|run, _| {
            !matches!(
                led.run(run),
                Ok(None)
                    | Ok(Some(runner_core::ledger::Run {
                        ended_by: Some(_),
                        ..
                    }))
            )
        });
        self.started_by.insert(run_id.to_string(), tool_use);
    }
}

/// The dispatch a pending declaration is promised to: its tool call, and the
/// role it named, which is the role of the subagent that binds the run.
#[cfg(unix)]
#[derive(Debug, Clone)]
struct Promise {
    tool_use: String,
    role: Option<String>,
}

#[cfg(unix)]
impl Promise {
    fn to(d: &runner_core::dispatch_gate::Dispatch, tool_use: String) -> Self {
        Self {
            tool_use,
            role: d.subagent_type.clone(),
        }
    }
}

pub const HOOKS_CAN_REPORT: bool = cfg!(unix);

#[cfg(not(unix))]
pub async fn serve(
    _ctl: Arc<Control>,
    _cancel: tokio::sync::watch::Receiver<bool>,
) -> std::io::Result<()> {
    Err(std::io::Error::other(
        "the control socket needs a unix socket; this platform cannot host a runner whose sessions report their turns",
    ))
}

#[cfg(unix)]
pub async fn serve(
    ctl: Arc<Control>,
    mut cancel: tokio::sync::watch::Receiver<bool>,
) -> std::io::Result<()> {
    let Some(path) = socket_path() else {
        return Err(std::io::Error::other(
            "cannot resolve the control socket path",
        ));
    };
    let listener = match crate::handover::inherited_listener(&path) {
        crate::handover::Inherited::Taken(held) => {
            let listener = UnixListener::from_std(held)?;
            tracing::info!(
                "[control] listening on {}, carried across the handover from the build before this one",
                path.display()
            );
            listener
        }
        crate::handover::Inherited::Refused(why) => {
            tracing::error!(
                "[control] {} named a listener this process will not take: {why} — binding a fresh socket at {}",
                crate::handover::LISTENER_ENV,
                path.display()
            );
            bind_fresh(&path)?
        }
        crate::handover::Inherited::None => bind_fresh(&path)?,
    };
    {
        use std::os::fd::AsRawFd;
        ctl.drain
            .socket()
            .publish_listener(i64::from(listener.as_raw_fd()));
    }
    let mut accepting = ctl.drain.socket().accepting();

    loop {
        let open = *accepting.borrow_and_update();
        if !open {
            // Every accept before this read has its guard, and nothing is
            // accepted until the next read finds it open: say so, so the
            // handover's window may count what is in flight.
            ctl.drain.socket().stand_still();
        }
        tokio::select! {
            accepted = listener.accept(), if open => {
                match accepted {
                    Ok((stream, _)) => {
                        let ctl = ctl.clone();
                        let serving = ctl.drain.socket().serving();
                        tokio::spawn(async move {
                            serve_one(ctl, stream).await;
                            drop(serving);
                        });
                    }
                    Err(e) => tracing::warn!("[control] accept: {e}"),
                }
            }
            _ = accepting.changed() => {}
            _ = cancel.changed() => {
                if *cancel.borrow() { break; }
            }
        }
    }
    ctl.drain.socket().withdraw_listener();
    let _ = std::fs::remove_file(&path);
    Ok(())
}

#[cfg(unix)]
fn bind_fresh(path: &std::path::Path) -> std::io::Result<UnixListener> {
    if path.exists() {
        let _ = std::fs::remove_file(path);
    }
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let listener = UnixListener::bind(path)?;
    tracing::info!("[control] listening on {}", path.display());
    Ok(listener)
}

/// How long a connection may take to send its one line. A hook writes it at
/// once; a caller that does not would otherwise hold a handover's closing
/// window for its whole bound.
#[cfg(unix)]
const REQUEST_READ_BOUND: std::time::Duration = std::time::Duration::from_secs(5);

#[cfg(unix)]
async fn serve_one(ctl: Arc<Control>, stream: UnixStream) {
    // The process on the far end, read off the socket rather than taken from
    // the frame, so a report cannot name a process it is not running under.
    let peer = stream
        .peer_cred()
        .ok()
        .and_then(|c| c.pid())
        .and_then(|p| u32::try_from(p).ok());
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    match tokio::time::timeout(REQUEST_READ_BOUND, reader.read_line(&mut line)).await {
        Ok(Ok(_)) => {}
        Ok(Err(_)) => return,
        Err(_) => {
            tracing::warn!(
                "[control] a connection sent no request within {}s and was closed",
                REQUEST_READ_BOUND.as_secs()
            );
            return;
        }
    }
    let reply = match serde_json::from_str::<Request>(&line) {
        Ok(req) => match caller_of(&ctl, req.token()) {
            Ok((holder, session_id)) => serve_request(&ctl, req, &holder, &session_id, peer).await,
            Err(unresolved) => ClaimReply::refused(unresolved.refusal()),
        },
        Err(e) => ClaimReply::refused(format!("undecodable request: {e}")),
    };
    let mut out = serde_json::to_string(&reply).unwrap_or_else(|_| "{\"ok\":false}".into());
    out.push('\n');
    let _ = reader.get_mut().write_all(out.as_bytes()).await;
}

/// Who a frame's token was minted for, and the session the frame acts under.
///
/// A capability carrying its record acts under the session this daemon holds
/// for the record's project where this daemon's master pane for that project
/// is the record's pane: core can replace the row a pane was placed under, and
/// the daemon then holds the new one, which is the session every run, close and
/// choice on this box is keyed by (ISS-1316). The record itself is never
/// rewritten — what moves is which session this daemon serves the pane under.
/// Anywhere else, and for a capability minted before the record, the frame acts
/// under the session the capability names.
///
/// A token that resolves to no one is refused with its cause, the map absent
/// that entry or the map unreadable, and the way back (ISS-1306). It is never
/// a bare `unknown_token`.
#[cfg(unix)]
fn caller_of(
    ctl: &Control,
    token: &str,
) -> Result<(Holder, String), crate::session_tokens::Unresolved> {
    let holder = ctl.tokens.resolve(token)?;
    let session = acting_session(&ctl.masters, &holder);
    Ok((holder, session))
}

#[cfg(unix)]
pub(crate) fn acting_session(masters: &crate::master::Masters, holder: &Holder) -> String {
    match holder {
        Holder::Minted(m) => match masters.live_for_project(&m.project) {
            Some((session, pane)) if pane == m.pane => session,
            _ => m.session.clone(),
        },
        Holder::Legacy { session } => session.clone(),
    }
}

/// Whether `named` is the project a record was minted for, by the id or by the
/// slug the record carries — `--project` is what an operator types, and both
/// name one project (a slug compared against an id refused a pane minted for
/// that very project).
#[cfg(unix)]
fn names_minted_project(m: &crate::session_tokens::Minted, named: &str) -> bool {
    m.project == named || m.slug.as_deref() == Some(named)
}

/// Which project a declaring caller is the master for, or why it is none.
///
/// A record bounds it by itself: the project it was minted for, and only while
/// this daemon's master pane for that project is the pane it was minted for, so
/// a capability handed to a job pane of the same project declares nothing. The
/// declared project is compared against the record and never read off the
/// frame (ISS-1050 criterion 7, re-established here by ISS-1316). With no master
/// placed, the tmux pane a waiting cutover holds is that pane
/// ([`waiting_declares`]). A capability minted before the record keeps the bound
/// it always had.
#[cfg(unix)]
fn declaring_project(
    masters: &crate::master::Masters,
    holder: &Holder,
    project_id: &str,
    session_id: &str,
) -> Result<String, String> {
    match holder {
        Holder::Minted(m) => {
            if !names_minted_project(m, project_id) {
                let known = m
                    .slug
                    .as_deref()
                    .map_or_else(|| m.project.clone(), |s| format!("{s} ({})", m.project));
                return Err(format!(
                    "this pane's capability was minted for pane {} as the master for {known}, and cannot declare a run for {project_id} — `--project` takes this project's id or its slug and no other. Nothing was recorded",
                    m.pane
                ));
            }
            match masters.live_for_project(&m.project) {
                Some((_, pane)) if pane == m.pane => Ok(m.project.clone()),
                Some((_, pane)) => Err(format!(
                    "this box's master for {} is pane {pane}, and your capability was minted for pane {} — only the project's master pane declares its runs. Nothing was recorded",
                    m.project, m.pane
                )),
                None => waiting_declares(masters, m),
            }
        }
        Holder::Legacy { .. } => masters
            .project_for_session(session_id)
            .ok_or_else(|| masters.why_unplaced(project_id)),
    }
}

/// Whether a pane minted for its project's master declares while no master is
/// placed, which it does only as the tmux pane its cutover waits on (ISS-1316).
///
/// ISS-1304 keeps a busy tmux master where it is until a sweep reads it idle,
/// and the box places none meanwhile. That pane is the only session working for
/// its project, so it declares, dispatches and closes its runs under the session
/// it was placed with. The cutover's resume then carries them to the background
/// session with the conversation. Any other pane is refused, with what holds
/// the master and how it gets through.
#[cfg(unix)]
fn waiting_declares(
    masters: &crate::master::Masters,
    m: &crate::session_tokens::Minted,
) -> Result<String, String> {
    let Some((detail, pane)) = masters.cutover_waits(&m.project) else {
        return Err(masters.why_unplaced(&m.project));
    };
    match pane {
        Some(pane) if pane == m.pane => Ok(m.project.clone()),
        Some(pane) => Err(format!(
            "this box's master for {} waits in tmux pane {pane} for its move to a background session: {detail}. Pane {pane} declares, dispatches and closes this project's runs until it moves, and this capability was minted for pane {}, which is not it. Declare from {pane}. Nothing was recorded",
            m.project, m.pane
        )),
        None => Err(format!(
            "this box places no master for {} while another process holds its conversation: {detail}. A capability minted for pane {} declares nothing until then. The way through is to end that process, or let it end, and the next sweep resumes the conversation as this project's master. Nothing was recorded",
            m.project, m.pane
        )),
    }
}

#[cfg(unix)]
async fn serve_request(
    ctl: &Arc<Control>,
    req: Request,
    holder: &Holder,
    session_id: &str,
    peer: Option<u32>,
) -> ClaimReply {
    match req {
        Request::AgentEvent {
            event,
            at_ms,
            agent_id,
            conversation_id,
            agent_type,
            transcript_path,
            ..
        } => agent_event(
            ctl,
            &event,
            at_ms,
            &HookNames {
                agent_id,
                conversation_id,
                agent_type,
                transcript_path,
            },
            session_id,
            peer,
        ),
        Request::RunDeclare {
            project_id,
            issue_keys,
            worktree_path,
            role,
            requirement,
            name,
            cut,
            from,
            scope,
            agent,
            ..
        } => {
            run_declare_as(
                ctl,
                holder,
                runs::Declaration {
                    project_id: &project_id,
                    issue_keys: &issue_keys,
                    worktree_path: &worktree_path,
                    role: role.as_deref(),
                    requirement: requirement.as_deref(),
                    name: name.as_deref(),
                    cut: cut.as_deref().map(|branch| cut::Cut {
                        branch,
                        from: from.as_deref(),
                    }),
                    scope: scope.as_deref(),
                    agent: agent.as_deref(),
                },
                session_id,
                peer,
            )
            .await
        }
        Request::RunChoice {
            run_id,
            choice,
            why,
            ..
        } => run_choice(ctl, &run_id, &choice, &why, session_id),
        Request::DispatchGate {
            agent_id,
            subagent_type,
            tool_use_id,
            transcript_path,
            ..
        } => dispatch_gate_reply(
            ctl,
            runner_core::dispatch_gate::Dispatch {
                agent_id,
                subagent_type,
                tool_use_id,
                transcript_path,
            },
            session_id,
        ),
        Request::RunClose { run_id, reason, .. } => {
            run_close(ctl, &run_id, reason.as_deref(), session_id).await
        }
        Request::CredentialRefused { code, detail, .. } => {
            credential_refused(ctl, &code, &detail, session_id)
        }
    }
}

/// Keep what the pane's own project refused it, for the job supervisor to end the job on
/// (`pool_jobs::supervise`). A blank code is refused: it would end a job naming nothing.
#[cfg(unix)]
fn credential_refused(ctl: &Control, code: &str, detail: &str, session_id: &str) -> ClaimReply {
    let code = code.trim();
    if code.is_empty() {
        return ClaimReply::refused(
            "a credential refusal names the code core answered with, and this one names none",
        );
    }
    tracing::warn!("[control] session {session_id}: its pane's own project refused its credential ({code}): {detail}");
    ctl.activity.refuse(
        session_id,
        runner_core::agent_activity::Refused {
            code: code.to_string(),
            detail: detail.trim().to_string(),
            at: runner_core::agent_activity::now_ms(),
        },
    );
    ClaimReply {
        ok: true,
        job_id: None,
        agent_session_id: None,
        issue_key: None,
        reason: None,
        deny: false,
    }
}

#[cfg(all(test, unix))]
mod credential_refused_tests {
    use super::*;

    fn ctl() -> Arc<Control> {
        Arc::new(Control {
            tokens: SessionTokens::at(
                std::env::temp_dir().join("forge-credential-refused-tokens.json"),
            ),
            activity: Arc::new(runner_core::agent_activity::Activities::new()),
            masters: Arc::new(crate::master::Masters::default()),
            ledger: Arc::new(std::sync::Mutex::new(None)),
            boot_id: "boot".into(),
            config_dir: None,
            promises: std::sync::Mutex::new(GateMemory::default()),
            drain: Arc::new(crate::drain::Drain::new(None)),
            hosts: Arc::new(runner_platform::subagent_host::ProcHosts::system()),
            core: None,
        })
    }

    #[test]
    fn the_frame_the_pane_sends_is_the_request_the_daemon_reads() {
        let frame = credential_refused_frame("tok", "PAT_PROJECT_OUTSIDE_FENCE", "reaches forge");
        let req: Request = serde_json::from_value(frame).unwrap();
        assert!(matches!(
            req,
            Request::CredentialRefused { ref token, ref code, ref detail }
                if token == "tok" && code == "PAT_PROJECT_OUTSIDE_FENCE" && detail == "reaches forge"
        ));
    }

    #[test]
    fn the_gate_frame_carries_the_transcript_to_the_request() {
        let d = runner_core::dispatch_gate::Dispatch {
            agent_id: None,
            subagent_type: Some("forge:runner".into()),
            tool_use_id: Some("toolu_1".into()),
            transcript_path: Some("/t/c0.jsonl".into()),
        };
        let req: Request = serde_json::from_value(dispatch_gate_frame("tok", &d)).unwrap();
        assert!(matches!(
            req,
            Request::DispatchGate { ref transcript_path, ref tool_use_id, .. }
                if transcript_path.as_deref() == Some("/t/c0.jsonl")
                    && tool_use_id.as_deref() == Some("toolu_1")
        ));
    }

    /// The hook denies the gate's own refusals, the old sentence from a daemon
    /// before the flag among them, and fails open on a refused question.
    #[test]
    fn the_hook_denies_the_gates_refusals_and_no_other() {
        let wire = |r: &ClaimReply| -> ClaimReply {
            serde_json::from_str(&serde_json::to_string(r).unwrap()).unwrap()
        };
        let gate = wire(&ClaimReply::denied("run r is promised to tool call t"));
        assert_eq!(gate_denial(&gate), Some("run r is promised to tool call t"));
        let before_the_flag = wire(&ClaimReply::refused(runner_core::dispatch_gate::REFUSAL));
        assert!(gate_denial(&before_the_flag).is_some());
        let absent = crate::session_tokens::Unresolved::Absent {
            map: "/x/control-tokens.json".into(),
        }
        .refusal();
        assert_eq!(gate_denial(&wire(&ClaimReply::refused(&absent))), None);
        let plain = serde_json::to_string(&ClaimReply::refused(absent)).unwrap();
        assert!(
            !plain.contains("deny"),
            "an ordinary reply grew a field: {plain}"
        );
    }

    /// A frame whose token the map does not hold is answered with the cause,
    /// the map's path and the way back, never a bare `unknown_token` (ISS-1306).
    #[tokio::test]
    async fn a_frame_whose_token_is_absent_is_answered_with_the_fix() {
        let ctl = ctl();
        let (near, far) = UnixStream::pair().unwrap();
        let served = tokio::spawn(serve_one(ctl.clone(), far));
        let mut near = BufReader::new(near);
        let frame = serde_json::json!({
            "op": "run_close", "token": "a-token-no-pane-holds", "runId": "r-1"
        });
        let line = format!("{frame}\n");
        near.get_mut().write_all(line.as_bytes()).await.unwrap();
        let mut answer = String::new();
        near.read_line(&mut answer).await.unwrap();
        served.await.unwrap();
        let reply: ClaimReply = serde_json::from_str(&answer).unwrap();
        let reason = reply.reason.unwrap_or_default();
        assert!(!reply.ok);
        assert_ne!(reason, "unknown_token");
        assert!(
            reason.starts_with("[CAPABILITY_ABSENT]")
                && reason.contains(&ctl.tokens.path().display().to_string())
                && reason.contains("forge-runner master kill"),
            "{reason}"
        );
    }

    #[test]
    fn a_refusal_is_kept_under_the_session_and_the_first_one_stands() {
        let ctl = ctl();
        assert!(credential_refused(&ctl, "PAT_PROJECT_OUTSIDE_FENCE", " reaches forge ", "s-1").ok);
        assert!(credential_refused(&ctl, "UNAUTHORIZED", "later", "s-1").ok);
        let kept = ctl.activity.refused("s-1").unwrap();
        assert_eq!(
            (kept.code.as_str(), kept.detail.as_str()),
            ("PAT_PROJECT_OUTSIDE_FENCE", "reaches forge")
        );
        assert!(ctl.activity.refused("s-2").is_none());
    }

    #[test]
    fn a_refusal_naming_no_code_is_refused_and_keeps_nothing() {
        let ctl = ctl();
        let reply = credential_refused(&ctl, "  ", "x", "s-1");
        assert!(!reply.ok);
        assert!(ctl.activity.refused("s-1").is_none());
    }
}
