use super::*;

pub(crate) fn agent_event(
    ctl: &Arc<Control>,
    event: &str,
    at_ms: Option<i64>,
    names: &HookNames,
    session_id: &str,
    peer: Option<u32>,
) -> ClaimReply {
    let agent_id = names.agent_id.as_deref();
    let conversation_id = names.conversation_id.as_deref();
    let agent_type = names.agent_type.as_deref();
    let Some(parsed) = runner_core::agent_activity::Event::from_wire(event) else {
        return ClaimReply::refused(format!("unknown_event: {event}"));
    };
    let at = at_ms.unwrap_or_else(runner_core::agent_activity::now_ms);
    let after = ctl.activity.record(
        session_id,
        runner_core::agent_activity::Report {
            event: parsed,
            at,
            subject: agent_id,
            conversation: conversation_id,
            transcript: names.transcript_path.as_deref(),
        },
    );
    match (parsed, agent_id) {
        (runner_core::agent_activity::Event::SubagentStarted, _) => {
            bind_declared(
                ctl,
                agent_id,
                agent_type,
                session_id,
                at,
                names.transcript_path.as_deref(),
            );
            note_host_of(ctl, agent_id, peer);
        }
        (runner_core::agent_activity::Event::SubagentStopped, Some(child)) => {
            note_subagent_stop(ctl, child, at, names.transcript_path.as_deref());
            note_host_of(ctl, Some(child), peer);
        }
        _ => {}
    }
    note_master_pane(ctl, session_id, conversation_id);
    match after.doing() {
        runner_core::agent_activity::Doing::AwaitingPermission => tracing::warn!(
            "[control] session {session_id} is stopped on a question only a human can answer"
        ),
        doing => tracing::debug!("[control] session {session_id} reports {event} -> {doing:?}"),
    }
    ClaimReply {
        ok: true,
        job_id: None,
        agent_session_id: Some(session_id.to_string()),
        issue_key: None,
        reason: Some(format!("{:?}", after.doing())),
        deny: false,
    }
}

pub(crate) fn dispatch_gate_reply(
    ctl: &Arc<Control>,
    d: runner_core::dispatch_gate::Dispatch,
    session_id: &str,
) -> ClaimReply {
    use runner_core::dispatch_gate::{decide, Facts, Verdict};

    let dir = ctl.config_dir.clone();
    let roles = dir.as_deref().and_then(dispatch_gate_roles);

    let mut held = ctl.ledger.lock().expect("ledger poisoned");
    let mut pending_role: Option<String> = None;
    let pending = match held.as_mut() {
        Some(led) => match led.unbound_run_for_master(session_id, &ctl.boot_id) {
            Ok(run) => run.map(|r| {
                pending_role = r.role;
                r.run_id
            }),
            Err(e) => {
                let why = "this box's own registry of declared runs could not be read";
                tracing::error!("[control] the dispatch gate could not decide: {why}: {e}");
                return allowed_unregistered(ctl, dir.as_deref(), why, &d);
            }
        },
        None => {
            return allowed_unregistered(
                ctl,
                dir.as_deref(),
                "this box holds no registry of declared runs",
                &d,
            );
        }
    };
    let mut memory = ctl.promises.lock().expect("promises poisoned");
    if let Some(read) = roles.as_ref() {
        memory.last_roles = Some(read.clone());
    }

    // A tool call this daemon has already answered gets that answer again, whether
    // or not its declaration has since been bound.
    if let Some(tool_use) = d.tool_use_id.as_deref() {
        if memory.allowed.contains(tool_use) {
            return gate_allows(None);
        }
    }

    let promised = pending
        .as_deref()
        .and_then(|run| memory.promised.get(run).map(|p| p.tool_use.clone()));
    // Read only where the run is promised to another call: whether that call
    // ended, and how, is what decides whether it still holds the run.
    let promised_call = match (promised.as_deref(), d.tool_use_id.as_deref()) {
        (Some(to), Some(this)) if to != this => Some(promised_call(&d, to)),
        _ => None,
    };
    let verdict = decide(
        &d,
        &Facts {
            roles: roles.as_ref(),
            pending_run: pending.as_deref(),
            promised_to: promised.as_deref(),
            promised_call: promised_call.clone(),
        },
    );
    if let Some(refused) = role_refusal(&verdict, pending_role.as_deref(), &d) {
        return ClaimReply::denied(refused);
    }
    match verdict {
        Verdict::NotOurs => gate_allows(None),
        Verdict::Replay { .. } => gate_allows(None),
        Verdict::Covered { run_id } => promised_here(&mut memory, &d, run_id, None),
        Verdict::Moved { run_id, from } => promised_here(&mut memory, &d, run_id, Some(&from)),
        Verdict::PromisedElsewhere { run_id, to, why } => {
            tracing::warn!(
                "[control] refusing a hand-off from master session {session_id}: run {run_id} is \
                 promised to tool call {to} ({why:?})"
            );
            ClaimReply::denied(runner_core::dispatch_gate::promised_elsewhere(
                &run_id, &to, &why,
            ))
        }
        Verdict::Undeclared => undeclared(held.as_ref(), session_id, &ctl.boot_id, &memory),
        Verdict::Unknown(why) => {
            if let Some(refused) = refused_while_draining(ctl, why, Some(pending.as_deref())) {
                return refused;
            }
            if let Some(refused) = promise_while_draining(
                ctl,
                &mut memory,
                &d,
                pending.as_deref(),
                promised_call.as_ref(),
            ) {
                return refused;
            }
            if roles.is_none() {
                promise_unread(&mut memory, &d, pending.as_deref(), promised_call.as_ref());
            }
            if let Some(dir) = dir.as_deref() {
                mark_undecided(dir, why, pending.as_deref(), &d);
            }
            tracing::error!("[control] the dispatch gate could not decide: {why}");
            gate_allows(Some(why))
        }
    }
}

