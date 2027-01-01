use super::*;

pub const DECLARE_NO_SUBJECT: &str = "a run is declared over at least one issue (`--issue`), over the requirements it works or judges (`--requirement REQ-n --role <role>`), or over the room request it answers (`--request <heard message id> --name <what it delivers>`) for a deliverable that changes no code or config, such as a mockup or a research pack; code still goes through an issue. Work no open issue covers (stale designs, draft requirements, links to requirements) is handed over as the Product debt section of `forge-runner api guides/room-agent-record.md` says: stale designs under one design-only issue (`--issue`), links and drafts one run over the requirements it works (`--requirement REQ-n --role <role>`). Nothing was recorded";

/// What `run declare` asks the daemon to record, as the pane typed it.
#[derive(Debug, Clone, Copy)]
pub struct Declare<'a> {
    pub project_id: &'a str,
    pub issue_keys: &'a [String],
    pub worktree_path: &'a str,
    pub role: Option<&'a str>,
    pub requirements: &'a [String],
    pub request: Option<&'a str>,
    /// The run's plain-words name (`--name`); core says what it may be.
    pub name: Option<&'a str>,
    /// The branch the box is to cut the tree on (`--cut`); `None` adopts a tree that stands.
    pub cut: Option<&'a str>,
    /// The ref the cut starts from (`--from`).
    pub from: Option<&'a str>,
    /// What a scope builder owns (`--scope`).
    pub scope: Option<&'a str>,
    /// The builder resumed for this run (`--agent`), which binds it at declaration.
    pub agent: Option<&'a str>,
    pub seated: bool,
    pub dry_run: bool,
}

/// Declare a run from a pane, over the control socket.
#[cfg(unix)]
pub async fn request_run_declare(
    path: &std::path::Path,
    token: &str,
    d: Declare<'_>,
) -> std::io::Result<ClaimReply> {
    let mut request = serde_json::json!({
        "op": "run_declare", "token": token, "projectId": d.project_id,
        "issueKeys": d.issue_keys, "worktreePath": d.worktree_path
    });
    if !d.requirements.is_empty() {
        request["requirements"] = serde_json::json!(d.requirements);
    }
    if d.seated {
        request["seated"] = serde_json::json!(true);
    }
    if d.dry_run {
        request["dryRun"] = serde_json::json!(true);
    }
    for (key, value) in [
        ("role", d.role),
        ("request", d.request),
        ("name", d.name),
        ("cut", d.cut),
        ("from", d.from),
        ("scope", d.scope),
        ("agent", d.agent),
    ] {
        if let Some(value) = value {
            request[key] = serde_json::json!(value);
        }
    }
    ask(path, request).await
}

#[cfg(unix)]
pub async fn request_run_choice(
    path: &std::path::Path,
    token: &str,
    run_id: &str,
    choice: &str,
    why: &str,
) -> std::io::Result<ClaimReply> {
    ask(
        path,
        serde_json::json!({
            "op": "run_choice", "token": token, "runId": run_id,
            "choice": choice, "why": why
        }),
    )
    .await
}

/// Close a declared run from a pane, over the control socket.
#[cfg(unix)]
pub async fn request_run_close(
    path: &std::path::Path,
    token: &str,
    run_id: &str,
    reason: Option<&str>,
    cut_off: bool,
) -> std::io::Result<ClaimReply> {
    ask(
        path,
        serde_json::json!({ "op": "run_close", "token": token, "runId": run_id, "reason": reason, "cutOff": cut_off }),
    )
    .await
}

#[cfg(unix)]
pub async fn request_run_resume(
    path: &std::path::Path,
    token: &str,
    run_id: &str,
) -> std::io::Result<ClaimReply> {
    ask(
        path,
        serde_json::json!({ "op": "run_resume", "token": token, "runId": run_id }),
    )
    .await
}

#[cfg(not(unix))]
pub async fn request_run_resume(
    _path: &std::path::Path,
    _token: &str,
    _run_id: &str,
) -> std::io::Result<ClaimReply> {
    Err(no_socket())
}

#[cfg(not(unix))]
pub async fn request_run_declare(
    _path: &std::path::Path,
    _token: &str,
    _d: Declare<'_>,
) -> std::io::Result<ClaimReply> {
    Err(no_socket())
}

#[cfg(not(unix))]
pub async fn request_run_choice(
    _path: &std::path::Path,
    _token: &str,
    _run_id: &str,
    _choice: &str,
    _why: &str,
) -> std::io::Result<ClaimReply> {
    Err(no_socket())
}

#[cfg(not(unix))]
pub async fn request_run_close(
    _path: &std::path::Path,
    _token: &str,
    _run_id: &str,
    _reason: Option<&str>,
    _cut_off: bool,
) -> std::io::Result<ClaimReply> {
    Err(no_socket())
}

#[cfg(not(unix))]
pub async fn request_agent_event(
    _path: &std::path::Path,
    _token: &str,
    _event: &str,
    _names: &HookNames,
) -> std::io::Result<ClaimReply> {
    Err(no_socket())
}

#[cfg(not(unix))]
pub async fn request_dispatch_gate(
    _path: &std::path::Path,
    _token: &str,
    _d: &runner_core::dispatch_gate::Dispatch,
) -> std::io::Result<ClaimReply> {
    Err(no_socket())
}

#[cfg(not(unix))]
pub async fn request_credential_refused(
    _path: &std::path::Path,
    _token: &str,
    _code: &str,
    _detail: &str,
) -> std::io::Result<ClaimReply> {
    Err(no_socket())
}

