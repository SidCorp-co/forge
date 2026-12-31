use super::*;

/// What a pane this sweep places carries over from whatever stood before it:
/// the conversation it resumes, the runs that conversation holds, and the
/// stand-down its project has just come out of.
pub(crate) struct Carryover<'a> {
    pub(crate) conversation: Option<&'a str>,
    /// The tier core says this session starts on: `small` runs on the small model, anything else
    /// on the box's default.
    pub(crate) model: Option<&'a str>,
    pub(crate) inherited: &'a [InheritedRun],
    /// Set only for a pane placed after a stand-down was lifted, so a resumed
    /// conversation is not told merely that it is master again (ISS-1118), and
    /// carrying the two reasons as well as the interval (ISS-1238).
    pub(crate) lifted: Option<&'a Lifted>,
    /// Raised when the brief carrying `lifted` actually reached a pane. The
    /// sweep stamps the lifted episode told only on this, because a pane that
    /// was adopted rather than started was sent no brief at all, and one whose
    /// brief failed to land was told nothing — stamping on either would spend
    /// the episode undelivered.
    pub(crate) stood_down_told: &'a std::sync::atomic::AtomicBool,
    /// Raised when this call started a pane process of its own, which is what
    /// proves the one before it gone: a pane found already up is somebody's
    /// running process, and its subagents with it.
    pub(crate) started: &'a std::sync::atomic::AtomicBool,
    /// Filled when this call started a pane: what it was handed, for the
    /// ledger to report against what a later sweep would hand one.
    pub(crate) placed_with: &'a Mutex<Option<master_build::Inputs>>,
    /// The box's process table: where each inherited subagent runs, and what
    /// runs a conversation outside this box's panes.
    pub(crate) hosts: &'a dyn subagent_host::Hosts,
    /// What the project owes its master this sweep. A placed pane is typed no
    /// nudge, so its brief is the only place the pass it is placed for can be
    /// told what it owes.
    pub(crate) owed: &'a str,
}

impl Carryover<'_> {
    /// Say whether this call started a pane, and, where it did, what it was
    /// handed.
    fn note_started(&self, started: bool, with: master_build::Inputs) {
        self.started
            .store(started, std::sync::atomic::Ordering::Relaxed);
        if started {
            *self.placed_with.lock().expect("placement sink poisoned") = Some(with);
        }
    }
}

/// The brief a placed pane is sent: the standing prompt, what a resumed
/// conversation carries, the stand-down it comes out of, and what its first
/// pass owes.
pub(crate) fn placement_brief(
    standing: String,
    resumed: Option<String>,
    lifted: Option<String>,
    owed: &str,
) -> String {
    let owed = if owed.is_empty() {
        String::new()
    } else {
        format!("\n## What this first pass owes\n\n{}\n", owed.trim_start())
    };
    format!(
        "{standing}{}{}{owed}",
        resumed.unwrap_or_default(),
        lifted.unwrap_or_default()
    )
}

/// What this box found about the capability a pane holds, on its way to
/// somewhere a restart cannot erase it.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Authority {
    /// The pane it is about, by name and by which incarnation of that name was
    /// running: the name is derived from the slug, so every pane this project
    /// ever has carries it and the name alone identifies nothing.
    pub(crate) pane: String,
    pub(crate) incarnation: Option<String>,
    /// One of `MasterAuthority`'s three.
    pub(crate) verdict: &'static str,
    /// Why the verdict is `unknown`, and `None` on the other two.
    pub(crate) detail: Option<String>,
}

/// Where a project's turn leaves that finding for the sweep to write down.
///
/// An out-parameter rather than the `Ledger` itself because a
/// `rusqlite::Connection` is not `Sync`: holding one across an await inside
/// this spawned future makes the future itself unspawnable. The same shape
/// `Carryover::stood_down_told` already uses for the same reason.
#[derive(Default)]
pub(crate) struct AuthoritySink(pub(crate) Mutex<Option<Authority>>);

