use super::*;
use runner_transport::adopted::Stop;
use runner_workspace::bg_session::{launch, BgSession};
use runner_workspace::composer;

#[derive(Debug, Clone)]
pub enum Wake {
    /// Core published `master.wake` on this box's device room (ISS-933), for
    /// the reason `source` names (ISS-38).
    Core {
        project_id: Option<String>,
        source: WakeSource,
    },
    /// This box's websocket came back up, so anything published while it was
    /// down is gone — `rooms.ts:publish` has no buffer and no replay.
    Reconnect,
}

impl Wake {
    pub fn of_frame(data: &serde_json::Value) -> Result<Self, String> {
        let source = WakeSource::of_frame(data)?;
        let project_id = data
            .get("projectId")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        Ok(Wake::Core { project_id, source })
    }

    pub(crate) fn describe(&self) -> String {
        match self {
            Wake::Core {
                project_id: Some(p),
                source,
            } => format!("core, {}, project {p}", source.label()),
            Wake::Core {
                project_id: None,
                source,
            } => format!("core, {}", source.label()),
            Wake::Reconnect => "websocket reconnected — catch-up read".into(),
        }
    }
}

/// A sender for [`Wake`], sized so a burst coalesces instead of queueing.
pub fn wake_channel() -> (mpsc::Sender<Wake>, mpsc::Receiver<Wake>) {
    mpsc::channel(1)
}

/// The registries the master loop shares with the rest of the daemon.
pub struct Shared {
    pub masters: Arc<Masters>,
    pub activity: Arc<agent_activity::Activities>,
    pub job_panes: Arc<JobPanes>,
    pub job_records: Arc<dyn Records>,
    pub drain: Arc<crate::drain::Drain>,
}

impl Shared {
    pub(crate) fn borrowed(&self) -> SweepShared<'_> {
        SweepShared {
            masters: &self.masters,
            activity: &self.activity,
            job_panes: &self.job_panes,
            job_records: self.job_records.as_ref(),
            drain: &self.drain,
        }
    }
}

/// [`Shared`] as one sweep reads it.
#[derive(Clone, Copy)]
pub(crate) struct SweepShared<'a> {
    pub(crate) masters: &'a Arc<Masters>,
    pub(crate) activity: &'a agent_activity::Activities,
    pub(crate) job_panes: &'a Arc<JobPanes>,
    pub(crate) job_records: &'a dyn Records,
    pub(crate) drain: &'a crate::drain::Drain,
}

pub async fn run(
    client: CoreClient,
    mut cfg: Config,
    shared: Shared,
    adopted: tokio::sync::watch::Receiver<bool>,
    mut cancel: tokio::sync::watch::Receiver<bool>,
    mut wake: mpsc::Receiver<Wake>,
) {
    // Each core call a sweep makes is given up on after the bound, so one slow call costs that
    // call and the sweep cannot stretch without limit (ISS-2161).
    let client = client.bounded(crate::session_beat::CALL_BOUND);
    // Live sessions are beaten on a clock of their own, never at the end of a sweep (ISS-2161).
    tokio::spawn(crate::session_beat::run(
        client.clone(),
        shared.masters.clone(),
        shared.activity.clone(),
        cancel.clone(),
    ));
    let mut delay = POLL_INTERVAL;
    let mut last_sweep = Instant::now();
    let mut ledger = match Ledger::default_path().and_then(|p| Ledger::open(&p)) {
        Ok(l) => Some(l),
        Err(e) => {
            tracing::error!("[master] ledger unavailable ({e}) — no master will retire itself");
            None
        }
    };
    let tokens = session_tokens::default_path().map(session_tokens::SessionTokens::at);
    if tokens.is_none() {
        tracing::error!(
            "[master] the control capability map cannot be resolved on this box — no master pane can be minted a capability, and none will be started"
        );
    }
    // a prompt standing on a master's session is read and answered within one of these ticks,
    // and told to Forge (ISS-1268 C2); the relay hook answers it first where it can
    let mut prompts = crate::prompt_watch::PromptWatch::default();
    let mut prompt_tick = tokio::time::interval(crate::prompt_watch::EVERY);
    prompt_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut passes = tokio::time::interval(master_pass::TICK);
    passes.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let sweep_due = tokio::time::sleep(delay);
    tokio::pin!(sweep_due);
    loop {
        tokio::select! {
            _ = passes.tick() => {
                if let Some(led) = ledger.as_mut() {
                    master_pass::reconcile(&client, &shared.masters, &shared.activity, led, master_pass::this_process(), None).await;
                }
            }
            _ = prompt_tick.tick() => {
                prompts.pass(&client).await;
            }
            _ = &mut sweep_due => {
                cfg = resized_each_sweep(&cfg);
                delay = sweep(&client, &cfg, &shared.borrowed(), &adopted, &mut ledger, tokens.as_ref())
                    .await;
                last_sweep = Instant::now();
                sweep_due.as_mut().reset(tokio::time::Instant::now() + delay);
            }
            Some(w) = wake.recv() => {
                let since = last_sweep.elapsed();
                if since < WAKE_FLOOR {
                    tokio::time::sleep(WAKE_FLOOR - since).await;
                }
                tracing::info!("[master] wake ({}) — sweeping now", w.describe());
                cfg = resized_each_sweep(&cfg);
                delay = sweep(&client, &cfg, &shared.borrowed(), &adopted, &mut ledger, tokens.as_ref())
                    .await;
                last_sweep = Instant::now();
                sweep_due.as_mut().reset(tokio::time::Instant::now() + delay);
            }
            _ = cancel.changed() => { if *cancel.borrow() { break; } }
        }
    }
}