/// The refusal of a dispatch no declaration waits for: naming what holds the
/// master's latest run where a subagent holds one, the words it always was
/// where none does.
fn undeclared(
    led: Option<&runner_core::ledger::Ledger>,
    session_id: &str,
    boot_id: &str,
    memory: &GateMemory,
) -> ClaimReply {
    let held_by = match led.map(|led| held_runs(led, session_id, boot_id, memory)) {
        Some(Ok(said)) => said,
        Some(Err(e)) => {
            tracing::warn!("[control] cannot read the runs master session {session_id} holds: {e}");
            None
        }
        None => None,
    };
    match held_by {
        Some(said) => {
            tracing::warn!(
                "[control] refusing a hand-off from master session {session_id}: no run waits for it, and a subagent holds its latest"
            );
            ClaimReply::denied(said)
        }
        None => {
            tracing::warn!(
                "[control] refusing an undeclared hand-off from master session {session_id}"
            );
            ClaimReply::denied(runner_core::dispatch_gate::REFUSAL)
        }
    }
}

/// The refusal naming the latest run this master declared and the subagent
/// and tool call holding it, where a subagent holds one (ISS-1366); `None`
/// where none does, and the dispatch is refused as undeclared.
fn held_runs(
    led: &runner_core::ledger::Ledger,
    session_id: &str,
    boot_id: &str,
    memory: &GateMemory,
) -> runner_platform::error::Result<Option<String>> {
    let runs = led.held_runs_for_master(session_id, boot_id)?;
    // every run it reads is bound, so the latest names its subagent
    let Some((latest, Some(agent))) = runs.first().map(|r| (r, r.agent_id.as_deref())) else {
        return Ok(None);
    };
    let issues: Vec<String> = led
        .issues(&latest.run_id)?
        .into_iter()
        .filter(|m| m.lease_returned_at.is_none())
        .map(|m| m.issue_key)
        .collect();
    Ok(Some(runner_core::dispatch_gate::held_elsewhere(
        &runner_core::dispatch_gate::Held {
            run_id: &latest.run_id,
            issues: &issues,
            agent,
            tool_use: memory.started_by.get(&latest.run_id).map(String::as_str),
        },
        runs.len() - 1,
    )))
}

/// A role without its `<plugin>:` prefix, so `forge:qa` and `qa` are one role.
fn bare_role(role: &str) -> &str {
    role.rsplit_once(':').map_or(role, |(_, name)| name)
}

/// A run declared with `--role` is dispatched as that role. Only a dispatch the gate would
/// have handed the run to is held to it: a helper the gate does not own passes untouched.
fn role_refusal(
    verdict: &runner_core::dispatch_gate::Verdict,
    declared: Option<&str>,
    d: &runner_core::dispatch_gate::Dispatch,
) -> Option<String> {
    use runner_core::dispatch_gate::Verdict;
    let (Verdict::Covered { run_id } | Verdict::Moved { run_id, .. }, Some(declared)) =
        (verdict, declared)
    else {
        return None;
    };
    let refused = role_mismatch(run_id, declared, d.subagent_type.as_deref())?;
    tracing::warn!("[control] {refused}");
    Some(refused)
}

/// The refusal for a dispatch whose subagent type is not the role its run was declared for.
fn role_mismatch(run_id: &str, declared: &str, dispatched: Option<&str>) -> Option<String> {
    let dispatched = dispatched?;
    if bare_role(declared) == bare_role(dispatched) {
        return None;
    }
    Some(format!(
        "run {run_id} was declared with --role {declared}, and this dispatch is a {dispatched}: a run is dispatched as the role it was declared for. Declare a new run for this role. Nothing was dispatched"
    ))
}

/// Mark the box degraded for a dispatch the gate let through undecided. The
/// registry answered, so the run this dispatch belonged to is known even
/// though the verdict is not.
fn mark_undecided(
    dir: &Path,
    why: &str,
    pending: Option<&str>,
    d: &runner_core::dispatch_gate::Dispatch,
) {
    let run = match pending {
        Some(run) => runner_core::degraded::Run::Declared(run),
        None => runner_core::degraded::Run::Unknown(
            "this master had declared no run for the gate to bind",
        ),
    };
    runner_core::degraded::mark(
        dir,
        &runner_core::degraded::Mark::new(
            runner_core::degraded::Kind::Degraded,
            runner_core::degraded::Source::Daemon,
            why,
            run,
        )
        .about(d),
    );
}

/// Promise `run_id` to this dispatch, `from` the call that held it where one
/// did and ended in an error, and let the dispatch through naming the run.
fn promised_here(
    memory: &mut GateMemory,
    d: &runner_core::dispatch_gate::Dispatch,
    run_id: String,
    from: Option<&str>,
) -> ClaimReply {
    if let Some(tool_use) = d.tool_use_id.clone() {
        memory
            .promised
            .insert(run_id.clone(), Promise::to(d, tool_use.clone()));
        if let Some(from) = from {
            memory.allowed.remove(from);
        }
        memory.allowed.insert(tool_use);
    }
    match from {
        None => tracing::info!("[control] run {run_id} is promised to this dispatch"),
        Some(from) => tracing::info!(
            "[control] run {run_id} was promised to tool call {from}, whose result in its \
             master's transcript is an error, so it started nothing; the run is promised to this \
             dispatch instead"
        ),
    }
    let mut reply = gate_allows(None);
    reply.job_id = Some(run_id);
    reply
}