impl AuthoritySink {
    pub(crate) fn set(
        &self,
        pane: &str,
        incarnation: Option<String>,
        verdict: &'static str,
        detail: Option<&str>,
    ) {
        *self.0.lock().expect("authority sink poisoned") = Some(Authority {
            pane: pane.to_string(),
            incarnation,
            verdict,
            detail: detail.map(str::to_string),
        });
    }

    pub(crate) fn take(&self) -> Option<Authority> {
        self.0.lock().expect("authority sink poisoned").take()
    }
}

/// A pane's start, prepared: the environment it runs in and the MCP config it
/// declares, with the names that config carries.
pub(crate) struct Prepared {
    env: Vec<(String, String)>,
    mcp_config: Option<std::path::PathBuf>,
    /// What the pane is handed, read before its capability token is added.
    standing: master_build::Inputs,
}

/// Open the pane core placed, resuming `carry.conversation` or cold. The
/// verdict was core's; every refusal here is a step the box could not take,
/// said by name, and none of them is a judgement about whether to place.
pub(crate) async fn place_pane(
    t: &Turn<'_>,
    session: &master_api::MasterSession,
    carry: &Carryover<'_>,
    ended_deaf: bool,
    ports: &CapabilityPorts<'_>,
) -> PaneState {
    let (masters, project_id) = (t.sw.shared.masters, t.runner.project_id.as_str());
    let (resolved, name) = (t.resolved, t.seen.pane_name.as_str());
    if let Some(why) = start_withheld(masters, project_id) {
        return placement_failed(masters, project_id, &resolved.slug, why);
    }
    let asked = match &t.seen.servers {
        Some(read) => read.clone(),
        None => project_mcp_servers(t.sw.client, project_id).await,
    };
    let prepared = match prepare_pane(project_id, resolved, &asked) {
        Ok(p) => p,
        Err(why) => return placement_failed(masters, project_id, &resolved.slug, why),
    };
    let mut env = prepared.env;
    let standing = prepared.standing;
    let token = match mint_into(
        &mut env,
        ports.tokens,
        session,
        project_id,
        &resolved.slug,
        name,
    ) {
        Ok(token) => token,
        Err(why) => return placement_failed(masters, project_id, &resolved.slug, why),
    };
    let resume = carry.conversation;
    let mcp_config = prepared.mcp_config.as_deref();
    let placed = match start_session(t, carry, &env, mcp_config).await {
        Ok(placed) => placed,
        Err(detail) => {
            let dir =
                runner_platform::config::master_dir(&resolved.slug).map_err(|e| e.to_string());
            let at = (project_id, resolved.slug.as_str(), name);
            return start_refused(masters, at, ports.tokens, (session, &token), &detail, dir);
        }
    };
    let started = !matches!(placed, resident::Placed::AlreadyUp);
    if replacement_of(ended_deaf, started) == Replacement::DeafPaneSurvived {
        let slug = &resolved.slug;
        return deaf_pane_outlived_its_kill(
            masters,
            project_id,
            slug,
            name,
            (&session.session_id, &token),
            ports,
        )
        .await;
    }
    settle_mint(ports.tokens, &resolved.slug, &token, started);
    tracing::info!(
        "[master] {}: resident session {name} {} in {} — `{}` to watch it",
        resolved.slug,
        how_placed(&placed, resume),
        resolved.repo_path.display(),
        attach_command(&resolved.slug)
    );
    let logs = transcript_path(&resolved.slug);
    mark_placed(
        masters,
        project_id,
        session,
        started.then(|| logs.map(|p| (p, 0))),
    );
    carry.note_started(started, standing);
    // A pane is up. Where this call ended a deaf one on its way here, that is
    // the moment its account becomes a replacement rather than an ending.
    ports.deaf.placed();
    ports.authority.set(
        name,
        resident::incarnation(name).await,
        MasterAuthority::CURRENT,
        None,
    );
    // A started session took its brief as its own first turn; a woken or
    // already-running one is told it as a message, delivered on its receipt.
    let told = match placed {
        resident::Placed::Started(_) => None,
        resident::Placed::Woken(_, told) => Some(told),
        resident::Placed::AlreadyUp => {
            let again = brief_for(t, carry, mcp_config, false);
            Some(resident::deliver(name, &again, Priority::Next).await)
        }
    };
    say_briefed(t, carry, told);
    match resume {
        Some(_) => PaneState::Resumed,
        None => PaneState::ColdStarted,
    }
}