/// The config a sweep runs on: the one the last sweep held, its box size read again from
/// config.toml, so a raised `max_subagents` reaches core within one sweep and no restart, which
/// would end every run in the service's cgroup (ISS-2060). A field that does not parse keeps the
/// last value held.
fn resized_each_sweep(held: &Config) -> Config {
    held.resized()
}

/// Whether a runner row's status lets this box take work for its project, and
/// so whether it places a master for it at all.
///
/// Public because `forge-runner master status` answers the same question to an
/// operator, and two copies of this rule is a box that says one thing and does
/// another. `draining` and `disabled` both land here, which is why neither is
/// the control that stops a resident master (ISS-1118).
pub fn accepts_new_work(status: &str) -> bool {
    !matches!(status, "draining" | "disabled")
}

pub(crate) fn next_poll_delay(served: &[runners::MeRunner]) -> Duration {
    let mut soonest: Option<u64> = None;
    for r in served.iter().filter(|r| accepts_new_work(&r.status)) {
        match r.rate_limited_for_seconds {
            Some(secs) if secs > 0 => {
                soonest = Some(soonest.map_or(secs, |s: u64| s.min(secs)));
            }
            _ => return POLL_INTERVAL,
        }
    }
    match soonest {
        None => POLL_INTERVAL,
        Some(secs) => Duration::from_secs(secs).clamp(POLL_INTERVAL, LIMITED_POLL_INTERVAL),
    }
}

pub(crate) async fn sweep(
    client: &CoreClient,
    cfg: &Config,
    shared: &SweepShared<'_>,
    adopted: &tokio::sync::watch::Receiver<bool>,
    ledger: &mut Option<Ledger>,
    tokens: Option<&session_tokens::SessionTokens>,
) -> Duration {
    let Some(served) = read_served(client, shared.masters).await else {
        return POLL_INTERVAL;
    };
    let delay = next_poll_delay(&served);
    if delay > POLL_INTERVAL {
        for r in served.iter().filter(|r| accepts_new_work(&r.status)) {
            tracing::info!(
                "[master] {}: rate-limited ({}) — still sweeping, next pass in {}s",
                r.slug,
                r.limit_reason.as_deref().unwrap_or("unknown"),
                delay.as_secs()
            );
        }
    }
    let now_unix = master_limit::now_unix();
    let sw = Sweep {
        client,
        cfg,
        shared,
        adopted,
        tokens,
        served: &served,
        now_unix,
    };
    let mut found = Found::default();
    for runner in &served {
        sweep_project(&sw, ledger, runner, &mut found).await;
    }
    report_deaf_fleet(shared.masters, &found.deaf);
    report_account_limit(client, &found.account_said, now_unix).await;
    report_job_capacity(cfg, shared.job_panes, shared.activity);
    settle_runs(client, shared, cfg, &served, ledger).await;
    delay
}