/// Failing open for a run declared before the drain admits nothing new only
/// while that run is spent once, so while draining the promise is recorded the
/// way `Covered` records it, and a second tool call against the same run is
/// refused.
fn promise_while_draining(
    ctl: &Arc<Control>,
    memory: &mut GateMemory,
    d: &runner_core::dispatch_gate::Dispatch,
    pending: Option<&str>,
    promised_call: Option<&Result<runner_core::dispatch_gate::ToolCall, String>>,
) -> Option<ClaimReply> {
    let (Some(run), Some(cause)) = (pending, ctl.drain.draining_for()) else {
        return None;
    };
    // A call another hook refused started nothing, so it spent nothing: the
    // run passes to this dispatch here as it does through `decide` (ISS-737).
    let given_up = matches!(
        promised_call,
        Some(Ok(runner_core::dispatch_gate::ToolCall::Failed))
    );
    // a dispatch carrying no tool call id cannot be limited here: nothing
    // names it to promise the run to or to tell a second hand-off from a replay, so
    // that case still fails open once per call, and the drain counts only the one row.
    let tool_use = d.tool_use_id.clone()?;
    if let Some(spent) = memory
        .promised
        .get(run)
        .map(|p| p.tool_use.as_str())
        .filter(|t| *t != tool_use && !given_up)
    {
        tracing::warn!(
            "[control] refusing a second hand-off of run {run} while draining: it was spent on {spent}"
        );
        return Some(ClaimReply::denied(format!(
            "this box is handing over to a new build ({cause}) and run {run}, declared before the handover's closing window, was already handed off to tool call {spent}; a second subagent against it would be work nothing accounted for. Declare it again in a moment, and the new build will take it"
        )));
    }
    memory
        .promised
        .insert(run.to_string(), Promise::to(d, tool_use.clone()));
    memory.allowed.insert(tool_use);
    None
}

/// With the inventory unread, the run is promised to this dispatch as
/// `Covered` promises it, naming its role, so the subagent that starts as that
/// role binds it rather than being ended at 60m as never bound (ISS-1390). Only
/// a dispatch that could be the run's takes it: a role the last inventory read
/// whole names, or, with none ever read, a plugin's namespaced role, which no
/// built-in helper is; otherwise the first helper sent would take the run.
fn promise_unread(
    memory: &mut GateMemory,
    d: &runner_core::dispatch_gate::Dispatch,
    pending: Option<&str>,
    promised_call: Option<&Result<runner_core::dispatch_gate::ToolCall, String>>,
) {
    let eligible =
        d.subagent_type
            .as_deref()
            .is_some_and(|role| match memory.last_roles.as_ref() {
                Some(known) => runner_core::dispatch_gate::shipped(known, role).is_some(),
                None => role
                    .split_once(':')
                    .is_some_and(|(plugin, name)| !plugin.is_empty() && !name.is_empty()),
            });
    let (Some(run), Some(tool_use), true) = (pending, d.tool_use_id.clone(), eligible) else {
        return;
    };
    // A run promised to a call that ended in an error passes on here as it
    // does through `decide`, so the role the run is bound by is this call's.
    let given_up = matches!(
        promised_call,
        Some(Ok(runner_core::dispatch_gate::ToolCall::Failed))
    );
    if memory.promised.contains_key(run) && !given_up {
        return;
    }
    memory
        .promised
        .insert(run.to_string(), Promise::to(d, tool_use.clone()));
    memory.allowed.insert(tool_use);
}

/// What the master's own transcript, as this dispatch's hook named it, says
/// about the call `to` its run is promised to.
fn promised_call(
    d: &runner_core::dispatch_gate::Dispatch,
    to: &str,
) -> Result<runner_core::dispatch_gate::ToolCall, String> {
    let Some(path) = d.transcript_path.as_deref().filter(|p| !p.is_empty()) else {
        return Err("this dispatch's hook named no transcript".to_string());
    };
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err(format!(
            "this dispatch's hook named the transcript `{}`, which is not an absolute path",
            path.display()
        ));
    }
    runner_core::transcript_age::tool_call_at(path, to)
        .ok_or_else(|| format!("the transcript {} could not be read", path.display()))
}

/// The gate's answer when this box's registry of declared runs cannot say
/// whether `d` was declared: refused while draining, otherwise allowed and the
/// box marked degraded with `why`.
fn allowed_unregistered(
    ctl: &Arc<Control>,
    dir: Option<&Path>,
    why: &str,
    d: &runner_core::dispatch_gate::Dispatch,
) -> ClaimReply {
    if let Some(refused) = refused_while_draining(ctl, why, None) {
        return refused;
    }
    if let Some(dir) = dir {
        runner_core::degraded::mark(
            dir,
            &runner_core::degraded::Mark::new(
                runner_core::degraded::Kind::Degraded,
                runner_core::degraded::Source::Daemon,
                why,
                runner_core::degraded::Run::Unknown(why),
            )
            .about(d),
        );
    }
    gate_allows(Some(why))
}

/// Where the gate cannot decide it fails open, and a draining box does not
/// where the hand-off may be new work: an undeclared subagent let through there
/// is work the drain never counted (ISS-1223).
///
/// `declared` is what the registry answered for this master. A run declared
/// before the drain is already a holder, so failing open for it admits nothing
/// new, and refusing it would leave a row the drain waits on that no subagent
/// can ever bind — the drain could then only give up. So only `Some(None)`
/// (read, and nothing declared) and `None` (the registry could not be read, so
/// nobody can say) refuse. The sentence claims nothing about what is recorded,
/// since where the registry could not be read nobody knows. No degraded mark is
/// written for a refusal: nothing went through.
pub(crate) fn refused_while_draining(
    ctl: &Arc<Control>,
    why: &str,
    declared: Option<Option<&str>>,
) -> Option<ClaimReply> {
    if matches!(declared, Some(Some(_))) {
        return None;
    }
    let cause = ctl.drain.draining_for()?;
    tracing::warn!(
        "[control] refusing a hand-off the gate could not decide ({why}): the box is handing over for {cause}"
    );
    let known = match declared {
        Some(_) => "and this master has declared no run for it",
        None => "and whether a run was declared for it cannot be read",
    };
    Some(ClaimReply::denied(format!(
        "this box is handing over to a new build ({cause}) and admits no hand-off it cannot account for in the seconds that takes: the dispatch gate could not check this one against a declaration ({why}), {known}. Hand it off again in a moment, and the new build will take it"
    )))
}