/// The frame a pane's `forge-runner api` puts on the socket when its own project refused its
/// credential, built where a test can decode it into `Request` without a socket.
pub fn credential_refused_frame(token: &str, code: &str, detail: &str) -> serde_json::Value {
    serde_json::json!({ "op": "credential_refused", "token": token, "code": code, "detail": detail })
}

/// Tell a running daemon this pane's own project refused its credential.
#[cfg(unix)]
pub async fn request_credential_refused(
    path: &std::path::Path,
    token: &str,
    code: &str,
    detail: &str,
) -> std::io::Result<ClaimReply> {
    ask(path, credential_refused_frame(token, code, detail)).await
}

#[cfg(not(unix))]
pub(crate) fn no_socket() -> std::io::Error {
    std::io::Error::other(
        "the control socket needs a unix socket; this platform cannot report a turn boundary",
    )
}

/// Tell a running daemon what this session's hooks just reported.
#[cfg(unix)]
pub async fn request_agent_event(
    path: &std::path::Path,
    token: &str,
    event: &str,
    names: &HookNames,
) -> std::io::Result<ClaimReply> {
    ask(path, agent_event_frame(token, event, names)).await
}

#[cfg(unix)]
pub async fn request_adopted_event(
    path: &std::path::Path,
    pane: &AdoptedPane,
    event: &str,
    names: &HookNames,
) -> std::io::Result<ClaimReply> {
    ask(path, adopted_event_frame(pane, event, names)).await
}

#[cfg(not(unix))]
pub async fn request_adopted_event(
    _path: &std::path::Path,
    _pane: &AdoptedPane,
    _event: &str,
    _names: &HookNames,
) -> std::io::Result<ClaimReply> {
    Err(no_socket())
}

/// `$TMUX` names the tmux server's socket path first, `$TMUX_PANE` the pane the hook runs in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AdoptedPane {
    pub socket_path: String,
    pub pane_id: String,
}

impl AdoptedPane {
    pub fn of_env(tmux: Option<&str>, tmux_pane: Option<&str>) -> Option<Self> {
        let socket_path = tmux?.split(',').next()?.trim();
        let pane_id = tmux_pane?.trim();
        if socket_path.is_empty() || !pane_id.starts_with('%') {
            return None;
        }
        Some(Self {
            socket_path: socket_path.to_string(),
            pane_id: pane_id.to_string(),
        })
    }
}

pub fn adopted_event_frame(
    pane: &AdoptedPane,
    event: &str,
    names: &HookNames,
) -> serde_json::Value {
    serde_json::json!({
        "op": "adopted_event", "socketPath": pane.socket_path, "paneId": pane.pane_id,
        "event": event, "agentId": names.agent_id, "conversationId": names.conversation_id,
        "agentType": names.agent_type, "transcriptPath": names.transcript_path
    })
}

/// Built apart from the socket so a test can decode it into `Request`.
pub fn agent_event_frame(token: &str, event: &str, names: &HookNames) -> serde_json::Value {
    serde_json::json!({
        "op": "agent_event", "token": token, "event": event,
        "agentId": names.agent_id, "conversationId": names.conversation_id,
        "agentType": names.agent_type, "transcriptPath": names.transcript_path
    })
}

/// The frame the pane's hook puts on the socket, built where a test can decode it
/// into `Request` without a socket — a hand-written copy of it is a second wire
/// contract that parts from this one in silence.
pub fn dispatch_gate_frame(
    token: &str,
    d: &runner_core::dispatch_gate::Dispatch,
) -> serde_json::Value {
    serde_json::json!({
        "op": "dispatch_gate", "token": token,
        "agentId": d.agent_id, "subagentType": d.subagent_type,
        "toolUseId": d.tool_use_id, "transcriptPath": d.transcript_path
    })
}

/// The refusal a pane's `PreToolUse` hook prints as a deny, or `None` for a
/// refusal of the question itself — an unknown token, a frame the daemon could
/// not decode — which the hook fails open on.
///
/// Until ISS-737 the hook denied only a reason equal to
/// [`runner_core::dispatch_gate::REFUSAL`], so every other refusal the gate
/// made — a draining box's (ISS-1223) among them — was let through as a
/// question the daemon refused. The gate's own refusals now say so; the
/// sentence match stays for a daemon from before the flag.
pub fn gate_denial(reply: &ClaimReply) -> Option<&str> {
    if reply.ok {
        return None;
    }
    let reason = reply.reason.as_deref()?;
    (reply.deny || reason == runner_core::dispatch_gate::REFUSAL).then_some(reason)
}

/// Ask whether the work about to be handed out has been declared.
#[cfg(unix)]
pub async fn request_dispatch_gate(
    path: &std::path::Path,
    token: &str,
    d: &runner_core::dispatch_gate::Dispatch,
) -> std::io::Result<ClaimReply> {
    ask(path, dispatch_gate_frame(token, d)).await
}

#[cfg(unix)]
pub(crate) async fn ask(
    path: &std::path::Path,
    body: serde_json::Value,
) -> std::io::Result<ClaimReply> {
    let stream = UnixStream::connect(path).await?;
    let mut reader = BufReader::new(stream);
    let mut line = serde_json::to_string(&body)?;
    line.push('\n');
    reader.get_mut().write_all(line.as_bytes()).await?;
    let mut resp = String::new();
    reader.read_line(&mut resp).await?;
    serde_json::from_str(&resp)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e.to_string()))
}