/// A start that kept failing waits, then stops at its bound: never one a sweep (ISS-2234).
fn start_withheld(masters: &Arc<Masters>, project_id: &str) -> Option<Unplaced> {
    let gate = masters.spawn_gate(project_id, master_limit::now_unix());
    withheld_detail(&gate).map(|detail| Unplaced::PaneUnstarted { detail })
}

/// The one line a failed placement try ends in, said on EVERY try, never de-duplicated (ISS-2283 c43).
fn placement_failed(
    masters: &Arc<Masters>,
    project_id: &str,
    slug: &str,
    why: Unplaced,
) -> PaneState {
    if why.is_error() {
        tracing::error!("[master] {slug}: placement failed: {why}");
    } else {
        tracing::warn!("[master] {slug}: placement failed: {why}");
    }
    masters.note_unplaced(project_id, why);
    PaneState::Absent
}

/// The start itself refused: counted, kept for `master status`, its capability taken back, and said.
fn start_refused(
    masters: &Arc<Masters>,
    (project_id, slug, name): (&str, &str, &str),
    tokens: Option<&session_tokens::SessionTokens>,
    minted: (&master_api::MasterSession, &str),
    detail: &str,
    dir: std::result::Result<std::path::PathBuf, String>,
) -> PaneState {
    let detail = failed_start(masters, project_id, slug, name, detail, dir);
    let why = unstarted(masters, project_id, tokens, minted, detail);
    placement_failed(masters, project_id, slug, why)
}

/// Start or wake the master's background session, its brief composed for a
/// session this pass starts; the refusal is said by the caller.
async fn start_session(
    t: &Turn<'_>,
    carry: &Carryover<'_>,
    env: &[(String, String)],
    mcp_config: Option<&std::path::Path>,
) -> std::result::Result<resident::Placed, String> {
    let name = t.seen.pane_name.as_str();
    let plugins = runner_workspace::plugin_source::master_launch()
        .map_err(|why| format!("could not start {name}: {why}"))?;
    let env = runner_workspace::bg_session::resident::master_load_env(env);
    let env = env.as_slice();
    let brief = brief_for(t, carry, mcp_config, true);
    let work = || work_held(&t.resolved.repo_path, carry.conversation, carry.inherited);
    let place = resident::Place {
        name,
        cwd: &t.resolved.repo_path,
        env,
        mcp_config,
        plugin_dirs: &plugins.dirs,
        plugins_off: &plugins.disabled,
        resume: carry.conversation,
        model: runner_workspace::bg_session::resident::model_for_tier(carry.model),
        brief: &brief,
        work: &work,
    };
    resident::place(&place)
        .await
        .map_err(|e| format!("could not start {name}: {e}"))
}

fn how_placed(placed: &resident::Placed, resume: Option<&str>) -> String {
    match (placed, resume) {
        (resident::Placed::AlreadyUp, _) => {
            "was already up, and this pass started nothing".to_string()
        }
        (resident::Placed::Woken(s, _), _) => format!("woke as {}", s.id),
        (resident::Placed::Started(s), Some(id)) => {
            format!("resumed from conversation {id} as {}", s.id)
        }
        (resident::Placed::Started(s), None) => format!("cold-started as {}", s.id),
    }
}