/// The projects core serves this box, with the configs of any it no longer
/// serves removed. `None` where core could not be asked, which is recorded.
async fn read_served(
    client: &CoreClient,
    masters: &Arc<Masters>,
) -> Option<Vec<runners::MeRunner>> {
    let served = match runners::list_me(client).await {
        Ok(rs) => rs,
        Err(e) => {
            tracing::warn!("[master] cannot read this box's projects: {e}");
            masters.note_served(Served::Unreadable(e.to_string()));
            return None;
        }
    };
    masters.note_served(Served::Read(
        served.iter().map(|r| r.project_id.clone()).collect(),
    ));
    follow_renames(&served);
    match runner_workspace::mcp::config::sweep_orphaned_sessions(
        &served.iter().map(|r| r.slug.clone()).collect::<Vec<_>>(),
    ) {
        Ok(left) => {
            for (path, why) in left {
                tracing::error!(
                    "[master] {} belongs to a project this box no longer serves and could not be removed: {why} — it holds that project's rendered integration credentials",
                    path.display()
                );
            }
        }
        Err(e) => tracing::error!(
            "[master] could not read {} to check for the configs of projects this box no longer serves: {e} — rendered integration credentials may be sitting there and this pass did not look",
            runner_workspace::mcp::config::session_dir().display()
        ),
    }
    Some(served)
}

fn follow_renames(served: &[runners::MeRunner]) {
    static SAID: std::sync::Mutex<Option<std::collections::HashSet<String>>> =
        std::sync::Mutex::new(None);
    let Some(dir) = runner_platform::config::config_dir() else {
        return;
    };
    let pairs: Vec<(&str, &str)> = served
        .iter()
        .map(|r| (r.project_id.as_str(), r.slug.as_str()))
        .collect();
    let followed = runner_workspace::checkout_key::follow_renames(&dir, &pairs);
    for line in &followed.changed {
        tracing::info!("[master] slug rename: {line}");
    }
    let mut said = SAID
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let said = said.get_or_insert_with(Default::default);
    for line in followed.problems {
        if said.insert(line.clone()) {
            tracing::warn!("[master] {line}");
        }
    }
}

/// What every sweep owes the runs on this box once its masters are seen to:
/// open and close their records at core, say their choices and held
/// checkouts, and give back the ones no master holds.
async fn settle_runs(
    client: &CoreClient,
    shared: &SweepShared<'_>,
    cfg: &Config,
    served: &[runners::MeRunner],
    ledger: &mut Option<Ledger>,
) {
    let boot = runner_core::inflight::boot_identity().unwrap_or_default();
    let sessions = run_record::CoreSessions(client);
    // The condition the gate is in as this run is told to core, stamped on the
    // run itself. `None` where the box cannot read its own config directory,
    // which records none rather than a gate that was clear.
    let gate = runner_platform::config::config_dir().map(|dir| {
        runner_core::degraded::report(&dir, runner_core::agent_activity::now_ms()).degraded
    });
    let (opened, closed) = run_record::settle_at_core(
        &sessions,
        ledger,
        &boot,
        gate.as_ref(),
        runner_core::agent_activity::now_ms(),
    )
    .await;
    let choices_said = say_resume_choices(&CoreChoice(client), ledger, &boot).await;
    if choices_said > 0 {
        tracing::info!("[master] {choices_said} resume choice(s) said on their issues");
    }
    let held_said =
        held_report::report_held_worktrees(&held_report::CoreHeld(client), ledger, &boot).await;
    if held_said > 0 {
        tracing::info!("[master] {held_said} held checkout(s) reported onto their issues");
    }
    if opened > 0 || closed > 0 {
        tracing::info!("[run-record] {opened} run(s) opened at core, {closed} closed");
    }
    give_back_lost_runs(
        boot.as_str(),
        &PaneMasters {
            masters: shared.masters,
        },
        &Reclaim {
            served,
            cfg,
            procs: &SignalProbe,
            killer: &terminate::SystemProcesses,
            closer: &CoreRunState { client },
        },
        &CoreRunState { client },
        &CoreRunState { client },
        recovery::RunWatch {
            core: &CoreBeat { client },
            idle: &PaneActivity {
                activity: shared.activity,
            },
        },
        ledger,
    )
    .await;
}