/// The gate's "go ahead", with an optional reason it could not do better.
pub(crate) fn gate_allows(why: Option<&str>) -> ClaimReply {
    ClaimReply {
        ok: true,
        job_id: None,
        agent_session_id: None,
        issue_key: None,
        reason: why.map(str::to_string),
        deny: false,
    }
}

pub(crate) fn dispatch_gate_roles(dir: &Path) -> Option<std::collections::BTreeSet<String>> {
    runner_core::dispatch_gate::shipped_roles(dir)
}

/// Record on `run_id`'s row the Claude Code process above `peer`, the process
/// that just reported for it. A subagent runs in the process of the
/// conversation that dispatched it, which is the one above its own hooks and
/// above its master's `run declare`, and which may be running outside the
/// master's pane (ISS-1312, run e67c08e0). A peer with no such process above it
/// records nothing, and a row with nothing recorded is never ended by a pane.
pub(crate) fn note_host(
    ctl: &Arc<Control>,
    led: &runner_core::ledger::Ledger,
    run_id: &str,
    peer: Option<u32>,
) {
    let Some(host) = peer.and_then(|p| ctl.hosts.above(p)) else {
        tracing::debug!(
            "[control] run {run_id}: no Claude Code process was read above the process that reported for it, so none is recorded"
        );
        return;
    };
    if let Err(e) = led.note_host(run_id, host.pid, &host.start) {
        tracing::warn!(
            "[control] run {run_id}: cannot record the process {} its subagent runs in: {e}",
            host.pid
        );
    }
}

/// [`note_host`] for the run `child` is bound to.
pub(crate) fn note_host_of(ctl: &Arc<Control>, child: Option<&str>, peer: Option<u32>) {
    let (Some(child), Some(_)) = (child, peer) else {
        return;
    };
    let held = ctl.ledger.lock().expect("ledger poisoned");
    let Some(led) = held.as_ref() else { return };
    match led.run_for_agent(child) {
        Ok(Some(run)) => note_host(ctl, led, &run.run_id, peer),
        Ok(None) => {}
        Err(e) => tracing::warn!("[control] cannot read the run for {child}: {e}"),
    }
}

/// A subagent ended a turn, which is not the end of its run: it may be waiting
/// on work of its own, and one that finished can still be resumed. The stop
/// and where its transcript is are recorded; the run stays open until its
/// master closes it or its master's pane is gone (ISS-1246).
pub(crate) fn note_subagent_stop(ctl: &Arc<Control>, child: &str, at_ms: i64, lead: Option<&str>) {
    let transcript = lead
        .map(Path::new)
        .filter(|p| p.is_absolute())
        .and_then(|p| runner_core::transcript_age::child_transcript(p, child))
        .map(|p| p.to_string_lossy().into_owned());
    let mut held = ctl.ledger.lock().expect("ledger poisoned");
    let Some(led) = held.as_mut() else { return };
    match led.run_for_agent(child) {
        Ok(Some(run)) => match led.note_turn_end(&run.run_id, at_ms, transcript.as_deref()) {
            Ok(_) => tracing::info!(
                "[control] run {}: subagent {child} ended a turn, and the run stays open until its master closes it",
                run.run_id
            ),
            Err(e) => tracing::warn!("[control] cannot note {child}'s turn end: {e}"),
        },
        Ok(None) => tracing::debug!("[control] subagent {child} answered to no declared run"),
        Err(e) => tracing::warn!("[control] cannot read the run for {child}: {e}"),
    }
}

/// What a `SubagentStart` with no pending declaration turned out to be.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum StartKind {
    /// This child already holds an open run, so its start is a repeat of one already handled.
    Replay(String),
    /// This box holds no row for this child's work.
    Undeclared,
    /// This box could not read its own ledger, so it knows neither of the above.
    Unreadable(String),
}

pub(crate) fn classify_start(read: Result<Option<String>, String>) -> StartKind {
    match read {
        Ok(Some(run_id)) => StartKind::Replay(run_id),
        Ok(None) => StartKind::Undeclared,
        Err(e) => StartKind::Unreadable(e),
    }
}

pub(crate) fn unreadable_ledger(ctl: &Arc<Control>, child: &str, e: &str) {
    let detail = format!("could not read the declared runs when subagent {child} started: {e}");
    tracing::warn!("[control] {detail} — this box knows neither that the work was declared nor that it was not");
    if let Some(dir) = ctl.config_dir.as_deref() {
        runner_core::degraded::mark(
            dir,
            &runner_core::degraded::Mark::new(
                runner_core::degraded::Kind::Degraded,
                runner_core::degraded::Source::Daemon,
                &detail,
                runner_core::degraded::Run::Unknown(
                    "the declared runs could not be read, so this box knows of none",
                ),
            )
            .by_child(child, None),
        );
    }
}