/// Everything a pane needs before its capability is minted: the declared
/// servers, the skill, the hooks, the trust, its environment and its MCP
/// config. A pane that will not be started leaves no capability behind it.
fn prepare_pane(
    project_id: &str,
    resolved: &crate::dispatch::Resolved,
    asked: &ServersRead,
) -> std::result::Result<Prepared, Unplaced> {
    let declared = servers_for_start(asked)?;
    install_skill(
        &resolved.repo_path,
        &resolved.slug,
        runner_platform::config::config_dir().as_deref(),
    )
    .map_err(|e| Unplaced::SkillMissing {
        detail: format!("{}: {e}", resolved.repo_path.display()),
    })?;
    install_hooks_logged(&resolved.repo_path, &resolved.slug);
    runner_workspace::trust::pre_trust_logged(&resolved.repo_path, &resolved.slug);
    runner_workspace::connectors::place(
        &resolved.slug,
        &[&resolved.repo_path],
        resolved.connector_policy.as_ref(),
    );
    let mut env = terminal::pane_env(project_id, &resolved.slug);
    env.extend(terminal::git_identity_env());
    let standing = master_build::Inputs::of(&master_build::Handed {
        slug: &resolved.slug,
        repo: &resolved.repo_path,
        env: &env,
        servers: Some(&declared.mcp_servers),
        lapsing: &[],
    });
    let borrow = env
        .iter()
        .find(|(k, _)| k == runner_workspace::mcp::config::CLI_BORROW_VAR)
        .map(|(_, v)| std::path::PathBuf::from(v));
    settle_credential_pin(&resolved.repo_path, &resolved.slug, borrow.as_deref());
    let mcp_config = write_pane_mcp(
        &resolved.repo_path,
        &resolved.slug,
        borrow.as_deref(),
        declared,
    )?;
    if let Some(path) = mcp_config.as_deref() {
        tracing::info!(
            "[master] {}: pane declares {} from {}",
            resolved.slug,
            declared.resolved_names.join(", "),
            path.display()
        );
    }
    Ok(Prepared {
        env,
        mcp_config,
        standing,
    })
}

/// Make the checkout's own settings pin name the credential the pane is handed, which Claude Code
/// would otherwise apply over it (ISS-2405), saying what was changed and a path still unreadable.
fn settle_credential_pin(repo: &std::path::Path, slug: &str, handed: Option<&std::path::Path>) {
    use runner_workspace::checkout_key_pin::{settle, unreadable};
    let settled = settle(repo, handed);
    if let Some(said) = &settled.said {
        tracing::warn!("[master] {slug}: a pane is starting: {said}");
    }
    if let Some(e) = settled.effective {
        if let Some(why) = unreadable(&e.path) {
            tracing::error!(
                "[master] {slug}: a pane is starting whose session calls with the checkout credential at {}, {}, which cannot be read ({why}): every `forge-runner api` and `forge` call it makes fails",
                e.path.display(),
                e.origin
            );
        }
    }
}

/// The MCP config a pane is started with, or why none may be: a project that
/// declares servers is never handed a pane carrying none of them.
fn write_pane_mcp(
    repo: &std::path::Path,
    slug: &str,
    borrow: Option<&std::path::Path>,
    declared: &mcp_servers::ProjectMcpServers,
) -> std::result::Result<Option<std::path::PathBuf>, Unplaced> {
    let written = runner_workspace::mcp::config::write_master_session(
        repo,
        slug,
        borrow,
        &declared.mcp_servers,
    );
    let e = match written {
        Ok(path) => return Ok(path),
        Err(e) => e,
    };
    let cleared = runner_workspace::mcp::config::clear_session(slug);
    let dir = runner_workspace::mcp::config::session_dir();
    match (launch_record(false, cleared.is_ok(), !declared.mcp_servers.is_empty()), &cleared) {
        (LaunchRecord::Lying, Err(ce)) => Err(Unplaced::ServersUnwritable {
            detail: format!(
                "{e}; the previous config could not be removed either ({ce}), and it still claims servers a pane started now would not carry"
            ),
            dir,
        }),
        (LaunchRecord::Withheld, _) => Err(Unplaced::ServersUnwritable {
            detail: format!("{e}; declared: {}", declared.resolved_names.join(", ")),
            dir,
        }),
        _ => {
            tracing::warn!(
                "[master] {slug}: could not write the pane's MCP config ({e}); the project declares no servers, so the pane is started with none"
            );
            Ok(None)
        }
    }
}