/// What a look at a session's own screen (a master's roster entry, an adopted pane) said.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PaneSaid {
    Dialog(String),
    Clear,
    Unread,
}

/// The hooks witness a dialog only where the pane could not be read: after a `PermissionRequest`
/// they read `awaiting_permission` until the next turn boundary, long after the screen moved on.
pub(crate) fn dialog_of(
    on_pane: PaneSaid,
    reported: Option<&agent_activity::Activity>,
) -> Option<(String, &'static str)> {
    match on_pane {
        PaneSaid::Dialog(text) => Some((text, "pane")),
        PaneSaid::Clear => None,
        PaneSaid::Unread => reported
            .filter(|a| a.doing() == agent_activity::Doing::AwaitingPermission)
            .map(|_| {
                (
                    "a permission prompt its hooks reported".to_string(),
                    "hooks",
                )
            }),
    }
}

/// What a master's session waits on that only a person answers, as the
/// roster says it (`waitingFor`), naming the session and how to open it.
pub(crate) fn stopped_on(name: &str, seen: Option<&BgSession>) -> Option<String> {
    let s = seen?;
    let waits = composer::excerpt(s.waiting()?, 200);
    Some(match s.id.as_deref() {
        Some(id) => format!("{name}: waits on {waits} (`claude attach {id}` opens it)"),
        None => format!("{name}: waits on {waits}"),
    })
}

/// Tell core what this project's master pane is stopped on, once per change:
/// a pane frozen at a dialog reads `waiting_person` on `masters/standing` and on
/// the runs it hosts, instead of reaching only this box's log.
pub(crate) async fn report_pane_dialog(
    client: &CoreClient,
    masters: &Arc<Masters>,
    activity: &agent_activity::Activities,
    project_id: &str,
) {
    let Some((session_id, name)) = masters.get(project_id) else {
        return;
    };
    let reported = activity.get(&session_id);
    let (on_pane, stop) = match resident::presence(&name).await {
        resident::Presence::Alive(s) => {
            let dialog = stopped_on(&name, Some(&s));
            let printed = match s.id.as_deref() {
                Some(id) => launch::logs(id).await.ok(),
                None => None,
            };
            let stop = master_stop(dialog.as_deref(), printed.as_deref());
            (dialog.map_or(PaneSaid::Clear, PaneSaid::Dialog), Some(stop))
        }
        _ => (PaneSaid::Unread, None),
    };
    let dialog = dialog_of(on_pane, reported.as_ref());
    let text = dialog.as_ref().map(|(t, _)| t.as_str());
    let standing = stop.as_ref().and_then(Option::as_ref);
    let said = claimed(text, standing, agent_activity::now_ms());
    if !masters.claim_dialog_report(project_id, &session_id, said.as_deref()) {
        return;
    }
    let sent = master_api::report_dialog(
        client,
        &session_id,
        dialog.as_ref().map(|(t, src)| (t.as_str(), *src)),
        stop.as_ref().map(Option::as_ref),
    )
    .await;
    match (sent, text.or(standing.map(|s| s.text.as_str()))) {
        (Ok(()), Some(text)) => {
            tracing::warn!("[master] {project_id}: {name} is stopped ({text}); core was told")
        }
        (Ok(()), None) => {}
        (Err(e), _) => {
            masters.forget_dialog_report(project_id);
            tracing::warn!(
                "[master] {project_id}: could not tell core what {name}'s pane is stopped on: {e} — the next sweep sends it again"
            );
        }
    }
}

pub(crate) fn master_stop(dialog: Option<&str>, printed: Option<&str>) -> Option<Stop> {
    let drawn = printed.map(runner_workspace::bg_session::prompt::drawn);
    drawn
        .as_deref()
        .and_then(crate::stop::on_screen)
        .or_else(|| {
            dialog.map(|text| Stop {
                kind: "dialog".to_string(),
                text: composer::excerpt(text, 400),
                options: Vec::new(),
            })
        })
}

