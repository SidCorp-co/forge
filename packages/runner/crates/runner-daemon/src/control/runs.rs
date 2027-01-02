use super::*;
use runner_core::ledger::TreeOrigin;
use runner_transport::run_sessions::Said;

pub(crate) fn run_choice(
    ctl: &Arc<Control>,
    run_id: &str,
    choice: &str,
    why: &str,
    session_id: &str,
) -> ClaimReply {
    if !RESUME_CHOICES.contains(&choice) {
        return ClaimReply::refused(format!(
            "`{choice}` is not one of the three choices a resumed master may record: {}",
            RESUME_CHOICES.join(", ")
        ));
    }
    if why.trim().is_empty() {
        return ClaimReply::refused(
            "a choice needs its reason — say why in your own words, because the record is what the next reader has",
        );
    }
    let mut held = ctl.ledger.lock().expect("ledger poisoned");
    let Some(led) = held.as_mut() else {
        return ClaimReply::refused("this daemon has no ledger open, so it can record nothing");
    };
    // A choice is recorded once, and core is told the one recorded: a second
    // choice answered `ok` and replaced the first with nothing said (ISS-1312).
    if let Ok(Some(run)) = led.run(run_id) {
        if let (true, Some(chosen)) = (
            run.master_session_id == session_id,
            run.resume_choice.as_deref(),
        ) {
            return ClaimReply::refused(format!(
                "run {run_id} already has `{chosen}` recorded for it: \u{ab}{}\u{bb}. A choice is recorded once, so `{choice}` changed nothing",
                run.resume_choice_why.as_deref().unwrap_or("no reason recorded")
            ));
        }
    }
    match led.record_resume_choice(run_id, session_id, choice, why) {
        Ok(true) => {
            tracing::info!("[control] run {run_id}: this master chose to {choice} — {why}");
            ClaimReply {
                ok: true,
                job_id: Some(run_id.to_string()),
                agent_session_id: Some(session_id.to_string()),
                issue_key: None,
                reason: Some(choice.to_string()),
                deny: false,
            }
        }
        Ok(false) => ClaimReply::refused(format!(
            "run {run_id} is not one this pane inherited, so it is not this pane's to answer for"
        )),
        Err(e) => ClaimReply::refused(e.to_string()),
    }
}

/// The refusal for a pane resumed holding runs it has not answered for, if it holds any.
fn unanswered_inherited(
    led: &runner_core::ledger::Ledger,
    session_id: &str,
    boot_id: &str,
) -> Option<ClaimReply> {
    match led.runs_awaiting_choice(session_id, boot_id) {
        Ok(pending) if !pending.is_empty() => {
            let names: Vec<String> = pending
                .iter()
                .map(|r| {
                    let keys = led
                        .issues(&r.run_id)
                        .map(|m| {
                            m.iter()
                                .map(|i| i.issue_key.clone())
                                .collect::<Vec<_>>()
                                .join(", ")
                        })
                        .unwrap_or_default();
                    format!("{} ({keys})", r.run_id)
                })
                .collect();
            Some(ClaimReply::refused(format!(
                "this pane was resumed holding {} run(s) it has not answered for yet: {}. Answer each one with `forge-runner run choice <run-id> continue|restart|leave --reason \"<why>\"` before declaring new work. Closing a run is not answering for it: the close records that the row ended, not what you decided, and a reason written there reaches no issue.",
                pending.len(),
                names.join("; ")
            )))
        }
        Ok(_) => None,
        Err(e) => Some(ClaimReply::refused(format!(
            "cannot read this pane's inherited runs: {e}"
        ))),
    }
}

/// Why core would not open a run over these issues, asked at declare time, or `None`.
///
/// A declaration is a row on this box and nothing else, so before this a run over an issue
/// a live `blocks` edge holds was accepted here, refused by core at every sweep, and
/// never reported to the master that dispatched it (HOP ISS-46, 19 refusals in 10
/// minutes). Core answers with the function the open calls, so the two cannot disagree.
///
/// Only a hold core names, or an issue at rest core names, is a refusal: the box reads no issue
/// status of its own, so what core admits is declared. A run over issues all closed, a release
/// judge, is one core admits (ISS-576). A core that cannot be reached, a box with no
/// core client, a token core will not take, and a core from before the route all leave the
/// declaration to be written as it always was, because the open at the next sweep asks the
/// same question and a master must still be able to declare while core is down. That
/// silence is logged by name, never swallowed.
pub(crate) async fn preflight_refusal(
    core: Option<&runner_transport::CoreClient>,
    project_id: &str,
    issue_keys: &[String],
    said: Said<'_>,
) -> Option<String> {
    let client = core?;
    match runner_transport::run_sessions::preflight(client, project_id, issue_keys, said).await {
        Ok(()) => None,
        Err(runner_platform::error::Error::Held { said, .. }) => Some(format!(
            "core would not open a run over these issues, so nothing was declared: {said}. A dispatch on them would be accepted by this box and refused at every sweep. Declare it once the hold named above has lifted. Nothing was recorded"
        )),
        // FB-273: a take on an issue at rest, a parked one or a closed one beside one in work.
        // Core admits a run over issues all closed (ISS-576), so a judge never meets this arm.
        Err(runner_platform::error::Error::AtRest { said }) => Some(format!(
            "core would not open a run over these issues, so nothing was declared: {said}"
        )),
        // A fault of what was declared, such as a name that is only issue keys (ISS-2094): the open
        // would earn the same answer and end the run, so it is said here, before a row is written.
        // FB-1931: a builder over an issue whose requirement has no current revision; core names
        // the requirement and who may accept its revision, and no sweep lifts it.
        Err(runner_platform::error::Error::Unagreed { said }) => Some(format!(
            "core would not open a building run over these issues, so nothing was declared: {said}. Nothing was recorded"
        )),
        // Any other refusal core names: the open would earn it too, so the declaration is not
        // written to succeed beside it (FB-1931).
        Err(runner_platform::error::Error::Refused { said, .. }) => Some(format!(
            "core would not open a run over these issues, so nothing was declared: {said}. Nothing was recorded"
        )),
        Err(runner_platform::error::Error::Malformed { named, .. }) => Some(format!(
            "core refuses this declaration as written: {}. Nothing was recorded",
            named.join("; ")
        )),
        Err(e) => {
            tracing::warn!(
                "[control] {project_id}: the declaration was not checked with core ({e}); it is written, and core's open at the next sweep asks the same question"
            );
            None
        }
    }
}

/// What a master declares: the project, the issues, the tree, and the role it will dispatch.
pub(crate) struct Declaration<'a> {
    pub project_id: &'a str,
    pub issue_keys: &'a [String],
    pub worktree_path: &'a str,
    pub role: Option<&'a str>,
    /// The requirements the run works, in place of any issue (ISS-735, ISS-2094).
    pub requirements: &'a [String],
    pub request: Option<&'a str>,
    /// The run's name in plain words (`--name`), which core's own door reads.
    pub name: Option<&'a str>,
    /// The branch to cut the tree on, where the box is to cut it for the run (`--cut`). `None`
    /// adopts a tree that already stands (ISS-1016).
    pub cut: Option<super::cut::Cut<'a>>,
    /// What a scope builder owns (`--scope`): a module, code area or standard (ISS-1637).
    pub scope: Option<&'a str>,
    /// The builder this run is declared for (`--agent`), where the master resumes one rather than
    /// dispatching a new subagent: a resume makes no Agent call, so the run is bound here.
    pub agent: Option<&'a str>,
    pub seated: bool,
    pub dry_run: bool,
}

/// A graceful stop, as a CI agent drains for an upgrade: finish what is held,
/// take nothing new. Core decided it; the box only refuses by it.
fn draining_refusal(ctl: &Control, project_id: &str) -> Option<String> {
    let live = ctl.masters.get(project_id).map(|(session, _)| session)?;
    let because = ctl.masters.draining(project_id, &live)?;
    Some(format!(
        "this master is draining and declares no new run: {because}. {} Leave the issue unclaimed for its successor, which core places on the first sweep that finds no run this pane holds still working and it at its prompt, resuming this conversation. Nothing was recorded",
        open_now(ctl, project_id)
    ))
}

/// What this pane holds open on the box now, read off the ledger at the refusal rather than from
/// core's last sweep, so a run the master just closed is not named open for half a minute more
/// (FB-1879, ISS-2284 c128).
fn open_now(ctl: &Control, project_id: &str) -> String {
    let held = ctl.ledger.lock().expect("ledger poisoned");
    let read = held.as_ref().map(|led| {
        let row = led.master_for_project(project_id).ok().flatten();
        crate::master_exit::holding(led, row.as_ref(), Some(&ctl.boot_id))
    });
    match read {
        Some(Ok(crate::master_exit::Holding::Nothing)) => {
            "On this box now this pane holds no open run, so core replaces it on its next sweep."
                .to_string()
        }
        Some(Ok(crate::master_exit::Holding::These(runs))) => format!(
            "On this box now this pane still holds {}.",
            runs.iter()
                .map(|r| format!("{} ({})", r.run_id, r.issues.join(", ")))
                .collect::<Vec<_>>()
                .join("; ")
        ),
        Some(Ok(crate::master_exit::Holding::Unknown(why))) => {
            format!("Which runs this pane holds now cannot be read on this box: {why}.")
        }
        Some(Err(e)) => {
            format!("This box's registry could not be read for the runs it holds: {e}.")
        }
        None => "This box has no registry open to read the runs it holds.".to_string(),
    }
}

/// Why a run over `requirements` cannot be declared, or `None` (ISS-735, ISS-2094): it takes no
/// issue and names its role; what that role may do on them is core's to hold.
pub(crate) fn requirement_refusal(
    requirements: &[String],
    issue_keys: &[String],
    role: Option<&str>,
    over_request: bool,
) -> Option<String> {
    if requirements.is_empty() {
        return (issue_keys.is_empty() && !over_request).then(|| DECLARE_NO_SUBJECT.to_string());
    }
    let misshapen = requirements.iter().find(|req| {
        !req.to_ascii_uppercase()
            .strip_prefix("REQ-")
            .is_some_and(|n| {
                !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()) && !n.starts_with('0')
            })
    });
    if let Some(req) = misshapen {
        return Some(format!(
            "`{req}` is not a requirement reference — `--requirement` takes keys such as `REQ-76`. Nothing was recorded"
        ));
    }
    let named = requirements.join(", ");
    if !issue_keys.is_empty() {
        return Some(format!(
            "a run over {named} works those requirements and takes no issue; declare the issues as a run of their own. Nothing was recorded"
        ));
    }
    role.is_none().then(|| {
        format!(
            "a run over {named} names the role that does its work (`--role`; `qa` or `reviewer` to judge them). Nothing was recorded"
        )
    })
}