/// The mint is the last refusal before the pane. Every refusal above it leaves
/// no capability behind; one below it has to withdraw what it minted, and only
/// that, by the token answered here.
fn mint_into(
    env: &mut Vec<(String, String)>,
    tokens: Option<&session_tokens::SessionTokens>,
    session: &master_api::MasterSession,
    project_id: &str,
    slug: &str,
    name: &str,
) -> std::result::Result<String, Unplaced> {
    let Some(store) = tokens else {
        return Err(Unplaced::CapabilityUnminted {
            detail: "this box cannot resolve where its control token map lives".into(),
        });
    };
    let token = store
        .mint(&session.session_id, project_id, slug, name)
        .map_err(|e| Unplaced::CapabilityUnminted {
            detail: e.to_string(),
        })?;
    env.push((session_tokens::TOKEN_ENV.to_string(), token.clone()));
    Ok(token)
}

/// What a placement's capability becomes once the start answered (ISS-1306). A
/// session it started holds `token`, so the entries for the pane it replaced
/// go. A session already up under the name holds its own token and was handed
/// none, so `token` goes and the running session keeps its entry; dropping that
/// entry left a live master refused on every frame.
fn settle_mint(
    tokens: Option<&session_tokens::SessionTokens>,
    slug: &str,
    token: &str,
    started: bool,
) {
    let Some(store) = tokens else { return };
    let (done, what) = if started {
        (
            store.settle(token),
            "the entries it replaces could not be retired",
        )
    } else {
        (
            store.withdraw(token),
            "the capability minted for a session already up could not be withdrawn",
        )
    };
    if let Err(e) = done {
        tracing::error!("[master] {slug}: {what}: {e}");
    }
}

/// The pane did not start, so its capability is taken back; a failed withdrawal joins the try's line.
fn unstarted(
    masters: &Arc<Masters>,
    project_id: &str,
    tokens: Option<&session_tokens::SessionTokens>,
    (session, token): (&master_api::MasterSession, &str),
    detail: String,
) -> Unplaced {
    let withdrawn = withdraw_unplaced_mint(tokens, token);
    masters.note_unwithdrawn(
        project_id,
        withdrawn
            .as_ref()
            .err()
            .map(|_| session.session_id.as_str()),
    );
    let detail = match withdrawn {
        Ok(()) => detail,
        Err(why) => format!(
            "{detail}; the capability minted for {} could NOT be withdrawn: {why}",
            session.session_id
        ),
    };
    Unplaced::PaneUnstarted { detail }
}

/// A pane is up carrying this session's capability: the registry serves it,
/// nothing stands against the project, and the map entry is one a live pane
/// holds. The verdict is written `current` all the same, so an operator who
/// killed a stale pane reads the kill as having done something.
fn mark_placed(
    masters: &Arc<Masters>,
    project_id: &str,
    session: &master_api::MasterSession,
    output: Option<Option<(std::path::PathBuf, u64)>>,
) {
    remember(masters, project_id, session);
    masters.clear_unplaced(project_id);
    masters.clear_spawn_failed(project_id);
    if let Some(output) = output {
        masters.note_placed(project_id, output);
    }
    masters.note_unwithdrawn(project_id, None);
    masters.note_capability(project_id, MasterAuthority::CURRENT);
}