/// A subagent of a shipped role that no declared run takes. `declared` is the
/// run its master did declare and why this subagent is not that run's, where
/// there was one: the master then took the step, and the journal says what
/// did not match rather than that nothing was declared.
pub(crate) fn undeclared_child(
    ctl: &Arc<Control>,
    child: &str,
    agent_type: Option<&str>,
    declared: Option<&(String, String)>,
) {
    let Some(role) = agent_type else {
        tracing::debug!("[control] subagent {child} answers to no declared run");
        return;
    };
    let dir = ctl.config_dir.clone();
    let ships_it = dir
        .as_deref()
        .and_then(runner_core::dispatch_gate::shipped_roles)
        .is_some_and(|roles| runner_core::dispatch_gate::shipped(&roles, role).is_some());
    if !ships_it {
        tracing::debug!("[control] subagent {child} ({role}) answers to no declared run");
        return;
    }
    let (detail, owed) = match declared {
        None => (
            format!("subagent {child} started as `{role}` with nothing declared for it"),
            "The master was required to run `forge-runner run declare` first.".to_string(),
        ),
        Some((run_id, why)) => (
            format!(
                "subagent {child} started as `{role}`, and the run its master declared, {run_id}, is not its: {why}"
            ),
            format!(
                "The master did declare run {run_id}; it was for another dispatch, and it stays unbound for that one."
            ),
        ),
    };
    tracing::error!(
        "[control] UNDECLARED HAND-OFF: {detail} — this box holds no row for that work, so nothing \
         will reap it, the load count is short, and those issues will never be offered again. {owed}"
    );
    if let Some(dir) = dir.as_deref() {
        runner_core::degraded::mark(
            dir,
            &runner_core::degraded::Mark::new(
                runner_core::degraded::Kind::Undeclared,
                runner_core::degraded::Source::Daemon,
                &detail,
                runner_core::degraded::Run::Unknown(match declared {
                    None => "nothing was declared for it",
                    Some(_) => "the one run its master declared was for another dispatch",
                }),
            )
            .by_child(child, Some(role)),
        );
    }
}

pub(crate) fn note_master_pane(
    ctl: &Arc<Control>,
    session_id: &str,
    conversation_id: Option<&str>,
) {
    let Some(project_id) = ctl.masters.project_for_session(session_id) else {
        return;
    };
    let Some(pane) = ctl.masters.pane_for_session(session_id) else {
        return;
    };
    let mut held = ctl.ledger.lock().expect("ledger poisoned");
    let Some(led) = held.as_mut() else { return };
    if let Err(e) = led.note_master(
        &project_id,
        &pane,
        conversation_id,
        Some(session_id),
        &ctl.boot_id,
    ) {
        tracing::warn!("[control] cannot record {project_id}'s master pane: {e}");
    }
}

/// A master's subagents as Claude Code names them, bound against a plugin copy
/// as this daemon syncs one (ISS-1378, ported to the split crates).
#[cfg(test)]
mod role_tests {
    use super::*;
    use runner_core::dispatch_gate::BUILDER;
    use runner_core::ledger::{Ledger, NewRun};

    const BOOT: &str = "boot-1";
    const MASTER: &str = "sess-a";