pub(crate) fn request_refusal(
    request: Option<&str>,
    requirements: &[String],
    issue_keys: &[String],
    name: Option<&str>,
) -> Option<String> {
    let request = request?;
    if request.trim().is_empty() || request.chars().any(char::is_whitespace) {
        return Some(format!(
            "`{request}` is not a room request reference — `--request` takes the heard message's id as the owed read lists it, or its chat message id. Nothing was recorded"
        ));
    }
    if !issue_keys.is_empty() || !requirements.is_empty() {
        return Some(format!(
            "a run over room request {request} takes no issue and no requirement beside it; code still goes through an issue, declared as a run of its own. Nothing was recorded"
        ));
    }
    name.is_none_or(|n| n.trim().is_empty()).then(|| {
        format!(
            "a run over room request {request} names what it delivers in a few plain words (`--name`), which every screen shows it by. Nothing was recorded"
        )
    })
}

/// Why these issue references cannot be declared as one run, or `None`.
fn keys_refusal(issue_keys: &[String]) -> Option<String> {
    if let Some(bad) = issue_keys.iter().find(|k| !is_issue_key(k)) {
        return Some(format!(
            "`{bad}` is not an issue reference — a declaration takes one per issue the subagent is being given, each a display id such as `ISS-42` or your project's own prefix, or the bare number. Nothing was recorded"
        ));
    }
    // Refused here rather than trimmed to fit: the keys are what the caller
    // declared and dropping the seventeenth would be this box deciding which
    // issue the run is not about. Refused here rather than downstream because
    // core's refusal arrives at a sweep and not at this pane — one declaration
    // of 27 keys was answered `400` every twenty seconds for an hour and
    // forty-seven minutes, and the master that built it never saw one of them
    // (ISS-1284).
    let cap = runner_transport::run_sessions::MAX_ISSUE_KEYS;
    (issue_keys.len() > cap).then(|| format!(
        "a run carries at most {cap} issues and this declaration names {}. Core refuses more by name and the refusal reaches this box's sweep rather than this pane, so the run would be opened nowhere and retried for ever. Declare the work in groups of {cap} or fewer. Nothing was recorded",
        issue_keys.len()
    ))
}

fn unseated_refusal(
    seated: bool,
    cut: bool,
    worktree: &str,
    checkout: Option<&Path>,
) -> Option<String> {
    let same = |a: &Path, b: &Path| {
        std::fs::canonicalize(a).unwrap_or_else(|_| a.into())
            == std::fs::canonicalize(b).unwrap_or_else(|_| b.into())
    };
    (!seated && !cut && checkout.is_some_and(|c| same(c, Path::new(worktree)))).then(|| {
        format!(
            "{worktree} is this master's own checkout, and this pane's calls do not say whether its \
             session or a subagent makes them, so while the run is open the master would lose the \
             doors that are its alone. Declare it in a worktree of its own, `--worktree <new path> \
             --cut <branch>`. Nothing was recorded"
        )
    })
}

pub(crate) async fn run_declare_as(
    ctl: &Arc<Control>,
    holder: &Holder,
    declared: Declaration<'_>,
    session_id: &str,
    peer: Option<u32>,
) -> ClaimReply {
    let Declaration {
        project_id,
        issue_keys,
        worktree_path,
        role,
        requirements,
        request,
        name,
        cut,
        scope,
        agent,
        seated,
        dry_run,
    } = declared;
    // First, before anything is read or written: a drain that admits a run is
    // waiting on a queue it keeps refilling (ISS-1223). The permit is held to
    // the end of this function, past the ledger write, so a drain that begins
    // meanwhile waits for this row rather than reading the box idle without it.
    let _admitted = match ctl.drain.admit() {
        Ok(permit) => permit,
        Err(closed) => return ClaimReply::refused(closed.refusal),
    };
    let serves = match declaring_project(&ctl.masters, holder, project_id, session_id) {
        Ok(serves) => serves,
        Err(why) => return ClaimReply::refused(why),
    };
    // A record was matched by id or slug in `declaring_project`; a capability
    // minted before the record names an id or nothing.
    if !matches!(holder, Holder::Minted(_)) && serves != project_id {
        return ClaimReply::refused(format!(
            "this pane is the master for {serves} and cannot declare a run for {project_id}"
        ));
    }
    // Every row below is keyed by the project's id, never by the slug it was named by.
    let project_id = serves.as_str();
    if let Some(refused) = draining_refusal(ctl, project_id) {
        return ClaimReply::refused(refused);
    }
    if let Some(refused) = request_refusal(request, requirements, issue_keys, name)
        .or_else(|| requirement_refusal(requirements, issue_keys, role, request.is_some()))
        .or_else(|| keys_refusal(issue_keys))
    {
        return ClaimReply::refused(refused);
    }
    // The master's own checkout: the working directory of the Claude Code
    // process above whatever made this declaration, which is where the box
    // started the master pane. Unread off Linux, and then only the tree itself
    // is checked.
    let checkout = peer
        .and_then(|p| ctl.hosts.above(p))
        .and_then(|host| ctl.hosts.cwd(host.pid));
    if let Some(refused) =
        unseated_refusal(seated, cut.is_some(), worktree_path, checkout.as_deref())
    {
        return ClaimReply::refused(refused);
    }
    let paired = match tree_of(
        ctl,
        project_id,
        worktree_path,
        cut.is_some(),
        checkout.as_deref(),
    )
    .await
    {
        Ok(paired) => paired,
        Err(refused) => return ClaimReply::refused(refused),
    };
    let said = Said {
        role,
        requirements,
        request,
        run_name: name,
    };
    if let Some(refused) =
        preflight_refusal(ctl.core.as_deref(), project_id, issue_keys, said).await
    {
        return ClaimReply::refused(refused);
    }
    let cut_in = paired.as_ref().map(|p| p.checkout.clone()).or(checkout);
    let cut_from = cut.zip(cut_in.as_deref());
    let mut template = runner_core::ledger::NewRun {
        run_id: uuid::Uuid::new_v4().to_string(),
        project_id: project_id.to_string(),
        master_session_id: session_id.to_string(),
        worktree_path: std::path::PathBuf::from(worktree_path),
        boot_id: ctl.boot_id.clone(),
        issue_keys: issue_keys.to_vec(),
        role: role.map(str::to_string),
        requirements: requirements.to_vec(),
        request: request.map(str::to_string),
        name: name.map(str::to_string),
        worktree_origin: match cut_from {
            Some(_) => TreeOrigin::Created,
            None => TreeOrigin::Adopted,
        },
        worktree_base: None,
        tree_project: paired.as_ref().map(|p| p.project_id.clone()),
    };
    if dry_run {
        return dry_run_reply(ctl, &template, (scope, agent), cut_from.map(|(c, _)| c));
    }
    // Cut last, once every refusal that needs no tree has been taken, so a refused declaration
    // leaves nothing behind; one the ledger then refuses has its tree taken back below.
    let said = match cut_for(&mut template, cut_from, worktree_path).await {
        Ok(said) => said,
        Err(refused) => return refused,
    };
    let reply = record_declaration(ctl, holder, template, (scope, agent), session_id, peer);
    opened_or_uncut(ctl, reply, cut_from, worktree_path, (paired.as_ref(), said)).await
}