/// The brief a placed master is told: the standing prompt, what a resumed
/// conversation carries, the stand-down it comes out of, and what its first
/// pass owes. `started` is whether this pass started its process.
fn brief_for(
    t: &Turn<'_>,
    carry: &Carryover<'_>,
    mcp_config: Option<&std::path::Path>,
    started: bool,
) -> String {
    let resolved = t.resolved;
    let reach = runner_workspace::mcp::config::pane_reach(&resolved.repo_path, mcp_config);
    match reach.forge() {
        runner_workspace::mcp::config::ForgeReach::Declared => {
            tracing::info!("[master] {}: pane {}", resolved.slug, reach.verdict())
        }
        _ => tracing::warn!(
            "[master] {}: pane {} — the pane is told this in its own brief, which is the only \
surface it reads",
            resolved.slug,
            reach.verdict()
        ),
    }
    let mut standing = standing_prompt(
        &resolved.slug,
        resolved.base_branch.as_deref(),
        resolved.master_policy.as_deref(),
        &reach,
    );
    standing.push_str(&no_checkout_credential(
        runner_platform::config::config_dir().as_deref(),
        &t.runner.project_id,
        &resolved.slug,
    ));
    placement_brief(
        standing,
        carry
            .conversation
            .map(|conv| resumed_brief(conv, carry.inherited, started, carry.hosts)),
        carry.lifted.map(stood_up_brief),
        carry.owed,
    )
}

pub(crate) fn no_checkout_credential(
    dir: Option<&std::path::Path>,
    project_id: &str,
    slug: &str,
) -> String {
    let Some(dir) = dir else {
        return format!(
            "\n## This pane has no checkout credential\n\nThis box cannot resolve its own config \
directory, where project {project_id}'s checkout credential sits, so this pane's `forge-runner api` \
and `forge` CLI go out as the box's stored PAT, which reaches only the projects it was minted for. \
Ask the box's operator to look at the runner's config directory.\n"
        );
    };
    match runner_workspace::checkout_key::locate(dir, project_id, slug) {
        Ok(_) => String::new(),
        Err(looked) => looked.brief(),
    }
}

/// Say what became of a placed master's brief (`None`: its launch prompt),
/// and stamp the lifted episode told only where it reached the session.
fn say_briefed(t: &Turn<'_>, carry: &Carryover<'_>, told: Option<resident::Delivery>) {
    let (slug, name) = (&t.resolved.slug, t.seen.pane_name.as_str());
    let reached = matches!(told, None | Some(resident::Delivery::Delivered(_)));
    if reached {
        carry
            .stood_down_told
            .store(carry.lifted.is_some(), std::sync::atomic::Ordering::Relaxed);
    }
    match told {
        None => {}
        Some(resident::Delivery::Delivered(r)) => tracing::info!(
            "[master] {slug}: {name} took its brief as message {} ({:?})",
            r.msg_id,
            r.after
        ),
        // A session that exited before its brief reached it is reported by the
        // sweep that reads it gone, with why (ISS-1343 criterion 8).
        Some(resident::Delivery::Gone) => tracing::debug!(
            "[master] {slug}: {name} exited before its brief reached it; the sweep that reads it gone says why"
        ),
        Some(resident::Delivery::Refused(e)) => {
            tracing::error!("[master] {slug}: {name} was not told its brief: {e}")
        }
    }
}

/// The command an operator types to watch the master of `slug`.
pub(crate) fn attach_command(slug: &str) -> String {
    format!("forge-runner master attach {slug}")
}