    /// A box whose one plugin copy, named `forge` by its manifest, ships `roles`.
    fn a_box(roles: &[&str]) -> (Arc<Control>, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("forge-roles-{}", uuid::Uuid::new_v4()));
        let plugin = dir.join("marketplaces/SidCorp-co__forge-plugin/plugin");
        std::fs::create_dir_all(plugin.join("agents")).unwrap();
        std::fs::create_dir_all(plugin.join(".claude-plugin")).unwrap();
        std::fs::write(
            plugin.join(".claude-plugin/plugin.json"),
            r#"{"name": "forge", "version": "1"}"#,
        )
        .unwrap();
        for role in roles {
            std::fs::write(plugin.join("agents").join(format!("{role}.md")), "---\n").unwrap();
        }
        let ledger = Ledger::open(&dir.join("ledger.db")).unwrap();
        let ctl = Arc::new(Control {
            tokens: crate::session_tokens::SessionTokens::at(dir.join("tokens.json")),
            activity: Arc::new(runner_core::agent_activity::Activities::new()),
            masters: Arc::new(crate::master::Masters::default()),
            ledger: Arc::new(std::sync::Mutex::new(Some(ledger))),
            boot_id: BOOT.into(),
            config_dir: Some(dir.clone()),
            promises: std::sync::Mutex::new(GateMemory::default()),
            drain: Arc::new(crate::drain::Drain::new(None)),
            hosts: Arc::new(runner_platform::subagent_host::ProcHosts::system()),
            core: None,
        });
        (ctl, dir)
    }

    fn declare(ctl: &Arc<Control>, run_id: &str) {
        let mut held = ctl.ledger.lock().unwrap();
        held.as_mut()
            .unwrap()
            .create_run_group(NewRun {
                run_id: run_id.into(),
                project_id: "proj-1".into(),
                master_session_id: MASTER.into(),
                worktree_path: format!("/w/{run_id}").into(),
                boot_id: BOOT.into(),
                issue_keys: vec![format!("ISS-{}", run_id.trim_start_matches("run-"))],
                role: None,
                requirements: Vec::new(),
                request: None,
                name: None,
                worktree_origin: runner_core::ledger::TreeOrigin::Created,
                worktree_base: None,
                tree_project: None,
            })
            .unwrap();
    }

    fn bound(ctl: &Arc<Control>, run_id: &str) -> Option<String> {
        let held = ctl.ledger.lock().unwrap();
        held.as_ref()
            .unwrap()
            .run(run_id)
            .unwrap()
            .unwrap()
            .agent_id
    }

    fn end(ctl: &Arc<Control>, run_id: &str) {
        let held = ctl.ledger.lock().unwrap();
        held.as_ref()
            .unwrap()
            .end_run(run_id, "master", "done")
            .unwrap();
    }

    fn started(ctl: &Arc<Control>, child: &str, role: &str) {
        bind_declared(ctl, Some(child), Some(role), MASTER, 0, None);
    }

    fn dispatch(role: &str, tool_use: &str) -> runner_core::dispatch_gate::Dispatch {
        runner_core::dispatch_gate::Dispatch {
            agent_id: None,
            subagent_type: Some(role.into()),
            tool_use_id: Some(tool_use.into()),
            transcript_path: None,
        }
    }

    /// Claude Code sends `forge:runner`, and a dispatch to it with nothing
    /// declared is refused; the bare stem is the same role by the same rule.
    #[test]
    fn a_dispatch_to_a_shipped_role_by_its_namespaced_name_is_gated() {
        let (ctl, dir) = a_box(&["runner", "reviewer"]);
        for role in ["forge:runner", "runner"] {
            let reply = dispatch_gate_reply(&ctl, dispatch(role, "toolu_1"), MASTER);
            assert!(
                !reply.ok,
                "`{role}` with nothing declared went through the gate: {reply:?}"
            );
        }
        let helper = dispatch_gate_reply(&ctl, dispatch("Explore", "toolu_2"), MASTER);
        assert!(helper.ok, "a helper is not the gate's subject");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A helper the master starts before the run's subagent leaves the run
    /// for the subagent dispatched for it.
    #[test]
    fn a_helper_started_first_does_not_take_the_run() {
        let (ctl, dir) = a_box(&["runner"]);
        declare(&ctl, "run-1");
        started(&ctl, "helper-1", "Explore");
        assert_eq!(bound(&ctl, "run-1"), None, "a helper took the run");
        started(&ctl, "agent-1", "forge:runner");
        assert_eq!(bound(&ctl, "run-1").as_deref(), Some("agent-1"));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// ISS-1366 (FB-780): a master declares a run, then wakes a finished
    /// builder with `SendMessage`. That resume makes no Agent call, so it
    /// takes no run: the run waits for the Agent call the gate lets through,
    /// whose subagent binds it, and the woken builder is held to nothing.
    #[test]
    fn a_finished_builder_woken_by_send_message_leaves_the_declared_run_to_the_next_dispatch() {
        let (ctl, dir) = a_box(&["runner"]);
        declare(&ctl, "run-1");
        assert!(dispatch_gate_reply(&ctl, dispatch(BUILDER, "toolu_1"), MASTER).ok);
        started(&ctl, "agent-1", BUILDER);
        assert_eq!(bound(&ctl, "run-1").as_deref(), Some("agent-1"));
        end(&ctl, "run-1");
        declare(&ctl, "run-2");
        // `SendMessage` to agent-1: no Agent call, no gate, one `SubagentStart`.
        started(&ctl, "agent-1", BUILDER);
        assert_eq!(
            bound(&ctl, "run-2"),
            None,
            "a finished builder woken by SendMessage took the run declared for the next dispatch"
        );
        let next = dispatch_gate_reply(&ctl, dispatch(BUILDER, "toolu_2"), MASTER);
        assert!(
            next.ok,
            "the dispatch the run was declared for was refused: {next:?}"
        );
        assert_eq!(next.job_id.as_deref(), Some("run-2"));
        started(&ctl, "agent-2", BUILDER);
        assert_eq!(bound(&ctl, "run-2").as_deref(), Some("agent-2"));
        let held = ctl.ledger.lock().unwrap();
        assert!(
            held.as_ref()
                .unwrap()
                .run_for_agent("agent-1")
                .unwrap()
                .is_none(),
            "the woken builder is held to a run it never took"
        );
        drop(held);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The same resume landing between the gate's answer and the dispatched
    /// subagent's start leaves the run to the subagent that call started.
    #[test]
    fn a_resume_between_the_gate_and_the_dispatched_start_does_not_take_the_run() {
        let (ctl, dir) = a_box(&["runner"]);
        declare(&ctl, "run-1");
        assert!(dispatch_gate_reply(&ctl, dispatch(BUILDER, "toolu_1"), MASTER).ok);
        started(&ctl, "agent-1", BUILDER);
        end(&ctl, "run-1");
        declare(&ctl, "run-2");
        assert!(dispatch_gate_reply(&ctl, dispatch(BUILDER, "toolu_2"), MASTER).ok);
        started(&ctl, "agent-1", BUILDER);
        assert_eq!(
            bound(&ctl, "run-2"),
            None,
            "the resume took the promised run"
        );
        started(&ctl, "agent-2", BUILDER);
        assert_eq!(bound(&ctl, "run-2").as_deref(), Some("agent-2"));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A dispatch no declaration waits for, while the master's latest run is
    /// held, is refused naming that run, its issues, the subagent holding it
    /// and the tool call that started it, never as work nobody declared.
    #[test]
    fn an_undeclared_dispatch_names_the_run_its_master_declared_and_what_holds_it() {
        let (ctl, dir) = a_box(&["runner"]);
        declare(&ctl, "run-259");
        assert!(dispatch_gate_reply(&ctl, dispatch(BUILDER, "toolu_1"), MASTER).ok);
        started(&ctl, "agent-1", BUILDER);
        let r = dispatch_gate_reply(&ctl, dispatch(BUILDER, "toolu_2"), MASTER);
        assert!(!r.ok && hook_denies(&r), "{r:?}");
        let why = r.reason.unwrap_or_default();
        assert!(
            !why.contains("nothing on this box has been told"),
            "a master that declared a run was told it declared nothing: {why}"
        );
        for named in [
            "run run-259",
            "ISS-259",
            "subagent agent-1",
            "toolu_1",
            "forge-runner run declare",
            "forge-runner run close run-259",
        ] {
            assert!(
                why.contains(named),
                "the refusal does not name {named}: {why}"
            );
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The tool call that started a run is kept while the run is held and
    /// forgotten once it ends, so the gate's memory holds only runs a refusal
    /// can still name (cleanup 21284cd0, debt a966be04).
    #[test]
    fn the_call_that_started_a_run_is_forgotten_once_the_run_ends() {
        let (ctl, dir) = a_box(&["runner"]);
        declare(&ctl, "run-1");
        assert!(dispatch_gate_reply(&ctl, dispatch(BUILDER, "toolu_1"), MASTER).ok);
        started(&ctl, "agent-1", BUILDER);
        end(&ctl, "run-1");
        declare(&ctl, "run-2");
        assert!(dispatch_gate_reply(&ctl, dispatch(BUILDER, "toolu_2"), MASTER).ok);
        started(&ctl, "agent-2", BUILDER);
        let memory = ctl.promises.lock().unwrap();
        let kept: Vec<_> = memory.started_by.keys().cloned().collect();
        assert_eq!(
            kept,
            vec!["run-2".to_string()],
            "an ended run's call is kept"
        );
        drop(memory);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// With the inventory unread the gate lets a dispatch through and
    /// promises the run only to one that could be the run's, so the worker
    /// binds it and a helper sent first does not (ISS-1390).
    #[test]
    fn with_no_inventory_the_promised_plugin_role_binds_and_a_helper_does_not() {
        let (ctl, dir) = a_box(&["runner"]);
        std::fs::remove_dir_all(dir.join("marketplaces")).unwrap();
        declare(&ctl, "run-1");
        assert!(dispatch_gate_reply(&ctl, dispatch("Explore", "toolu_h"), MASTER).ok);
        assert!(dispatch_gate_reply(&ctl, dispatch("forge:runner", "toolu_1"), MASTER).ok);
        started(&ctl, "helper-1", "Explore");
        assert_eq!(bound(&ctl, "run-1"), None, "a helper took the promise");
        started(&ctl, "agent-1", "forge:runner");
        assert_eq!(bound(&ctl, "run-1").as_deref(), Some("agent-1"));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A conversation transcript holding `entries`, one JSON line each, as
    /// Claude Code writes a master's.
    fn conversation(dir: &Path, entries: &[serde_json::Value]) -> std::path::PathBuf {
        let path = dir.join(format!("{}.jsonl", uuid::Uuid::new_v4()));
        let text: String = entries.iter().map(|e| format!("{e}\n")).collect();
        std::fs::write(&path, text).unwrap();
        path
    }

    fn append(path: &Path, entry: serde_json::Value) {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().append(true).open(path).unwrap();
        writeln!(f, "{entry}").unwrap();
    }

    /// The assistant entry carrying the call `id`.
    fn called(id: &str) -> serde_json::Value {
        serde_json::json!({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "tool_use", "id": id, "name": "Agent", "input": {"subagent_type": "forge:runner"}}
        ]}})
    }

    /// The result Claude Code 2.1.312 writes for a call a `PreToolUse` hook
    /// denied, as read back from a master's transcript on this box.
    fn refused(id: &str) -> serde_json::Value {
        serde_json::json!({"type": "user", "message": {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": id, "is_error": true,
             "content": "PreToolUse:Agent hook error: Hold \u{2014} send what the brief verb prints, unchanged."}
        ]}})
    }

    /// The result of a call that started its subagent in the background.
    fn launched(id: &str) -> serde_json::Value {
        serde_json::json!({"type": "user", "message": {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": id,
             "content": [{"type": "text", "text": "Async agent launched successfully."}]}
        ]}})
    }

    /// A dispatch whose hook named `transcript` as its conversation's.
    fn dispatch_from(
        role: &str,
        tool_use: &str,
        transcript: &Path,
    ) -> runner_core::dispatch_gate::Dispatch {
        runner_core::dispatch_gate::Dispatch {
            transcript_path: Some(transcript.to_string_lossy().into_owned()),
            ..dispatch(role, tool_use)
        }
    }

    /// Whether the pane's hook prints a deny for `reply`.
    fn hook_denies(reply: &ClaimReply) -> bool {
        gate_denial(reply).is_some()
    }

    /// ISS-737: a sibling `PreToolUse` hook refused the dispatch the run was
    /// promised to, so no subagent started; the next dispatch takes the run.
    #[test]
    fn a_dispatch_refused_by_another_hook_leaves_the_declaration_to_the_next_one() {
        let (ctl, dir) = a_box(&["runner"]);
        declare(&ctl, "run-1");
        let t = conversation(&dir, &[called("toolu_1")]);
        let first = dispatch_gate_reply(&ctl, dispatch_from("forge:runner", "toolu_1", &t), MASTER);
        assert!(first.ok, "{first:?}");
        append(&t, refused("toolu_1"));
        append(&t, called("toolu_2"));
        let again = dispatch_gate_reply(&ctl, dispatch_from("forge:runner", "toolu_2", &t), MASTER);
        assert!(
            again.ok,
            "the dispatch after a refused one was refused, though the run it was promised to started nothing: {again:?}"
        );
        assert_eq!(again.job_id.as_deref(), Some("run-1"));
        started(&ctl, "agent-1", "forge:runner");
        assert_eq!(bound(&ctl, "run-1").as_deref(), Some("agent-1"));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Two dispatches in one message: the first holds the run until its
    /// result is written, and the second is refused naming the run, the call
    /// and that it is in flight, never as work nobody declared.
    #[test]
    fn a_sibling_dispatch_still_in_flight_is_refused_naming_the_run_and_the_call() {
        let (ctl, dir) = a_box(&["runner"]);
        declare(&ctl, "run-1");
        let t = conversation(&dir, &[]);
        assert!(dispatch_gate_reply(&ctl, dispatch_from("forge:runner", "toolu_1", &t), MASTER).ok);
        let second =
            dispatch_gate_reply(&ctl, dispatch_from("forge:runner", "toolu_2", &t), MASTER);
        assert!(!second.ok, "one declaration covered two subagents");
        assert!(
            hook_denies(&second),
            "the hook lets this refusal through: {second:?}"
        );
        let why = second.reason.unwrap_or_default();
        assert!(
            !why.contains("nothing on this box has been told"),
            "a declared run was refused as undeclared: {why}"
        );
        for named in ["run-1", "toolu_1", "in flight", "forge-runner run declare"] {
            assert!(
                why.contains(named),
                "the refusal does not name {named}: {why}"
            );
        }
        // The first call answered without an error: it started a subagent,
        // which takes the run, so a second hand-off still needs its own.
        append(&t, called("toolu_1"));
        append(&t, launched("toolu_1"));
        let third = dispatch_gate_reply(&ctl, dispatch_from("forge:runner", "toolu_3", &t), MASTER);
        assert!(
            !third.ok,
            "a launched call's run was handed to a second subagent"
        );
        let why = third.reason.unwrap_or_default();
        assert!(
            why.contains("toolu_1") && why.contains("started a subagent"),
            "{why}"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The call a run is promised to, asked again, keeps its answer, and so
    /// does the call it moved to.
    #[test]
    fn the_same_call_asked_again_keeps_its_answer_before_and_after_the_promise_moves() {
        let (ctl, dir) = a_box(&["runner"]);
        declare(&ctl, "run-1");
        let t = conversation(&dir, &[called("toolu_1")]);
        for _ in 0..2 {
            let r = dispatch_gate_reply(&ctl, dispatch_from("forge:runner", "toolu_1", &t), MASTER);
            assert!(r.ok, "{r:?}");
        }
        append(&t, refused("toolu_1"));
        for _ in 0..2 {
            let r = dispatch_gate_reply(&ctl, dispatch_from("forge:runner", "toolu_2", &t), MASTER);
            assert!(
                r.ok,
                "the call the run moved to lost it when asked again: {r:?}"
            );
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    /// With nothing declared, the refusal is the one it always was, whatever
    /// the conversation holds, and the hook denies it.
    #[test]
    fn an_undeclared_dispatch_is_refused_in_the_words_it_always_was() {
        let (ctl, dir) = a_box(&["runner"]);
        let t = conversation(&dir, &[called("toolu_1"), refused("toolu_1")]);
        let r = dispatch_gate_reply(&ctl, dispatch_from("forge:runner", "toolu_2", &t), MASTER);
        assert!(!r.ok);
        assert_eq!(
            r.reason.as_deref(),
            Some(runner_core::dispatch_gate::REFUSAL)
        );
        assert!(hook_denies(&r));
        declare(&ctl, "run-1");
        end(&ctl, "run-1");
        let r = dispatch_gate_reply(&ctl, dispatch_from("forge:runner", "toolu_3", &t), MASTER);
        assert_eq!(
            r.reason.as_deref(),
            Some(runner_core::dispatch_gate::REFUSAL)
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    /// While draining with the inventory unread, a run declared before the
    /// drain whose dispatch another hook refused passes to the retry, and a
    /// second subagent on it is still refused (ISS-737 review F1).
    #[test]
    fn while_draining_a_refused_dispatch_passes_its_run_to_the_retry() {
        let (ctl, dir) = a_box(&["runner"]);
        declare(&ctl, "run-1");
        let t = conversation(&dir, &[called("toolu_1")]);
        assert!(dispatch_gate_reply(&ctl, dispatch_from("forge:runner", "toolu_1", &t), MASTER).ok);
        append(&t, refused("toolu_1"));
        std::fs::remove_dir_all(dir.join("marketplaces")).unwrap();
        let attempt = ctl.drain.begin("an update").unwrap();
        ctl.drain.close_window_for_test(&attempt);
        let retry = dispatch_gate_reply(&ctl, dispatch_from("forge:runner", "toolu_2", &t), MASTER);
        assert!(
            retry.ok,
            "the retry of a refused dispatch was refused while draining: {retry:?}"
        );
        let second =
            dispatch_gate_reply(&ctl, dispatch_from("forge:runner", "toolu_3", &t), MASTER);
        assert!(!second.ok && hook_denies(&second), "{second:?}");
        started(&ctl, "agent-1", "forge:runner");
        assert_eq!(bound(&ctl, "run-1").as_deref(), Some("agent-1"));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A draining box refuses a hand-off it cannot account for (ISS-1223),
    /// and that refusal is one the pane's hook prints as a deny.
    #[test]
    fn a_hand_off_refused_while_draining_is_denied_by_the_hook() {
        let (ctl, dir) = a_box(&["runner"]);
        std::fs::remove_dir_all(dir.join("marketplaces")).unwrap();
        let attempt = ctl.drain.begin("an update").unwrap();
        ctl.drain.close_window_for_test(&attempt);
        let r = dispatch_gate_reply(&ctl, dispatch("forge:runner", "toolu_1"), MASTER);
        assert!(!r.ok, "{r:?}");
        assert!(
            hook_denies(&r),
            "the hook lets a draining box's refusal through: {r:?}"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A subagent still answering to an open run does not take a second.
    #[test]
    fn a_resumed_subagent_still_on_an_open_run_does_not_take_a_second() {
        let (ctl, dir) = a_box(&["runner"]);
        declare(&ctl, "run-1");
        started(&ctl, "agent-1", "forge:runner");
        declare(&ctl, "run-2");
        started(&ctl, "agent-1", "forge:runner");
        assert_eq!(bound(&ctl, "run-2"), None);
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[cfg(test)]
mod role_gate_tests {
    use super::role_mismatch;

    #[test]
    fn a_dispatch_as_another_role_is_refused_by_name_and_a_namespaced_one_is_the_same_role() {
        assert_eq!(role_mismatch("run-1", "qa", Some("forge:qa")), None);
        assert_eq!(role_mismatch("run-1", "forge:qa", Some("qa")), None);
        assert_eq!(role_mismatch("run-1", "qa", None), None);
        let why = role_mismatch("run-1", "qa", Some("forge:runner")).expect("a different role");
        assert!(
            why.contains("run run-1 was declared with --role qa")
                && why.contains("this dispatch is a forge:runner")
                && why.ends_with("Nothing was dispatched"),
            "{why}"
        );
    }
}