pub(crate) fn claimed(dialog: Option<&str>, stop: Option<&Stop>, now_ms: i64) -> Option<String> {
    match stop {
        Some(s) => Some(format!(
            "{}|{}|{}",
            dialog.unwrap_or_default(),
            s.kind,
            now_ms / 60_000
        )),
        None => dialog.map(str::to_string),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NAME: &str = "forge-master-forge-plugin";

    fn session(json: &str) -> BgSession {
        serde_json::from_str(json).unwrap()
    }

    const LOGGED_OUT: &str =
        include_str!("../../../runner-workspace/assets/composer/logged-out-bg-logs-2.1.354.txt");

    #[test]
    fn a_master_stopped_on_a_login_change_is_read_off_its_output_and_said_again_each_minute() {
        assert!(
            !LOGGED_OUT.contains('\n'),
            "the planted stream is the raw one"
        );
        let stop = master_stop(None, Some(LOGGED_OUT)).expect("the logged-out master read as idle");
        assert_eq!(stop.kind, "login_required");
        assert!(stop.text.starts_with("Not logged in"), "{}", stop.text);
        assert!(!stop.text.contains('\u{1b}'), "{}", stop.text);
        let printed = "\u{25cf} Done.\r\n  \u{23bf}  Automatic continue stopped \u{b7} your login changed or ended\r\n";
        let stop = master_stop(None, Some(printed)).expect("the stopped master read as idle");
        assert_eq!(stop.kind, "auto_continue_stopped");
        assert_eq!(master_stop(None, Some("\u{25cf} Done.\r\n")), None);
        let said = claimed(None, Some(&stop), 0);
        assert_eq!(claimed(None, Some(&stop), 59_000), said);
        assert_ne!(claimed(None, Some(&stop), 60_000), said);
    }

    /// ISS-1081's question asked of the roster: a master stopped on a prompt
    /// is what its session waits on, named, within core's 400 characters.
    #[test]
    fn a_session_waiting_on_a_prompt_is_what_the_master_waits_on_naming_it() {
        let waiting = session(
            r#"{"id":"cccc3333","sessionId":"s","pid":1,"status":"waiting","waitingFor":"permission prompt"}"#,
        );
        let said = stopped_on(NAME, Some(&waiting)).expect("a waiting session was not reported");
        assert!(
            said.starts_with(NAME)
                && said.contains("permission prompt")
                && said.contains("cccc3333"),
            "{said}"
        );
        assert_eq!(
            dialog_of(PaneSaid::Dialog(said.clone()), None),
            Some((said, "pane"))
        );
        let long = BgSession {
            waiting_for: Some("x".repeat(5000)),
            ..waiting
        };
        let said = stopped_on(
            &("forge-master-".to_string() + &"p".repeat(83)),
            Some(&long),
        );
        assert!(said.is_some_and(|s| s.chars().count() <= 400));
    }

    #[test]
    fn a_prompt_the_hooks_last_reported_is_no_dialog_once_the_screen_reads_clear() {
        let a = agent_activity::Activities::new();
        let asked = a.record(
            "s",
            agent_activity::Report {
                event: agent_activity::Event::PermissionRequested,
                at: 1,
                subject: None,
                conversation: None,
                transcript: None,
            },
        );
        assert_eq!(asked.doing(), agent_activity::Doing::AwaitingPermission);
        assert_eq!(dialog_of(PaneSaid::Clear, Some(&asked)), None);
        assert_eq!(
            dialog_of(PaneSaid::Unread, Some(&asked)).map(|(_, src)| src),
            Some("hooks")
        );
        assert_eq!(dialog_of(PaneSaid::Unread, None), None);
    }

    #[test]
    fn a_session_idle_busy_or_unread_stops_nothing() {
        for json in [
            r#"{"sessionId":"s","pid":1,"status":"idle"}"#,
            r#"{"sessionId":"s","pid":1,"status":"busy"}"#,
        ] {
            assert_eq!(stopped_on(NAME, Some(&session(json))), None);
        }
        assert_eq!(stopped_on(NAME, None), None);
    }
}