/// Put the verdict this sweep reached about a pane's authority where a restart
/// cannot take it, and where a process other than this daemon can read it.
///
/// The registry holds the same answer and dies with the daemon; the journal
/// holds it and has to be read. This is the copy `forge-runner master status`
/// prints, which is the surface an operator reaches for when a project has
/// stopped (ISS-1099).
pub(crate) fn write_authority(
    ledger: Option<&Ledger>,
    project_id: &str,
    slug: &str,
    said: &Authority,
) {
    let Some(led) = ledger else {
        return;
    };
    if let Err(e) = led.note_master_authority(
        project_id,
        slug,
        (&said.pane, said.incarnation.as_deref()),
        said.verdict,
        said.detail.as_deref(),
    ) {
        tracing::warn!(
            "[master] {slug}: cannot record that {}'s capability is {}: {e} — `forge-runner master status {slug}` will not say it, and the daemon log is then the only account of it",
            said.pane,
            said.verdict
        );
    }
}

/// Say why a project got no pane, once per change of reason and at the level
/// the reason earns.
///
/// The de-duplication is `note_unplaced`'s, which is keyed on `reg.unplaced`
/// and asks nothing of `reg.live`. That distinction is the whole of ISS-1118
/// criterion 4: `reg.live` holds the panes THIS process placed, so a report
/// gated on it is unreachable on a daemon that has just started — and a
/// stood-down project is never placed, so it is in `reg.live` on no daemon at
/// all once one restarts.
pub(crate) fn say_unplaced(masters: &Arc<Masters>, project_id: &str, slug: &str, why: Unplaced) {
    if !masters.note_unplaced(project_id, why.clone()) {
        return;
    }
    let lead = why.lead();
    if why.is_error() {
        tracing::error!("[master] {slug}: {lead} — {why}");
    } else {
        tracing::warn!("[master] {slug}: {lead} — {why}");
    }
}

pub(crate) fn remember(
    masters: &Arc<Masters>,
    project_id: &str,
    session: &master_api::MasterSession,
) {
    masters.remember(
        project_id,
        MasterState {
            session_id: session.session_id.clone(),
            name: session.name.clone(),
            last_work: Instant::now(),
            last_nudge: None,
            mcp_stale_reported: false,
        },
    );
}

#[cfg(test)]
mod placement_brief_tests {
    use super::*;

    #[test]
    fn a_pane_placed_for_owed_work_is_told_what_its_first_pass_owes() {
        let owed = " 1 feedback item owes a triage (FB-1): read it.";
        let brief = placement_brief("standing\n".into(), Some("resumed\n".into()), None, owed);
        assert!(
            brief.contains("## What this first pass owes\n\n1 feedback item owes a triage (FB-1)"),
            "the placement brief names no owed item, so the pass it places triages nothing: {brief}"
        );
        assert!(brief.starts_with("standing\nresumed\n"), "{brief}");
        let quiet = placement_brief("standing\n".into(), None, None, "");
        assert_eq!(quiet, "standing\n");
    }

    #[test]
    fn a_master_with_no_checkout_credential_is_told_which_binding_and_slug_were_looked_for() {
        const ID: &str = "73a4de31-0000-4000-8000-000000000001";
        let dir =
            std::env::temp_dir().join(format!("forge-nocred-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("config.toml"),
            format!("[bindings.catalo]\nrepo_path = \"/gone\"\nproject_id = \"{ID}\"\n"),
        )
        .unwrap();
        let told = no_checkout_credential(Some(&dir), ID, "galewshot");
        let found = runner_workspace::mcp::config::cli_borrow_path_in(&dir, ID);
        std::fs::create_dir_all(found.parent().unwrap()).unwrap();
        std::fs::write(&found, "{}").unwrap();
        let quiet = no_checkout_credential(Some(&dir), ID, "galewshot");
        let _ = std::fs::remove_dir_all(&dir);
        for want in [
            "no checkout credential",
            "[bindings.catalo]",
            "`galewshot`",
            ID,
        ] {
            assert!(
                told.contains(want),
                "the master's brief names no {want}: {told:?}"
            );
        }
        assert_eq!(quiet, "");
        assert!(no_checkout_credential(None, ID, "galewshot").contains("no checkout credential"));
    }
}

#[cfg(test)]
#[path = "place_tests.rs"]
mod said_tests;
