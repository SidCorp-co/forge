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
mod caller;
#[cfg(unix)]
mod cut;
#[cfg(unix)]
mod declare_open;
#[cfg(unix)]
mod hooks;
#[cfg(unix)]
mod pair;
#[cfg(unix)]
mod runs;
pub const RESUME_CHOICES: &[&str] = &["continue", "restart", "leave"];
#[cfg(unix)]
use bind::*;
#[cfg(unix)]
use caller::*;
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
    /// An adopted session's hook event (ISS-2384): no token, the tmux pane it runs in instead.
    #[serde(rename_all = "camelCase")]
    AdoptedEvent {
        socket_path: String,
        pane_id: String,
        event: String,
        #[serde(default)]
        agent_id: Option<String>,
        #[serde(default)]
        conversation_id: Option<String>,
        #[serde(default)]
        agent_type: Option<String>,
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
        /// The requirements the run works, with no issue (ISS-735, ISS-2094).
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        requirements: Vec<String>,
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
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        dry_run: bool,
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
        #[serde(default)]
        cut_off: bool,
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
            Request::AdoptedEvent { .. } => "",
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
        Ok(req @ Request::AdoptedEvent { .. }) => adopted_reply(&ctl, req, peer),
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

#[cfg(unix)]
async fn serve_request(
    ctl: &Arc<Control>,
    req: Request,
    holder: &Holder,
    session_id: &str,
    peer: Option<u32>,
) -> ClaimReply {
    match req {
        req @ Request::AdoptedEvent { .. } => adopted_reply(ctl, req, peer),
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
            requirements,
            name,
            cut,
            from,
            scope,
            agent,
            dry_run,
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
                    requirements: &requirements,
                    name: name.as_deref(),
                    cut: cut.as_deref().map(|branch| cut::Cut {
                        branch,
                        from: from.as_deref(),
                    }),
                    scope: scope.as_deref(),
                    agent: agent.as_deref(),
                    dry_run,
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
        Request::RunClose {
            run_id,
            reason,
            cut_off,
            ..
        } => run_close_cutting(ctl, &run_id, reason.as_deref(), session_id, cut_off).await,
        Request::CredentialRefused { code, detail, .. } => {
            credential_refused(ctl, &code, &detail, session_id)
        }
    }
}

/// Record an adopted session's hook event, or refuse it by name: only a pane an adoption watches
/// is heard, and only from a process running inside that pane.
#[cfg(unix)]
fn adopted_reply(ctl: &Control, req: Request, peer: Option<u32>) -> ClaimReply {
    let Request::AdoptedEvent {
        socket_path,
        pane_id,
        event,
        agent_id,
        conversation_id,
        agent_type,
        transcript_path,
    } = req
    else {
        return ClaimReply::refused("not an adopted session's event");
    };
    let pane = AdoptedPane {
        socket_path,
        pane_id,
    };
    let names = HookNames {
        agent_id,
        conversation_id,
        agent_type,
        transcript_path,
    };
    let held = ctl.ledger.lock().expect("ledger poisoned");
    let Some(led) = held.as_ref() else {
        return ClaimReply::refused(
            "this box holds no ledger, so no adopted session can be looked up and the event was not recorded",
        );
    };
    let ancestry = peer.map(|p| {
        runner_workspace::worktree_processes::ancestry(
            Path::new(runner_workspace::worktree_processes::PROC),
            p,
        )
    });
    match crate::adopted::record_event(
        led,
        &ctl.activity,
        &pane,
        &event,
        &names,
        ancestry.as_ref(),
    ) {
        Ok(Ok((name, doing))) => ClaimReply {
            ok: true,
            job_id: None,
            agent_session_id: Some(crate::adopted::activity_key(&name)),
            issue_key: None,
            reason: Some(format!("{doing:?}")),
            deny: false,
        },
        Ok(Err(refusal)) => ClaimReply::refused(refusal.to_string()),
        Err(e) => ClaimReply::refused(format!(
            "the ledger could not be read for the adoption of pane {} ({e}); the event was not recorded",
            pane.pane_id
        )),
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

    async fn asked(ctl: &Arc<Control>, frame: serde_json::Value) -> ClaimReply {
        let (near, far) = UnixStream::pair().unwrap();
        let served = tokio::spawn(serve_one(ctl.clone(), far));
        let mut near = BufReader::new(near);
        near.get_mut()
            .write_all(format!("{frame}\n").as_bytes())
            .await
            .unwrap();
        let mut answer = String::new();
        near.read_line(&mut answer).await.unwrap();
        served.await.unwrap();
        serde_json::from_str(&answer).unwrap()
    }

    /// ISS-2384 criterion 3: a hook in a session the daemon did not start holds no token; its frame
    /// names its tmux pane, is refused by name where no adoption watches that pane, and is heard
    /// under the adoption's key where one does.
    #[tokio::test]
    async fn an_adopted_pane_s_tokenless_event_is_heard_and_an_unadopted_one_refused_by_name() {
        let dir = std::env::temp_dir().join(format!(
            "forge-adopted-ctl-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let mut led = runner_core::ledger::Ledger::open(&dir.join("ledger.sqlite")).unwrap();
        let ctl = Arc::new(Control {
            ledger: Arc::new(std::sync::Mutex::new(None)),
            ..Arc::try_unwrap(ctl()).ok().unwrap()
        });
        let pane = AdoptedPane {
            socket_path: "/tmp/tmux-1000/roto".into(),
            pane_id: "%0".into(),
        };
        let frame = adopted_event_frame(&pane, "UserPromptSubmit", &HookNames::default());
        let reply = asked(&ctl, frame.clone()).await;
        assert!(
            !reply.ok
                && reply
                    .reason
                    .as_deref()
                    .unwrap_or_default()
                    .contains("no ledger")
        );

        led.adopt(&runner_core::ledger::NewAdoption {
            name: "roto".into(),
            socket: "roto".into(),
            target: "roto-crm".into(),
            socket_path: pane.socket_path.clone(),
            pane_id: "%7".into(),
            pane_pid: None,
            session: "roto-crm".into(),
            folder: "/f".into(),
            role: "ops".into(),
        })
        .unwrap()
        .unwrap();
        *ctl.ledger.lock().unwrap() = Some(led);
        let reply = asked(&ctl, frame.clone()).await;
        let reason = reply.reason.unwrap_or_default();
        assert!(
            !reply.ok && reason.starts_with("SESSION_NOT_ADOPTED"),
            "{reason}"
        );
        assert!(ctl.activity.get("adopted:roto").is_none());

        let ours = AdoptedPane {
            pane_id: "%7".into(),
            ..pane
        };
        let reply = asked(
            &ctl,
            adopted_event_frame(&ours, "UserPromptSubmit", &HookNames::default()),
        )
        .await;
        assert!(reply.ok, "{:?}", reply.reason);
        assert_eq!(reply.agent_session_id.as_deref(), Some("adopted:roto"));
        assert_eq!(
            ctl.activity.get("adopted:roto").map(|a| a.doing()),
            Some(runner_core::agent_activity::Doing::Working)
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