async fn cut_for(
    template: &mut runner_core::ledger::NewRun,
    cut_from: Option<(super::cut::Cut<'_>, &Path)>,
    worktree_path: &str,
) -> Result<Option<String>, ClaimReply> {
    let Some((c, from)) = cut_from else {
        return Ok(None);
    };
    let cut = super::cut::cut_tree(from, worktree_path, c)
        .await
        .map_err(ClaimReply::refused)?;
    template.worktree_base = Some(cut.base.clone());
    Ok(Some(cut.said(worktree_path, c.branch)))
}

async fn opened_or_uncut(
    ctl: &Arc<Control>,
    mut reply: ClaimReply,
    cut_from: Option<(super::cut::Cut<'_>, &Path)>,
    worktree_path: &str,
    (paired, cut_said): (Option<&super::pair::Paired>, Option<String>),
) -> ClaimReply {
    if let (false, Some((c, from))) = (reply.ok, cut_from) {
        super::cut::uncut_tree(from, worktree_path, c.branch).await;
    }
    if let (true, Some(run_id)) = (reply.ok, reply.job_id.clone()) {
        let opened = super::declare_open::open_at_declare(
            ctl,
            &crate::run_record::CoreSessions::of(ctl.core.as_deref()),
            &run_id,
        )
        .await;
        match opened {
            Ok(opened) => {
                let at_core = super::pair::said_over(paired, opened);
                reply.reason = Some(match cut_said {
                    Some(cut) => format!("{cut}; {at_core}"),
                    None => at_core,
                });
            }
            Err(lost) => {
                if let Some((c, from)) = cut_from {
                    super::cut::uncut_tree(from, worktree_path, c.branch).await;
                }
                return ClaimReply::refused(lost);
            }
        }
    }
    reply
}

// A tree to be cut must not stand yet; any other must already be a tree of this checkout.
async fn tree_of(
    ctl: &Control,
    project_id: &str,
    worktree: &str,
    cut: bool,
    checkout: Option<&Path>,
) -> Result<Option<super::pair::Paired>, String> {
    if cut {
        if let Some(refused) = super::cut::cut_refusal(worktree, checkout) {
            return Err(refused);
        }
        return Ok(cut_in_pair(ctl, project_id, worktree, checkout).await);
    }
    match tree_check(worktree, checkout).await {
        TreeCheck::Own => Ok(None),
        TreeCheck::Refused(refused) => Err(refused),
        TreeCheck::Other { tree, own } => {
            let checkout = checkout.unwrap_or(Path::new(""));
            pair_over(ctl, project_id, worktree, (&tree, &own), checkout)
                .await
                .map(Some)
        }
    }
}

async fn pair_over(
    ctl: &Control,
    project_id: &str,
    worktree: &str,
    (tree, own): (&Path, &Path),
    checkout: &Path,
) -> Result<super::pair::Paired, String> {
    let refuse = |why: &str| super::pair::unpaired(worktree, tree, checkout, own, why);
    let Some(core) = ctl.core.as_deref() else {
        return Err(refuse(
            "This box has no core to read its bindings from, so no pair can be confirmed.",
        ));
    };
    let rows = runner_transport::runners::list_me(core)
        .await
        .map_err(|e| {
            refuse(&format!(
                "The bindings that would pair it could not be read from core ({e}); declare again \
             once core answers."
            ))
        })?;
    let paired = super::pair::paired_by_repository(&rows, project_id, tree).await;
    paired.ok_or_else(|| refuse("No project this box is bound to has its checkout there."))
}

async fn cut_in_pair(
    ctl: &Control,
    project_id: &str,
    worktree: &str,
    checkout: Option<&Path>,
) -> Option<super::pair::Paired> {
    let core = ctl.core.as_deref()?;
    let rows = match runner_transport::runners::list_me(core).await {
        Ok(rows) => rows,
        Err(e) => {
            tracing::warn!(
                "[control] {project_id}: the bindings were not read for the cut at {worktree} ({e}); it is cut in the master's checkout"
            );
            return None;
        }
    };
    super::pair::paired_by_place(&rows, project_id, Path::new(worktree), checkout)
}

/// Write the declared run, under the master session the pane holds at the moment of writing, and
/// answer the reply the pane is told.
fn record_declaration(
    ctl: &Arc<Control>,
    holder: &Holder,
    template: runner_core::ledger::NewRun,
    (scope, agent): (Option<&str>, Option<&str>),
    session_id: &str,
    peer: Option<u32>,
) -> ClaimReply {
    let mut held = ctl.ledger.lock().expect("ledger poisoned");
    let Some(led) = held.as_mut() else {
        return ClaimReply::refused("this daemon has no ledger open, so it can record nothing");
    };
    if let Some(refused) = unanswered_inherited(led, session_id, &ctl.boot_id) {
        return refused;
    }
    let new_run = |session: &str| runner_core::ledger::NewRun {
        master_session_id: session.to_string(),
        ..template.clone()
    };
    // A record's run is written while the registry is held, under the session
    // it names for the pane at that moment: an adoption between the bound
    // above and this write would otherwise leave the row under the session it
    // replaced, or let a pane that had just stopped being the master declare.
    let (recorded, written) = match holder {
        Holder::Minted(m) => {
            let under = ctl
                .masters
                .while_declaring(&m.project, &m.pane, &m.session, |live| {
                    let written = led.create_run_for(new_run(live), scope, agent);
                    (
                        live.to_string(),
                        named_left_run(led, &new_run(live), written),
                    )
                });
            match under {
                Some(w) => w,
                None => {
                    return ClaimReply::refused(format!(
                        "pane {} stopped being this box's master for {} while the declaration was being written. Nothing was recorded",
                        m.pane, m.project
                    ))
                }
            }
        }
        Holder::Legacy { .. } => {
            let written = led.create_run_for(new_run(session_id), scope, agent);
            let present = ctl.masters.project_for_session(session_id).as_deref()
                == Some(template.project_id.as_str());
            let written = if present {
                named_left_run(led, &new_run(session_id), written)
            } else {
                written
            };
            (session_id.to_string(), written)
        }
    };
    match written {
        Ok(run) => {
            tracing::info!(
                "[control] {}: run {} declared over {:?}, its tree {} ({}){}",
                template.project_id,
                run.run_id,
                template.issue_keys,
                run.worktree_path.display(),
                run.worktree_origin.wire(),
                run.tree_project
                    .as_deref()
                    .map(|p| format!(", in the repository of paired project {p}"))
                    .unwrap_or_default()
            );
            note_host(ctl, led, &run.run_id, peer);
            ClaimReply {
                ok: true,
                job_id: Some(run.run_id),
                agent_session_id: Some(recorded),
                issue_key: template.issue_keys.first().cloned(),
                reason: None,
                deny: false,
            }
        }
        Err(e) => ClaimReply::refused(e.to_string()),
    }
}

fn dry_run_reply(
    ctl: &Arc<Control>,
    template: &runner_core::ledger::NewRun,
    (scope, agent): (Option<&str>, Option<&str>),
    cut: Option<super::cut::Cut<'_>>,
) -> ClaimReply {
    let mut held = ctl.ledger.lock().expect("ledger poisoned");
    let Some(led) = held.as_mut() else {
        return ClaimReply::refused("this daemon has no ledger open, so it can check nothing");
    };
    if let Some(refused) = unanswered_inherited(led, &template.master_session_id, &ctl.boot_id) {
        return refused;
    }
    if let Err(e) = led.check_run_for(template.clone(), scope, agent) {
        return ClaimReply::refused(format!("{e}. Dry run: nothing was recorded"));
    }
    let subject = if template.issue_keys.is_empty() {
        template.requirements.join(", ")
    } else {
        template.issue_keys.join(", ")
    };
    let tree = match cut {
        Some(c) => format!(
            "a tree cut at {} on new branch {} from {}",
            template.worktree_path.display(),
            c.branch,
            c.from.unwrap_or("origin's default branch")
        ),
        None => format!(
            "the tree that stands at {}",
            template.worktree_path.display()
        ),
    };
    ClaimReply {
        ok: true,
        job_id: None,
        agent_session_id: None,
        issue_key: template.issue_keys.first().cloned(),
        reason: Some(format!(
            "dry run: every check passed, and nothing was recorded and no tree cut. Declared without --dry-run, this box would record a run over {subject} in {tree}{}, and core would open it at the next sweep",
            template.role.as_deref().map(|r| format!(", dispatched as {r}")).unwrap_or_default()
        )),
        deny: false,
    }
}

fn named_left_run(
    led: &mut runner_core::ledger::Ledger,
    new: &runner_core::ledger::NewRun,
    written: runner_platform::error::Result<runner_core::ledger::Run>,
) -> runner_platform::error::Result<runner_core::ledger::Run> {
    match written {
        Err(e) => match led.left_by_replaced_session(new) {
            Ok(Some(why)) => Err(runner_platform::error::Error::Other(why)),
            _ => Err(e),
        },
        ok => ok,
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum TreeCheck {
    Own,
    Other { tree: PathBuf, own: PathBuf },
    Refused(String),
}

/// Why `worktree` is no tree a run can be declared over, or that it is another repository's.
///
/// A declaration names the tree its subagent works in, and the brief, the
/// held-tree readings and the release all read that tree later. Accepted
/// unread, a path a close had just given back was declared again and only the
/// plugin's brief noticed it was gone (orbit-forge, 2026-10-29). Git is asked
/// at the path itself: a linked worktree or a repository's main working tree
/// is a tree; anything else is refused naming the path and how to cut one.
/// Where `checkout`, the declaring master's own checkout, was read, the tree's
/// repository is compared with it. Where it was not — off Linux, or a peer
/// whose process could not be read — the comparison is not made and that is
/// logged, not refused: the box failing to read its own process table is no
/// fault of the declaration.
pub(crate) async fn tree_check(worktree: &str, checkout: Option<&Path>) -> TreeCheck {
    use runner_workspace::worktree::{kind_at, repository_of, Kind};
    let cut = format!(
        "Declare again with `--cut <branch>` to have this box cut it there for the run, or cut it \
         with `git worktree add {worktree} <branch>` from this project's checkout and declare \
         again to adopt it. Nothing was recorded"
    );
    let path = Path::new(worktree);
    if !path.is_absolute() {
        return TreeCheck::Refused(format!(
            "`{worktree}` is not an absolute path, and the tree a run works in is named by one: the \
             brief and the release read it from any directory. Nothing was recorded"
        ));
    }
    let what = match kind_at(path).await {
        Kind::Linked | Kind::MainWorkingTree => None,
        Kind::NotAWorktree if !path.exists() => Some(format!(
            "{worktree} does not exist, so no subagent can work in it — a closed run's worktree is \
             removed when the close gives it back"
        )),
        Kind::NotAWorktree => Some(format!("{worktree} is no git worktree")),
        Kind::Enclosed(top) => Some(format!(
            "{worktree} is a directory inside the checkout at {}, not a worktree's top level",
            top.display()
        )),
        Kind::Unknown => Some(format!(
            "git could not be asked what {worktree} is, so it cannot be taken for a worktree"
        )),
    };
    if let Some(what) = what {
        return TreeCheck::Refused(format!("{what}. {cut}"));
    }
    let Some(checkout) = checkout else {
        tracing::warn!(
            "[control] the declaring master's checkout could not be read, so the repository of {worktree} was not compared with it"
        );
        return TreeCheck::Own;
    };
    match (repository_of(path).await, repository_of(checkout).await) {
        (Ok(tree), Ok(own)) if tree != own => TreeCheck::Other { tree, own },
        (Ok(_), Ok(_)) => TreeCheck::Own,
        (tree, project) => {
            tracing::warn!(
                "[control] the repository of {worktree} was not compared with the master's checkout {}: {:?} / {:?}",
                checkout.display(),
                tree.err(),
                project.err()
            );
            TreeCheck::Own
        }
    }
}

pub(crate) fn is_issue_key(s: &str) -> bool {
    let body = match s.split_once('-') {
        Some((prefix, rest)) => {
            let len = prefix.chars().count();
            if !(2..=6).contains(&len) || !prefix.chars().all(|c| c.is_ascii_alphanumeric()) {
                return false;
            }
            if !prefix
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphabetic())
            {
                return false;
            }
            rest
        }
        None => s,
    };
    !body.is_empty() && body.len() <= 10 && body.chars().all(|c| c.is_ascii_digit())
}

/// A master's close: the run is ended on this box, and then its core session is closed through
/// the closer the sweep uses (`run_record::send_close`), so the lease it holds goes before the
/// close answers rather than a sweep later (ISS-929). The reply's `reason` says what core did: a
/// close core did not take now is owed, recorded the way the sweep records it, and the next
/// sweep sends it again.
#[cfg(test)]
pub(crate) async fn run_close(
    ctl: &Arc<Control>,
    run_id: &str,
    reason: Option<&str>,
    session_id: &str,
) -> ClaimReply {
    run_close_cutting(ctl, run_id, reason, session_id, false).await
}

pub(crate) async fn run_close_cutting(
    ctl: &Arc<Control>,
    run_id: &str,
    reason: Option<&str>,
    session_id: &str,
    cut_off: bool,
) -> ClaimReply {
    let ask = CloseAsk { reason, cut_off };
    match ctl.core.as_deref() {
        Some(core) => {
            close_with(
                ctl,
                run_id,
                ask,
                session_id,
                Some(&crate::run_record::CoreSessions(core)),
            )
            .await
        }
        None => {
            close_with::<crate::run_record::CoreSessions<'_>>(ctl, run_id, ask, session_id, None)
                .await
        }
    }
}

#[derive(Clone, Copy)]
struct CloseAsk<'a> {
    reason: Option<&'a str>,
    cut_off: bool,
}

#[cfg(test)]
pub(crate) async fn run_close_with<C: crate::run_record::SessionCloser>(
    ctl: &Arc<Control>,
    run_id: &str,
    reason: Option<&str>,
    session_id: &str,
    closer: Option<&C>,
) -> ClaimReply {
    let ask = CloseAsk {
        reason,
        cut_off: false,
    };
    close_with(ctl, run_id, ask, session_id, closer).await
}

async fn close_with<C: crate::run_record::SessionCloser>(
    ctl: &Arc<Control>,
    run_id: &str,
    ask: CloseAsk<'_>,
    session_id: &str,
    closer: Option<&C>,
) -> ClaimReply {
    let (run, standing, ended_before) = match end_by_master(ctl, run_id, ask, session_id) {
        Ok(ended) => ended,
        Err(refused) => return refused,
    };
    let (mut at_core, open) = close_at_core_now(ctl, closer, &run, standing.as_deref()).await;
    if let Some(by) = ended_before {
        at_core = format!(
            "it was already ended by {by}: \u{ab}{}\u{bb}, and that ending is unchanged; {at_core}",
            run.ended_reason.as_deref().unwrap_or("no reason recorded")
        );
    }
    ClaimReply {
        ok: true,
        job_id: Some(run_id.to_string()),
        agent_session_id: Some(session_id.to_string()),
        issue_key: None,
        reason: Some(at_core),
        deny: open,
    }
}

fn undelivered_refusal(run: &runner_core::ledger::Run, reason: Option<&str>) -> Option<String> {
    let request = run.request.as_deref()?;
    (run.ended_by.is_none() && reason.is_none_or(|r| r.trim().is_empty())).then(|| {
        format!(
            "run {} answers room request {request} and moves no issue, so its close says what was delivered: `forge-runner run close {} --reason \"<what was delivered, and where>\"`. Nothing was recorded",
            run.run_id, run.run_id
        )
    })
}

/// The run a close acts on, the run now standing in its tree, and who had already ended it.
type Ending = (runner_core::ledger::Run, Option<String>, Option<String>);

fn standing_over(
    led: &runner_core::ledger::Ledger,
    run: &runner_core::ledger::Run,
) -> Option<String> {
    led.open_run_at_tree(&run.worktree_path)
        .ok()
        .flatten()
        .map(|next| next.run_id)
        .filter(|next| next != &run.run_id)
}

/// Whether an ended run's core session is still this close's to send, or why it is not.
fn stands_open_at_core(
    run_id: &str,
    by: &str,
    run: &runner_core::ledger::Run,
) -> Result<(), String> {
    let ended = format!(
        "run {run_id} is already ended by {by}: \u{ab}{}\u{bb}. An ending is recorded once, so this close changed nothing",
        run.ended_reason.as_deref().unwrap_or("no reason recorded")
    );
    let Some(session) = run.session_id.as_deref() else {
        return Err(format!(
            "{ended}. It never opened a session at core, so no core session holds its issues"
        ));
    };
    if run.session_terminal_at.is_some() {
        return Err(format!("{ended}. Its core session {session} is closed"));
    }
    if run.close_refused_at.is_some() {
        return Err(format!(
            "{ended}. Its core session {session} is still open: core refused the box's close as malformed ({}) and would refuse it again unchanged. {}",
            run.close_refusal.as_deref().unwrap_or("no reason recorded"),
            who_ends_it(session)
        ));
    }
    Ok(())
}

fn who_ends_it(session: &str) -> String {
    format!(
        "A project admin or the session's owner ends it in core with `forge-runner api agent-sessions/{session}/cancel -X POST`, which frees the issues it holds"
    )
}

/// End the run on this box as its master's close, answering the row as it now reads and the run
/// standing in its tree, if any; or the refusal the pane is told.
fn end_by_master(
    ctl: &Arc<Control>,
    run_id: &str,
    ask: CloseAsk<'_>,
    session_id: &str,
) -> Result<Ending, ClaimReply> {
    let mut held = ctl.ledger.lock().expect("ledger poisoned");
    let Some(led) = held.as_mut() else {
        return Err(ClaimReply::refused(
            "this daemon has no ledger open, so it can record nothing",
        ));
    };
    match led.run(run_id) {
        Ok(Some(run))
            if run.master_session_id == session_id
                || closes_as_successor(ctl, &run, session_id) =>
        {
            let writing = (run.master_session_id != session_id && run.ended_by.is_none())
                .then(|| builder_still_writing(&run, runner_core::agent_activity::now_ms()))
                .flatten();
            if let (Some(w), false) = (writing.as_ref(), ask.cut_off) {
                return Err(ClaimReply::refused(
                    w.refusal(run_id, &run.master_session_id),
                ));
            }
            if let Some(refused) = undelivered_refusal(&run, ask.reason) {
                return Err(ClaimReply::refused(refused));
            }
            let mut reason = successor_reason(&run, session_id, ask.reason);
            if let Some(w) = writing {
                reason.push_str(&w.cut_note());
            }
            // An ending is recorded once (ISS-1312); a core session still open is closed anyway.
            if let Some(by) = run.ended_by.clone() {
                return match stands_open_at_core(run_id, &by, &run) {
                    Ok(()) => {
                        let standing = standing_over(led, &run);
                        Ok((run, standing, Some(by)))
                    }
                    Err(why) => Err(ClaimReply::refused(why)),
                };
            }
            // The id its claims were taken under, read before anything else
            // can stand in its tree: the next run's brief writes its own
            // there, and the sweep's close would give back that one (ISS-787).
            if let Some(holder) = crate::run_record::tree_claim_holder(&run.worktree_path) {
                if let Err(e) = led.note_claim_holder(run_id, &holder) {
                    tracing::warn!("[control] run {run_id}: the id its claims were taken under could not be kept ({e}); its close reads its tree instead");
                }
            }
            if let Err(e) = led.end_run(run_id, "master", &reason) {
                return Err(ClaimReply::refused(e.to_string()));
            }
            tracing::info!("[control] run {run_id} closed by its master");
            let ended = match led.run(run_id) {
                Ok(Some(ended)) => ended,
                _ => run,
            };
            let standing = standing_over(led, &ended);
            Ok((ended, standing, None))
        }
        Ok(Some(run)) => Err(ClaimReply::refused(another_master(ctl, run_id, &run))),
        Ok(None) => Err(ClaimReply::refused(format!("no run {run_id} on this box"))),
        Err(e) => Err(ClaimReply::refused(e.to_string())),
    }
}

pub(super) fn closes_as_successor(
    ctl: &Arc<Control>,
    run: &runner_core::ledger::Run,
    session_id: &str,
) -> bool {
    run.project_id.is_some()
        && ctl.masters.project_for_session(session_id).as_deref() == run.project_id.as_deref()
}

fn successor_reason(
    run: &runner_core::ledger::Run,
    session_id: &str,
    reason: Option<&str>,
) -> String {
    let said = reason.unwrap_or("the master said so");
    if run.master_session_id == session_id {
        return said.to_string();
    }
    format!(
        "{said} (closed by master session {session_id}, which succeeded the ended or replaced session {} that declared it)",
        run.master_session_id
    )
}

const STILL_WRITING_MS: i64 = 10 * 60 * 1000;

struct StillWriting {
    agent: String,
    transcript: String,
    silent_ms: i64,
}

impl StillWriting {
    fn refusal(&self, run_id: &str, declared_by: &str) -> String {
        format!(
            "run {run_id}'s builder {} is still writing under the replaced master session {declared_by}: its transcript {} was written {}s ago and its turn has not ended. Closing now cuts it off unseen. Wait for its turn to end, or close again with `forge-runner run close {run_id} --cut-off --reason <why>` to end it anyway",
            self.agent,
            self.transcript,
            self.silent_ms / 1000
        )
    }

    fn cut_note(&self) -> String {
        format!(
            "; its builder {} was cut off while still writing ({}s since its last transcript write)",
            self.agent,
            self.silent_ms / 1000
        )
    }
}

fn builder_still_writing(run: &runner_core::ledger::Run, now: i64) -> Option<StillWriting> {
    use runner_core::subagent_end::{self, Evidence};
    let agent = run.agent_id.clone()?;
    let transcript = run.agent_transcript.clone()?;
    let written = runner_core::transcript_age::written_at(std::path::Path::new(&transcript))?;
    let silent_ms = now.saturating_sub(written);
    let open_turn = matches!(
        subagent_end::of_run(run, now),
        Evidence::NoTurnEnd { .. } | Evidence::Resumed { .. } | Evidence::AwaitingReply { .. }
    );
    (open_turn && silent_ms <= STILL_WRITING_MS).then_some(StillWriting {
        agent,
        transcript,
        silent_ms,
    })
}

pub(super) fn another_master(
    ctl: &Arc<Control>,
    run_id: &str,
    run: &runner_core::ledger::Run,
) -> String {
    let live = run
        .project_id
        .as_deref()
        .and_then(|p| ctl.masters.live_for_project(p))
        .map(|(session, _)| session);
    if live.as_deref() == Some(run.master_session_id.as_str()) {
        return format!(
            "run {run_id} belongs to master session {}, which is still this project's live master on this box; that session closes it",
            run.master_session_id
        );
    }
    format!("run {run_id} belongs to another master")
}

/// Close an ended run's core session now, the ledger unlocked while core answers, and say what
/// came of it in a line the pane prints under `closed`, with whether the session is still open.
async fn close_at_core_now<C: crate::run_record::SessionCloser>(
    ctl: &Arc<Control>,
    closer: Option<&C>,
    run: &runner_core::ledger::Run,
    standing: Option<&str>,
) -> (String, bool) {
    use crate::run_record::CloseAtCore;
    let Some(session) = run.session_id.as_deref() else {
        return (
            "it never opened a session at core, so no core session holds its issues".into(),
            false,
        );
    };
    let Some(closer) = closer else {
        return (format!(
            "its core session {session} is still open: this daemon has no core client, so the sweep sends its close"
        ), true);
    };
    let sent = crate::run_record::send_close(closer, run, standing).await;
    let mut held = ctl.ledger.lock().expect("ledger poisoned");
    let Some(led) = held.as_mut() else {
        return (format!(
            "its core session {session} is still open: the ledger closed under this close, so the sweep sends it again"
        ), true);
    };
    let said = match crate::run_record::record_close(led, &run.run_id, sent) {
        CloseAtCore::Closed => {
            format!("its core session {session} is closed, and the issue leases it held with it")
        }
        CloseAtCore::Owed(why) => format!(
            "its core session {session} is still open: core did not take the close ({why}). The next sweep sends it again; until core takes it, the session holds its issue leases. {}",
            who_ends_it(session)
        ),
        CloseAtCore::Refused(why) => format!(
            "its core session {session} is still open: core refused the close as malformed ({why}) and will refuse it again unchanged, so it stays open until core reaps it. {}",
            who_ends_it(session)
        ),
        CloseAtCore::NoSession => {
            "it never opened a session at core, so no core session holds its issues".into()
        }
    };
    let open = said.contains(" is still open");
    (said, open)
}

#[cfg(test)]
mod preflight_tests {
    use super::*;

    fn keys() -> Vec<String> {
        vec!["ISS-46".to_string()]
    }

    #[tokio::test]
    async fn a_hold_core_names_refuses_the_declaration_by_name_and_sends_the_issues() {
        let (client, seen) = crate::test_core::fake_core(|_| {
            (
                422,
                r#"{"error":{"code":"ISSUE_BLOCKED","refusals":[{"code":"ISSUE_BLOCKED","path":"","detail":"a run session over these issues is refused. ISS-46: a live blocks edge holds it, ISS-44 is at in_progress"}]}}"#,
            )
        })
        .await;
        let why = preflight_refusal(Some(&client), "proj-1", &keys(), Said::default())
            .await
            .expect("a blocked issue is refused at declare");
        assert!(why.contains("ISS-46") && why.contains("ISS-44"), "{why}");
        assert!(why.contains("Nothing was recorded"), "{why}");
        let seen = seen.lock().unwrap();
        assert_eq!(seen[0].0, "/api/devices/me/run-sessions/preflight");
        assert!(seen[0].1.contains("ISS-46") && seen[0].1.contains("proj-1"));
    }

    /// FB-273: core refuses a take on an issue at rest by name, and that refusal is the pane's,
    /// not a core this box reads as unable to answer.
    #[tokio::test]
    async fn an_issue_at_rest_refuses_the_declaration_by_name() {
        let (client, _) = crate::test_core::fake_core(|_| {
            (
                422,
                r#"{"error":{"code":"ISSUE_AT_REST","refusals":[{"code":"ISSUE_AT_REST","path":"","detail":"a run session over these issues is refused. ISS-23 is at `needs_info` (Needs info), which is at rest. Return it from its park first (answer what it waits on), then declare again. Nothing was recorded."}]}}"#,
            )
        })
        .await;
        let why = preflight_refusal(Some(&client), "proj-1", &keys(), Said::default())
            .await
            .expect("a declaration over a parked issue was accepted; an issue at rest is refused at declare");
        assert!(
            why.contains("ISS-23") && why.contains("`needs_info`"),
            "{why}"
        );
        assert!(why.contains("Return it from its park"), "{why}");
        assert!(why.contains("Nothing was recorded"), "{why}");
    }

    /// ISS-576: a release judge is declared over the issues its release closed. Core admits a run
    /// over issues all closed, and the box holds no status rule of its own to refuse it with, so
    /// the declare-time answer and core's open agree: it is declared, and core was asked.
    #[tokio::test]
    async fn a_judge_over_closed_issues_core_admits_is_declared() {
        let (client, seen) = crate::test_core::fake_core(|_| (200, r#"{"ok":true}"#)).await;
        let judged = vec!["ISS-575".to_string(), "ISS-576".to_string()];
        assert_eq!(
            preflight_refusal(Some(&client), "proj-1", &judged, Said::default()).await,
            None,
            "a judge over closed issues core admits was refused at declare"
        );
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 1, "the declaration was not checked with core");
        assert_eq!(seen[0].0, "/api/devices/me/run-sessions/preflight");
        assert!(seen[0].1.contains("ISS-575") && seen[0].1.contains("ISS-576"));
    }

    // ISS-2094: core's refusal of a name reaches the pane that typed it, never a sweep's log
    #[tokio::test]
    async fn a_name_core_refuses_is_said_to_the_pane_and_nothing_is_declared() {
        let (client, _) = crate::test_core::fake_core(|_| {
            (
                400,
                r#"{"error":{"code":"RUN_SESSION_REFUSED","refusals":[{"code":"RUN_NAME_ONLY_KEYS","path":"/runName","detail":"the name is only issue keys"}]}}"#,
            )
        })
        .await;
        let why = preflight_refusal(Some(&client), "proj-1", &keys(), Said::default())
            .await
            .expect("refused");
        assert!(
            why.contains("runName: the name is only issue keys"),
            "{why}"
        );
        assert!(why.contains("Nothing was recorded"), "{why}");
    }

    #[tokio::test]
    async fn the_role_and_the_name_ride_the_preflight_body_only_when_given() {
        let (client, seen) = crate::test_core::fake_core(|_| (200, r#"{"ok":true}"#)).await;
        assert_eq!(
            preflight_refusal(
                Some(&client),
                "proj-1",
                &keys(),
                Said {
                    role: Some("qa"),
                    requirements: &[],
                    request: None,
                    run_name: Some("Room chat goes through the receiver")
                }
            )
            .await,
            None
        );
        assert_eq!(
            preflight_refusal(Some(&client), "proj-1", &keys(), Said::default()).await,
            None
        );
        let seen = seen.lock().unwrap();
        let with: serde_json::Value = serde_json::from_str(&seen[0].1).unwrap();
        let without: serde_json::Value = serde_json::from_str(&seen[1].1).unwrap();
        assert_eq!(with["role"], "qa");
        assert_eq!(with["runName"], "Room chat goes through the receiver");
        assert!(
            without.get("role").is_none() && without.get("runName").is_none(),
            "an absent role or name was sent: {without}"
        );
    }

    #[tokio::test]
    async fn the_role_and_the_name_ride_the_open_body_only_when_given() {
        let (client, seen) =
            crate::test_core::fake_core(|_| (200, r#"{"sessionId":"s","runId":"r"}"#)).await;
        let keys = keys();
        runner_transport::run_sessions::open(
            &client,
            "p",
            "r",
            &keys,
            "n",
            None,
            runner_transport::run_sessions::Said {
                role: Some("qa"),
                requirements: &[],
                request: None,
                run_name: Some("Room chat goes through the receiver"),
            },
        )
        .await
        .unwrap();
        runner_transport::run_sessions::open(
            &client,
            "p",
            "r",
            &keys,
            "n",
            None,
            runner_transport::run_sessions::Said::default(),
        )
        .await
        .unwrap();
        let seen = seen.lock().unwrap();
        let with: serde_json::Value = serde_json::from_str(&seen[0].1).unwrap();
        let without: serde_json::Value = serde_json::from_str(&seen[1].1).unwrap();
        assert_eq!(with["role"], "qa");
        // `name` stays this box's own label, and the master's words go beside it (ISS-2094)
        assert_eq!(with["runName"], "Room chat goes through the receiver");
        assert_eq!(with["name"], "n");
        assert!(without.get("role").is_none(), "{without}");
        assert!(without.get("runName").is_none(), "{without}");
    }

    #[tokio::test]
    async fn an_unblocked_issue_is_declared_as_before() {
        let (client, _) = crate::test_core::fake_core(|_| (200, r#"{"ok":true}"#)).await;
        assert!(
            preflight_refusal(Some(&client), "p", &keys(), Said::default())
                .await
                .is_none()
        );
    }

    #[tokio::test]
    async fn a_core_that_cannot_answer_leaves_the_declaration_to_the_open() {
        for status in [404u16, 401, 500, 503] {
            let (client, _) = match status {
                404 => crate::test_core::fake_core(|_| (404, "{}")).await,
                401 => crate::test_core::fake_core(|_| (401, "{}")).await,
                500 => crate::test_core::fake_core(|_| (500, "{}")).await,
                _ => crate::test_core::fake_core(|_| (503, "{}")).await,
            };
            assert!(
                preflight_refusal(Some(&client), "p", &keys(), Said::default())
                    .await
                    .is_none(),
                "status {status} refused a declaration core had not held"
            );
        }
        assert!(preflight_refusal(None, "p", &keys(), Said::default())
            .await
            .is_none());
    }
}

/// What `run declare` takes as the tree a subagent works in (ISS-737, seen on
/// orbit-forge 2026-10-29: a close removed the run's worktree and the next
/// declaration over that same path was accepted).
#[cfg(test)]
mod tree_tests {
    use super::*;

    const MASTER: &str = "sess-a";
    const PROJECT: &str = "proj-1";

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("forge-declare-tree-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn git(dir: &Path, args: &[&str]) {
        let out = std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    /// A repository with one commit, and a linked worktree of it at `<repo>/.claude/worktrees/iss-1`.
    fn repo_with_tree(at: &Path) -> (PathBuf, PathBuf) {
        let repo = at.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        git(
            &repo,
            &[
                "-c",
                "user.email=t@t",
                "-c",
                "user.name=t",
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                "one",
            ],
        );
        let tree = repo.join(".claude/worktrees/iss-1");
        git(
            &repo,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "iss-1",
                tree.to_str().unwrap(),
            ],
        );
        (repo, tree)
    }

    fn ctl(dir: &Path) -> Arc<Control> {
        ctl_with(dir, None)
    }

    fn ctl_with(dir: &Path, core: Option<runner_transport::CoreClient>) -> Arc<Control> {
        let masters = Arc::new(crate::master::Masters::default());
        masters.remember(
            PROJECT,
            crate::master::MasterState {
                session_id: MASTER.into(),
                name: "forge-master-proj".into(),
                last_work: std::time::Instant::now(),
                last_nudge: None,
                mcp_stale_reported: false,
            },
        );
        Arc::new(Control {
            tokens: crate::session_tokens::SessionTokens::at(dir.join("tokens.json")),
            activity: Arc::new(runner_core::agent_activity::Activities::new()),
            masters,
            ledger: Arc::new(std::sync::Mutex::new(Some(
                runner_core::ledger::Ledger::open(&dir.join("ledger.db")).unwrap(),
            ))),
            boot_id: "boot-1".into(),
            config_dir: Some(dir.to_path_buf()),
            promises: std::sync::Mutex::new(GateMemory::default()),
            drain: Arc::new(crate::drain::Drain::new(None)),
            hosts: Arc::new(runner_platform::subagent_host::ProcHosts::system()),
            core: core.map(Arc::new),
        })
    }

    async fn declare(ctl: &Arc<Control>, tree: &Path) -> ClaimReply {
        run_declare_as(
            ctl,
            &Holder::Legacy {
                session: MASTER.into(),
            },
            Declaration {
                project_id: PROJECT,
                issue_keys: &["ISS-1".to_string()],
                worktree_path: &tree.to_string_lossy(),
                role: None,
                requirements: &[],
                request: None,
                name: None,
                cut: None,
                scope: None,
                agent: None,
                seated: true,
                dry_run: false,
            },
            MASTER,
            None,
        )
        .await
    }

    async fn declare_dry(ctl: &Arc<Control>, tree: &Path) -> ClaimReply {
        run_declare_as(
            ctl,
            &Holder::Legacy {
                session: MASTER.into(),
            },
            Declaration {
                project_id: PROJECT,
                issue_keys: &["ISS-1".to_string()],
                worktree_path: &tree.to_string_lossy(),
                role: Some("runner"),
                requirements: &[],
                request: None,
                name: None,
                cut: None,
                scope: None,
                agent: None,
                seated: true,
                dry_run: true,
            },
            MASTER,
            None,
        )
        .await
    }

    /// FB-1879 (ISS-2284 c128): a draining master's refusal names what the pane holds open on the box
    /// now, so a run its master just closed is no longer named open while core's verdict catches up.
    #[tokio::test]
    async fn a_draining_refusal_names_only_the_runs_still_open_on_the_box() {
        let dir = scratch();
        let (_repo, tree) = repo_with_tree(&dir);
        let ctl = ctl(&dir);
        {
            let held = ctl.ledger.lock().unwrap();
            held.as_ref()
                .unwrap()
                .note_master(PROJECT, "forge-master-proj", None, Some(MASTER), "boot-1")
                .unwrap();
        }
        let run_id = declare(&ctl, &tree).await.job_id.expect("declared");
        ctl.masters
            .note_draining(PROJECT, MASTER, Some("outdated, held by its runs".into()));
        let held = declare(&ctl, &tree).await;
        let said = held.reason.unwrap_or_default();
        assert!(!held.ok && said.contains("draining"), "{said}");
        assert!(said.contains(&format!("still holds {run_id}")), "{said}");
        {
            let led = ctl.ledger.lock().unwrap();
            led.as_ref()
                .unwrap()
                .end_run(&run_id, "master", "done")
                .unwrap();
        }
        let after = declare(&ctl, &tree).await.reason.unwrap_or_default();
        assert!(after.contains("holds no open run"), "{after}");
        assert!(!after.contains(&format!("still holds {run_id}")), "{after}");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn a_dry_run_declare_checks_the_ledger_and_records_nothing() {
        let dir = scratch();
        let (_repo, tree) = repo_with_tree(&dir);
        let ctl = ctl(&dir);
        let dry = declare_dry(&ctl, &tree).await;
        let said = dry.reason.clone().unwrap_or_default();
        assert!(dry.ok, "{said}");
        assert!(dry.job_id.is_none(), "a dry run named a run: {dry:?}");
        assert!(
            said.starts_with("dry run:") && said.contains("ISS-1") && said.contains("runner"),
            "{said}"
        );
        let real = declare(&ctl, &tree).await;
        let run_id = real
            .job_id
            .clone()
            .expect("the real declare was refused after a dry run");
        let again = declare_dry(&ctl, &tree).await;
        let why = again.reason.unwrap_or_default();
        assert!(
            !again.ok,
            "a dry run passed over an issue a live run holds: {why}"
        );
        assert!(why.contains("Dry run: nothing was recorded"), "{why}");
        let live = {
            let held = ctl.ledger.lock().unwrap();
            held.as_ref().unwrap().run(&run_id).unwrap().is_some()
        };
        assert!(
            live,
            "the refused dry run touched the run it was refused over"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    fn place(ctl: &Arc<Control>, project: &str, session: &str) {
        ctl.masters.remember(
            project,
            crate::master::MasterState {
                session_id: session.into(),
                name: format!("forge-master-{project}"),
                last_work: std::time::Instant::now(),
                last_nudge: None,
                mcp_stale_reported: false,
            },
        );
    }

    #[tokio::test]
    async fn the_next_master_of_the_project_closes_a_run_an_ended_session_declared() {
        let dir = scratch();
        let (_repo, tree) = repo_with_tree(&dir);
        let ctl = ctl(&dir);
        let run_id = declare(&ctl, &tree).await.job_id.expect("declared");
        let early = run_close(&ctl, &run_id, Some("done"), "sess-next").await;
        assert!(
            !early.ok,
            "a session that is no master closed the run: {early:?}"
        );
        assert!(
            early
                .reason
                .as_deref()
                .unwrap_or_default()
                .contains("still this project's live master"),
            "{early:?}"
        );

        place(&ctl, PROJECT, "sess-next");
        place(&ctl, "proj-other", "sess-other");
        let stranger = run_close(&ctl, &run_id, Some("done"), "sess-other").await;
        assert!(
            !stranger.ok,
            "another project's master closed the run: {stranger:?}"
        );
        assert!(
            stranger
                .reason
                .as_deref()
                .unwrap_or_default()
                .contains("belongs to another master"),
            "{stranger:?}"
        );
        let closed = run_close(&ctl, &run_id, Some("done"), "sess-next").await;
        assert!(
            closed.ok,
            "the project's next master was refused: {closed:?}"
        );
        let run = {
            let held = ctl.ledger.lock().unwrap();
            held.as_ref().unwrap().run(&run_id).unwrap().unwrap()
        };
        assert_eq!(run.ended_by.as_deref(), Some("master"));
        let why = run.ended_reason.unwrap_or_default();
        assert!(why.contains("sess-next") && why.contains(MASTER), "{why}");
        let again = declare_over(&ctl, &tree, "sess-next").await;
        assert!(
            again.ok,
            "the issue was not free after the close: {again:?}"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_declare_over_a_run_a_replaced_session_left_names_it_and_the_close_that_frees_it() {
        let dir = scratch();
        let (_repo, tree) = repo_with_tree(&dir);
        let ctl = ctl(&dir);
        let run_id = declare(&ctl, &tree).await.job_id.expect("declared");
        place(&ctl, PROJECT, "sess-next");
        let refused = declare_over(&ctl, &tree, "sess-next").await;
        let why = refused.reason.unwrap_or_default();
        assert!(!refused.ok, "{why}");
        assert!(
            why.contains(&format!("left by the replaced master session {MASTER}"))
                && why.contains(&format!("forge-runner run close {run_id}"))
                && !why.contains("already belongs to live run"),
            "{why}"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_builder_still_writing_under_a_replaced_session_is_named_before_the_close() {
        let dir = scratch();
        let (_repo, tree) = repo_with_tree(&dir);
        let ctl = ctl(&dir);
        let run_id = declare(&ctl, &tree).await.job_id.expect("declared");
        let transcript = dir.join("agent-b1.jsonl");
        std::fs::write(&transcript, "{\"type\":\"assistant\"}\n").unwrap();
        {
            let held = ctl.ledger.lock().unwrap();
            let led = held.as_ref().unwrap();
            assert!(led.bind_agent(&run_id, "agent-b1").unwrap());
            led.note_subagent_started(
                &run_id,
                runner_core::agent_activity::now_ms(),
                Some(&transcript.to_string_lossy()),
            )
            .unwrap();
        }
        place(&ctl, PROJECT, "sess-next");
        let named = run_close(&ctl, &run_id, Some("done"), "sess-next").await;
        let why = named.reason.clone().unwrap_or_default();
        assert!(!named.ok, "the close cut the builder off unseen: {why}");
        assert!(
            why.contains("agent-b1") && why.contains("still writing") && why.contains("--cut-off"),
            "{why}"
        );
        let cut = run_close_cutting(&ctl, &run_id, Some("done"), "sess-next", true).await;
        assert!(cut.ok, "{cut:?}");
        let held = ctl.ledger.lock().unwrap();
        let ended = held.as_ref().unwrap().run(&run_id).unwrap().unwrap();
        let reason = ended.ended_reason.unwrap_or_default();
        assert!(reason.contains("agent-b1 was cut off"), "{reason}");
        drop(held);
        let _ = std::fs::remove_dir_all(dir);
    }

    async fn declare_request(
        ctl: &Arc<Control>,
        tree: &Path,
        issues: &[String],
        name: Option<&str>,
    ) -> ClaimReply {
        run_declare_as(
            ctl,
            &Holder::Legacy {
                session: MASTER.into(),
            },
            Declaration {
                project_id: PROJECT,
                issue_keys: issues,
                worktree_path: &tree.to_string_lossy(),
                role: Some("general-purpose"),
                requirements: &[],
                request: Some("msg-catalog-1"),
                name,
                cut: None,
                scope: None,
                agent: None,
                seated: true,
                dry_run: false,
            },
            MASTER,
            None,
        )
        .await
    }

    #[tokio::test]
    async fn a_run_over_a_room_request_is_declared_with_no_issue_and_closes_saying_what_it_delivered(
    ) {
        let dir = scratch();
        let (_repo, tree) = repo_with_tree(&dir);
        let ctl = ctl(&dir);
        let unnamed = declare_request(&ctl, &tree, &[], None).await;
        assert!(
            !unnamed.ok && unnamed.reason.as_deref().unwrap_or("").contains("`--name`"),
            "{unnamed:?}"
        );
        let with_issue =
            declare_request(&ctl, &tree, &["ISS-1".to_string()], Some("Mockups")).await;
        assert!(
            !with_issue.ok
                && with_issue
                    .reason
                    .as_deref()
                    .unwrap_or("")
                    .contains("takes no issue and no requirement"),
            "{with_issue:?}"
        );
        let declared = declare_request(&ctl, &tree, &[], Some("Catalog shot mockups")).await;
        assert!(
            declared.ok,
            "a run over a room request was refused: {declared:?}"
        );
        let run_id = declared.job_id.expect("declared");
        {
            let held = ctl.ledger.lock().unwrap();
            let run = held.as_ref().unwrap().run(&run_id).unwrap().unwrap();
            assert_eq!(run.request.as_deref(), Some("msg-catalog-1"));
            assert!(held.as_ref().unwrap().issues(&run_id).unwrap().is_empty());
        }
        let bare = run_close(&ctl, &run_id, None, MASTER).await;
        let why = bare.reason.clone().unwrap_or_default();
        assert!(!bare.ok && why.contains("says what was delivered"), "{why}");
        let said = run_close(
            &ctl,
            &run_id,
            Some("mockups in Drive, linked in the room"),
            MASTER,
        )
        .await;
        assert!(said.ok, "{said:?}");
        let held = ctl.ledger.lock().unwrap();
        let ended = held.as_ref().unwrap().run(&run_id).unwrap().unwrap();
        assert!(ended
            .ended_reason
            .unwrap_or_default()
            .contains("mockups in Drive"));
        drop(held);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_declare_naming_no_subject_names_all_three_ways() {
        let none: Vec<String> = Vec::new();
        let why = requirement_refusal(&none, &none, None, false).expect("refused");
        assert!(
            why.contains("`--issue`")
                && why.contains("`--requirement REQ-n")
                && why.contains("`--request <heard message id>"),
            "{why}"
        );
        assert_eq!(requirement_refusal(&none, &none, None, true), None);
    }

    async fn declare_over(ctl: &Arc<Control>, tree: &Path, session: &str) -> ClaimReply {
        run_declare_as(
            ctl,
            &Holder::Legacy {
                session: session.into(),
            },
            Declaration {
                project_id: PROJECT,
                issue_keys: &["ISS-1".to_string()],
                worktree_path: &tree.to_string_lossy(),
                role: None,
                requirements: &[],
                request: None,
                name: None,
                cut: None,
                scope: None,
                agent: None,
                seated: true,
                dry_run: false,
            },
            session,
            None,
        )
        .await
    }

    #[tokio::test]
    async fn a_tree_that_is_gone_is_refused_naming_the_path_and_the_way_to_cut_it() {
        let dir = scratch();
        let (repo, tree) = repo_with_tree(&dir);
        let ctl = ctl(&dir);
        let first = declare(&ctl, &tree).await;
        assert!(first.ok, "a live worktree was refused: {first:?}");
        // The master closes the run, and the close gives its worktree back.
        let run_id = first.job_id.unwrap();
        assert!(run_close(&ctl, &run_id, Some("done"), MASTER).await.ok);
        git(&repo, &["worktree", "remove", tree.to_str().unwrap()]);
        let reply = declare(&ctl, &tree).await;
        assert!(
            !reply.ok,
            "a declaration over a removed worktree was accepted: {reply:?}"
        );
        let why = reply.reason.unwrap_or_default();
        assert!(why.contains(&*tree.to_string_lossy()), "{why}");
        assert!(why.contains("git worktree add"), "{why}");
        assert!(why.contains("Nothing was recorded"), "{why}");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// ISS-1036, adminhub-fe's FB-508 reopened: a master declared a reviewer run over ISS-119 and
    /// POSTed a verdict naming it with nothing dispatched under it, and core refused it as if no run
    /// had been declared. Core holds a declared run only once its session is opened there, which the
    /// sweep did up to thirty seconds later; the declare now opens it before it answers.
    #[tokio::test]
    async fn a_declaration_opens_its_session_at_core_before_it_answers() {
        let dir = scratch();
        let (_, tree) = repo_with_tree(&dir);
        let (client, seen) = crate::test_core::fake_core(|path| match path {
            "/api/devices/me/run-sessions" => {
                (200, r#"{"sessionId":"sess-core-1","runId":"run-core-1"}"#)
            }
            _ => (200, r#"{"ok":true}"#),
        })
        .await;
        let ctl = ctl_with(&dir, Some(client));
        let reply = declare(&ctl, &tree).await;
        assert!(reply.ok, "the declaration was refused: {reply:?}");
        let run_id = reply.job_id.clone().unwrap();
        let paths: Vec<String> = seen
            .lock()
            .unwrap()
            .iter()
            .map(|(p, _)| p.clone())
            .collect();
        assert_eq!(
            paths,
            vec![
                "/api/devices/me/run-sessions/preflight".to_string(),
                "/api/devices/me/run-sessions".to_string()
            ],
            "the declaration answered before core was told of the run"
        );
        let opened: serde_json::Value = serde_json::from_str(&seen.lock().unwrap()[1].1).unwrap();
        assert_eq!(opened["runId"], run_id.as_str());
        assert_eq!(opened["issueKeys"][0], "ISS-1");
        let row = ctl
            .ledger
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .run(&run_id)
            .unwrap()
            .unwrap();
        assert_eq!(row.session_id.as_deref(), Some("sess-core-1"));
        let said = reply.reason.unwrap_or_default();
        assert!(said.contains("session sess-core-1 is open"), "{said}");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A core that does not open the session at the declare leaves the run to the sweep, as
    /// before, and the declaration says so rather than claiming core holds the run.
    #[tokio::test]
    async fn a_declaration_core_does_not_open_stands_for_the_sweep_and_says_so() {
        let dir = scratch();
        let (_, tree) = repo_with_tree(&dir);
        let (client, _) = crate::test_core::fake_core(|path| match path {
            "/api/devices/me/run-sessions" => (503, "{}"),
            _ => (200, r#"{"ok":true}"#),
        })
        .await;
        let ctl = ctl_with(&dir, Some(client));
        let reply = declare(&ctl, &tree).await;
        assert!(reply.ok, "the declaration was refused: {reply:?}");
        let run_id = reply.job_id.clone().unwrap();
        let held = ctl.ledger.lock().unwrap();
        let led = held.as_ref().unwrap();
        assert_eq!(led.run(&run_id).unwrap().unwrap().session_id, None);
        assert_eq!(
            led.declared_without_session("boot-1").unwrap().len(),
            1,
            "the run no longer waits for the sweep to open it"
        );
        let said = reply.reason.unwrap_or_default();
        assert!(
            said.contains(&format!("core holds no open session for run {run_id} yet")),
            "{said}"
        );
        assert!(said.contains("the next sweep sends it again"), "{said}");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The master works in its project's checkout; a tree of another
    /// repository is told apart, and one of its own, main or linked, is its own.
    #[tokio::test]
    async fn a_tree_of_another_repository_is_told_apart_from_the_masters_own() {
        let dir = scratch();
        let (repo, tree) = repo_with_tree(&dir);
        let other = dir.join("other");
        std::fs::create_dir_all(&other).unwrap();
        let (_, foreign) = repo_with_tree(&other);
        assert_eq!(
            tree_check(&tree.to_string_lossy(), Some(&repo)).await,
            TreeCheck::Own
        );
        assert_eq!(
            tree_check(&repo.to_string_lossy(), Some(&tree)).await,
            TreeCheck::Own
        );
        let TreeCheck::Other { tree: theirs, own } =
            tree_check(&foreign.to_string_lossy(), Some(&repo)).await
        else {
            panic!("a worktree of another repository was taken for this project's");
        };
        assert_ne!(theirs, own);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_pane_naming_no_seat_declares_no_run_over_its_own_checkout() {
        let dir = scratch();
        let (repo, tree) = repo_with_tree(&dir);
        let why = unseated_refusal(false, false, &repo.to_string_lossy(), Some(&repo))
            .expect("a run over the master's own checkout was taken from a pane naming no seat");
        assert!(
            why.contains("--cut") && why.contains("Nothing was recorded"),
            "{why}"
        );
        for (seated, cut, at) in [
            (true, false, &repo),
            (false, true, &repo),
            (false, false, &tree),
        ] {
            assert_eq!(
                unseated_refusal(seated, cut, &at.to_string_lossy(), Some(&repo)),
                None,
                "seated {seated}, cut {cut}, {}",
                at.display()
            );
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_directory_that_is_no_worktree_is_refused() {
        let dir = scratch();
        let (_repo, tree) = repo_with_tree(&dir);
        let ctl = ctl(&dir);
        let plain = dir.join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        let inside = tree.join("src");
        std::fs::create_dir_all(&inside).unwrap();
        for path in [plain, inside, PathBuf::from("relative/tree")] {
            let reply = declare(&ctl, &path).await;
            assert!(
                !reply.ok,
                "{} was declared as a worktree: {reply:?}",
                path.display()
            );
            let why = reply.reason.unwrap_or_default();
            assert!(why.contains(&*path.to_string_lossy()), "{why}");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    /// ISS-735: a judge of a shipped requirement is declared over the
    /// requirement, with no issue, under a judging role; anything else naming a
    /// requirement, and a declaration with neither, is refused by name.
    #[test]
    fn a_run_over_requirements_names_its_role_and_takes_no_issue() {
        let keys = || vec!["ISS-46".to_string()];
        let none: Vec<String> = Vec::new();
        let reqs = |r: &[&str]| r.iter().map(|k| k.to_string()).collect::<Vec<_>>();
        for role in ["qa", "forge:reviewer", "general-purpose"] {
            assert_eq!(
                requirement_refusal(&reqs(&["REQ-76", "req-77"]), &none, Some(role), false),
                None,
                "{role}"
            );
        }
        assert_eq!(requirement_refusal(&none, &keys(), None, false), None);
        let why = |r: &[&str], k: &[String], role: Option<&str>| {
            requirement_refusal(&reqs(r), k, role, false).expect("refused")
        };
        assert!(why(&["REQ-76"], &none, None).contains("`--role`"));
        assert!(why(&["REQ-76"], &keys(), Some("qa")).contains("takes no issue"));
        assert!(why(&["REQ-76", "ISS-7"], &none, Some("qa")).contains("`ISS-7` is not"));
        assert!(why(&["REQ-0"], &none, Some("qa")).contains("not a requirement reference"));
        assert!(why(&[], &none, Some("qa")).contains("--requirement REQ-n"));
        assert!(why(&[], &none, None)
            .contains("Product debt section of `forge-runner api guides/room-agent-record.md`"));
    }

    /// A core that answers every close with `answer`, counting them.
    struct Closer {
        sent: std::sync::atomic::AtomicUsize,
        answer: fn() -> runner_platform::error::Result<()>,
    }

    impl crate::run_record::SessionCloser for Closer {
        async fn close(
            &self,
            _session_id: &str,
            _detail: &str,
            _checkpoint: Option<serde_json::Value>,
            _claim_holders: &[String],
        ) -> runner_platform::error::Result<()> {
            self.sent.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            (self.answer)()
        }
    }

    /// A run declared over ISS-1 and opened at core as `session-1`.
    async fn opened_run(ctl: &Arc<Control>, tree: &Path) -> String {
        let run_id = declare(ctl, tree).await.job_id.expect("declared");
        let held = ctl.ledger.lock().unwrap();
        held.as_ref()
            .unwrap()
            .attach_session(&run_id, "session-1")
            .unwrap();
        run_id
    }

    fn row(ctl: &Arc<Control>, run_id: &str) -> runner_core::ledger::Run {
        let held = ctl.ledger.lock().unwrap();
        held.as_ref().unwrap().run(run_id).unwrap().unwrap()
    }

    /// ISS-929 (d): `run close` closes the run's core session itself, through the closer the
    /// sweep uses, and says so; the lease goes before the close answers, not a sweep later.
    #[tokio::test]
    async fn a_close_closes_its_core_session_and_says_so() {
        let dir = scratch();
        let (_repo, tree) = repo_with_tree(&dir);
        let ctl = ctl(&dir);
        let run_id = opened_run(&ctl, &tree).await;
        let core = Closer {
            sent: 0.into(),
            answer: || Ok(()),
        };
        let reply = run_close_with(&ctl, &run_id, Some("done"), MASTER, Some(&core)).await;
        assert!(reply.ok, "{reply:?}");
        assert_eq!(core.sent.load(std::sync::atomic::Ordering::SeqCst), 1);
        let said = reply.reason.unwrap_or_default();
        assert!(said.contains("session-1 is closed"), "{said}");
        let run = row(&ctl, &run_id);
        assert_eq!(run.ended_by.as_deref(), Some("master"));
        assert!(
            run.session_terminal_at.is_some(),
            "a close core took was not recorded, so the sweep sends it again"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    /// ISS-929 (d): a core answering 503 leaves the run ended on this box and its session owed:
    /// the close says the session is still open and why, never only `closed`, and the row is
    /// left for the sweep's close leg to send again.
    #[tokio::test]
    async fn a_close_core_cannot_take_says_the_session_is_still_open_and_leaves_it_to_the_sweep() {
        let dir = scratch();
        let (_repo, tree) = repo_with_tree(&dir);
        let ctl = ctl(&dir);
        let run_id = opened_run(&ctl, &tree).await;
        let core = Closer {
            sent: 0.into(),
            answer: || {
                Err(runner_platform::error::Error::Other(
                    "run-session close 503 Service Unavailable: no available server".into(),
                ))
            },
        };
        let reply = run_close_with(&ctl, &run_id, Some("done"), MASTER, Some(&core)).await;
        assert!(
            reply.ok,
            "the box's ending is recorded whatever core said: {reply:?}"
        );
        assert!(
            reply.deny,
            "a close core did not take answers as done: {reply:?}"
        );
        let said = reply.reason.unwrap_or_default();
        assert!(said.contains("session-1 is still open"), "{said}");
        assert!(said.contains("503"), "{said}");
        assert!(said.contains("next sweep sends it again"), "{said}");
        let run = row(&ctl, &run_id);
        assert_eq!(run.ended_by.as_deref(), Some("master"));
        assert!(run.session_terminal_at.is_none());
        let owed = {
            let held = ctl.ledger.lock().unwrap();
            held.as_ref()
                .unwrap()
                .ended_with_open_session("boot-1")
                .unwrap()
        };
        assert_eq!(
            owed.iter().map(|r| r.run_id.as_str()).collect::<Vec<_>>(),
            vec![run_id.as_str()],
            "the sweep's close leg does not see the close it owes"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The same over the wire: the daemon's own core client meets a 503 from the close route,
    /// and the pane is told the session is still open and owed to the sweep.
    #[tokio::test]
    async fn a_close_over_the_wire_meeting_a_503_is_owed_not_closed() {
        over_the_wire_owed(502, |_| (502, "bad gateway")).await;
        over_the_wire_owed(503, |_| (503, "no available server")).await;
    }

    async fn over_the_wire_owed(status: u16, answer: fn(&str) -> (u16, &'static str)) {
        let dir = scratch();
        let (_repo, tree) = repo_with_tree(&dir);
        let (client, seen) = crate::test_core::fake_core(answer).await;
        let ctl = ctl_with(&dir, Some(client));
        let run_id = opened_run(&ctl, &tree).await;
        let reply = run_close(&ctl, &run_id, Some("done"), MASTER).await;
        assert!(reply.ok, "{reply:?}");
        assert!(reply.deny, "{status}: the close answers as done: {reply:?}");
        let said = reply.reason.unwrap_or_default();
        assert!(said.contains("session-1 is still open"), "{said}");
        assert!(said.contains(&status.to_string()), "{said}");
        assert!(
            seen.lock()
                .unwrap()
                .iter()
                .any(|(p, _)| p == "/api/devices/me/run-sessions/session-1/close"),
            "the close was never sent to core"
        );
        assert!(row(&ctl, &run_id).session_terminal_at.is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    /// ISS-2094 criterion 4: a run ended before core took its close.
    #[tokio::test]
    async fn a_close_of_a_run_the_box_already_ended_sends_its_core_close() {
        let dir = scratch();
        let (_repo, tree) = repo_with_tree(&dir);
        let ctl = ctl(&dir);
        let run_id = opened_run(&ctl, &tree).await;
        exited(&ctl, &run_id);
        let core = Closer {
            sent: 0.into(),
            answer: || Ok(()),
        };
        let reply = run_close_with(&ctl, &run_id, Some("done"), MASTER, Some(&core)).await;
        assert!(reply.ok, "{reply:?}");
        assert!(!reply.deny, "a close core took is no failure: {reply:?}");
        assert_eq!(core.sent.load(std::sync::atomic::Ordering::SeqCst), 1);
        let said = reply.reason.unwrap_or_default();
        assert!(said.contains("already ended by box"), "{said}");
        assert!(said.contains("session-1 is closed"), "{said}");
        let run = row(&ctl, &run_id);
        assert_eq!(run.ended_reason.as_deref(), Some("its process exited"));
        assert!(run.session_terminal_at.is_some());
        let again = run_close_with(&ctl, &run_id, Some("done"), MASTER, Some(&core)).await;
        assert!(!again.ok, "{again:?}");
        assert_eq!(core.sent.load(std::sync::atomic::Ordering::SeqCst), 1);
        let why = again.reason.unwrap_or_default();
        assert!(why.contains("session-1 is closed"), "{why}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_close_core_cannot_take_names_the_session_the_reason_and_who_can_act() {
        let dir = scratch();
        let (_repo, tree) = repo_with_tree(&dir);
        let ctl = ctl(&dir);
        let run_id = opened_run(&ctl, &tree).await;
        exited(&ctl, &run_id);
        let core = Closer {
            sent: 0.into(),
            answer: || {
                Err(runner_platform::error::Error::Other(
                    "run-session close 503 Service Unavailable".into(),
                ))
            },
        };
        let reply = run_close_with(&ctl, &run_id, None, MASTER, Some(&core)).await;
        let said = reply.reason.unwrap_or_default();
        assert!(said.contains("session-1 is still open"), "{said}");
        assert!(said.contains("503"), "{said}");
        assert!(said.contains("agent-sessions/session-1/cancel"), "{said}");
        {
            let held = ctl.ledger.lock().unwrap();
            held.as_ref()
                .unwrap()
                .mark_close_refused(&run_id, "detail too long")
                .unwrap();
        }
        let refused = run_close_with(&ctl, &run_id, None, MASTER, Some(&core)).await;
        assert!(!refused.ok, "{refused:?}");
        let why = refused.reason.unwrap_or_default();
        assert!(
            why.contains("session-1") && why.contains("detail too long"),
            "{why}"
        );
        assert!(why.contains("agent-sessions/session-1/cancel"), "{why}");
        assert_eq!(core.sent.load(std::sync::atomic::Ordering::SeqCst), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    fn exited(ctl: &Arc<Control>, run_id: &str) {
        let held = ctl.ledger.lock().unwrap();
        held.as_ref()
            .unwrap()
            .end_run(run_id, "box", "its process exited")
            .unwrap();
    }

    /// A run that never opened at core has no session there to close, and the close says so
    /// rather than sending anything.
    #[tokio::test]
    async fn a_close_of_a_run_core_never_opened_sends_nothing() {
        let dir = scratch();
        let (_repo, tree) = repo_with_tree(&dir);
        let ctl = ctl(&dir);
        let run_id = declare(&ctl, &tree).await.job_id.expect("declared");
        let core = Closer {
            sent: 0.into(),
            answer: || Ok(()),
        };
        let reply = run_close_with(&ctl, &run_id, None, MASTER, Some(&core)).await;
        assert!(reply.ok);
        assert_eq!(core.sent.load(std::sync::atomic::Ordering::SeqCst), 0);
        assert!(reply
            .reason
            .unwrap_or_default()
            .contains("never opened a session at core"));
        let _ = std::fs::remove_dir_all(dir);
    }

    const TMUX_PANE: &str = "forge-master-proj";
    const PLACED_WITH: &str = "sess-tmux";
    const BUSY: &str = "[BG_CUTOVER_WAITS] forge-master-proj's tmux pane holds conversation c-1 and its session is `busy`; it stays in tmux and is moved on a sweep that reads it idle";

    /// A box after ISS-1304's install: no master placed, and the last sweep left the busy tmux
    /// master where it is (`cutover::stays`), or found the conversation held elsewhere.
    fn waiting(dir: &Path, pane: Option<&str>) -> Arc<Control> {
        let ctl = ctl(dir);
        ctl.masters.forget(PROJECT);
        ctl.masters.note_cutover_waits(PROJECT, BUSY, pane);
        ctl
    }

    fn minted(pane: &str) -> Holder {
        Holder::Minted(crate::session_tokens::Minted {
            session: PLACED_WITH.into(),
            project: PROJECT.into(),
            slug: Some("proj".into()),
            pane: pane.into(),
            minted_at: None,
        })
    }

    async fn declare_as(ctl: &Arc<Control>, holder: &Holder, tree: &Path) -> ClaimReply {
        let session = super::super::acting_session(&ctl.masters, holder);
        run_declare_as(
            ctl,
            holder,
            Declaration {
                project_id: "proj",
                issue_keys: &["ISS-1315".to_string()],
                worktree_path: &tree.to_string_lossy(),
                role: None,
                requirements: &[],
                request: None,
                name: None,
                cut: None,
                scope: None,
                agent: None,
                seated: true,
                dry_run: false,
            },
            &session,
            None,
        )
        .await
    }

    /// ISS-1316: forge's master on 2026-11-18, busy in its tmux pane with a builder out after
    /// the dev.726 install, was refused `run declare` for ISS-1315 because the box had placed no
    /// master. Its own pane declares, dispatches and closes the run under the session it was
    /// placed with, and the cutover's resume carries the run to the background session.
    #[tokio::test]
    async fn a_busy_tmux_master_waiting_for_its_cutover_declares_dispatches_and_closes() {
        let dir = scratch();
        let (_repo, tree) = repo_with_tree(&dir);
        let ctl = waiting(&dir, Some(TMUX_PANE));
        let reply = declare_as(&ctl, &minted(TMUX_PANE), &tree).await;
        assert!(
            reply.ok,
            "the waiting master's declaration was refused: {reply:?}"
        );
        assert_eq!(reply.agent_session_id.as_deref(), Some(PLACED_WITH));
        let run_id = reply.job_id.unwrap();

        let gate = crate::control::hooks::dispatch_gate_reply(
            &ctl,
            runner_core::dispatch_gate::Dispatch {
                agent_id: None,
                subagent_type: Some(runner_core::dispatch_gate::BUILDER.into()),
                tool_use_id: Some("toolu_1".into()),
                transcript_path: None,
            },
            PLACED_WITH,
        );
        assert!(
            gate.ok,
            "the waiting master's dispatch was refused: {gate:?}"
        );
        assert_eq!(gate.job_id.as_deref(), Some(run_id.as_str()));

        let moved_to = "sess-bg";
        {
            let mut held = ctl.ledger.lock().unwrap();
            let led = held.as_mut().unwrap();
            let inherited = crate::master::inherited_runs(led, PROJECT, "boot-1");
            assert!(inherited.iter().any(|r| r.run_id == run_id));
            let hosts = runner_platform::subagent_host::ProcHosts::system();
            crate::master::placed_again(led, &inherited, moved_to, true, 0, "proj", &hosts);
            assert_eq!(
                led.run(&run_id).unwrap().unwrap().master_session_id,
                moved_to
            );
        }
        assert!(run_close(&ctl, &run_id, Some("done"), moved_to).await.ok);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A run declared while the master waits is closed from the same pane before it moves.
    #[tokio::test]
    async fn the_waiting_pane_closes_the_run_it_declared() {
        let dir = scratch();
        let (_repo, tree) = repo_with_tree(&dir);
        let ctl = waiting(&dir, Some(TMUX_PANE));
        let run_id = declare_as(&ctl, &minted(TMUX_PANE), &tree)
            .await
            .job_id
            .expect("declared");
        let session = super::super::acting_session(&ctl.masters, &minted(TMUX_PANE));
        assert!(run_close(&ctl, &run_id, Some("done"), &session).await.ok);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Where the wait refuses a declaration, it names what holds the master and how it gets
    /// through, never a bare "placed no master".
    #[tokio::test]
    async fn a_declaration_the_wait_refuses_names_what_holds_it_and_the_way_through() {
        let dir = scratch();
        let (_repo, tree) = repo_with_tree(&dir);

        let ctl = waiting(&dir, Some(TMUX_PANE));
        let other = declare_as(&ctl, &minted("forge-job-proj-1"), &tree).await;
        let why = other.reason.unwrap_or_default();
        assert!(!other.ok);
        assert!(
            why.contains(BUSY) && why.contains("Declare from forge-master-proj"),
            "{why}"
        );

        let ctl = waiting(&dir, None);
        let held = declare_as(&ctl, &minted(TMUX_PANE), &tree).await;
        let why = held.reason.unwrap_or_default();
        assert!(!held.ok);
        assert!(
            why.contains(BUSY) && why.contains("end that process"),
            "{why}"
        );
        assert!(!why.contains("placed no master"), "{why}");
        let _ = std::fs::remove_dir_all(dir);
    }
}
