//! The daemon's long-lived tasks, one per component: each owns its state and
//! stops when `cancel` says so.

use crate::*;

/// A tick now and then once every `period`, measured from the start of each
/// tick, until `cancel` says stop.
///
/// The wait comes before the work, so the interval's first tick — which
/// completes at once — is the first run and not a second one straight after
/// it. Run the other way round, a first update check whose drain gave up after
/// two hours was followed at once by another (ISS-1223).
pub(crate) struct Ticks {
    tick: tokio::time::Interval,
    cancel: watch::Receiver<bool>,
}

impl Ticks {
    pub(crate) fn new(period: std::time::Duration, cancel: watch::Receiver<bool>) -> Self {
        let mut tick = tokio::time::interval(period);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        Self { tick, cancel }
    }

    /// The next tick's instant, or `None` once cancelled.
    pub(crate) async fn next(&mut self) -> Option<tokio::time::Instant> {
        loop {
            tokio::select! {
                _ = self.tick.tick() => return Some(tokio::time::Instant::now()),
                _ = self.cancel.changed() => {
                    if *self.cancel.borrow() { return None; }
                }
            }
        }
    }
}

/// Publish the box ledger's run snapshot for the WebSocket to send.
pub(crate) async fn ledger_snapshot(
    tx: watch::Sender<Option<String>>,
    cancel: watch::Receiver<bool>,
) {
    let mut ticks = Ticks::new(SESSION_LEDGER_INTERVAL, cancel);
    while ticks.next().await.is_some() {
        let snapshot = runner_core::ledger::Ledger::default_path()
            .and_then(|p| runner_core::ledger::Ledger::open(&p))
            .and_then(|led| crate::session_ledger::snapshot(&led));
        match snapshot {
            Ok(runs) => {
                let _ = tx.send(Some(crate::session_ledger::frame(&runs)));
            }
            Err(e) => tracing::warn!("[ledger] snapshot unavailable: {e}"),
        }
    }
}

/// What the update loop needs to apply a release and drain before restarting.
pub(crate) struct Updates {
    pub(crate) url: String,
    pub(crate) auto: bool,
    pub(crate) inflight: Arc<AtomicUsize>,
    pub(crate) drain: Arc<drain::Drain>,
    pub(crate) runner: Arc<ClaudeCodeRunner>,
    pub(crate) bound: Config,
    pub(crate) assignments: Arc<CoreClient>,
    pub(crate) carry: HandOver,
    /// The build core serves, as the heartbeat last named it (ISS-1358).
    pub(crate) served: served::Served,
}

/// Warn when a newer release exists; with `update.auto`, apply it and restart
/// once idle. First check ~30s after start, then every six hours, and again
/// whenever the heartbeat names a build core serves that the last check did
/// not read (ISS-1358).
pub(crate) async fn updates(mut u: Updates, cancel: watch::Receiver<bool>) {
    tokio::time::sleep(std::time::Duration::from_secs(30)).await;
    let mut ticks = Ticks::new(UPDATE_CHECK_INTERVAL, cancel);
    let mut checked: Option<heartbeat::ServedRelease> = None;
    loop {
        // The timer first, so the first tick, which completes at once, is the
        // first check and the build it reads is not checked again straight after.
        let checked_at = tokio::select! {
            biased;
            tick = ticks.next() => match tick {
                Some(at) => at,
                None => return,
            },
            now = served::next(&mut u.served) => {
                if !served::moved(checked.as_ref(), now.as_ref()) {
                    continue;
                }
                tracing::info!(
                    "[update] core serves {} now — checking without waiting for the timer",
                    now.as_ref().map_or("another build", |s| s.version.as_str())
                );
                tokio::time::Instant::now()
            }
        };
        if let Some(read) = check_update(&u, checked_at).await {
            checked = Some(read);
        }
    }
}

/// One check: the build the manifest names, where it could be read, so the
/// loop knows which build it has already acted on.
async fn check_update(
    u: &Updates,
    checked_at: tokio::time::Instant,
) -> Option<heartbeat::ServedRelease> {
    match runner_update::fetch_manifest(&u.url).await {
        Ok(m) => {
            let read = heartbeat::ServedRelease {
                version: m.version.clone(),
                commit: m.commit.clone(),
            };
            act_on(u, &m, checked_at).await;
            Some(read)
        }
        Err(e) => {
            tracing::debug!("[update] check failed: {e}");
            None
        }
    }
}

async fn act_on(u: &Updates, m: &runner_update::Manifest, checked_at: tokio::time::Instant) {
    let Updates {
        auto,
        inflight,
        drain,
        runner,
        bound,
        assignments,
        carry,
        ..
    } = u;
    let auto = *auto;
    match m {
        m if runner_update::is_newer(&m.version, runner_update::CURRENT_VERSION) => {
            tracing::warn!(
                "[update] available: {} → {}",
                runner_update::CURRENT_VERSION,
                m.version
            );
            if auto && cfg!(not(unix)) {
                // Renaming over the running image is refused here, and nothing
                // would start the new build after it, so the download is not
                // even taken: the release is named and left to the operator.
                tracing::error!(
                    "[update] {} is available and auto-update is refused on this platform: {}. Stop forge-runner, install {} by hand, and start it again",
                    m.version,
                    handover::NO_HANDOVER_HERE,
                    m.version
                );
            } else if auto {
                match runner_update::apply(m, Some(&carry.served)).await {
                    Ok(runner_update::Applied::HeldBack { rejected, exe }) => tracing::warn!(
                        "[update] {} is not installed: {}",
                        rejected.version,
                        rejected.why(&exe)
                    ),
                    Ok(runner_update::Applied::Installed(o)) => {
                        // The new binary is already swapped on disk; this
                        // process hands over to it once its own in-process
                        // work has ended.
                        tracing::warn!(
                            "[update] applied {} → {} — handing over to it once this process's own work ends",
                            o.from,
                            o.to
                        );
                        // From this instant `current_exe()` in this process
                        // reads `<path> (deleted)`, and the handover that ends
                        // that may wait on a chat turn for as long as it runs.
                        // So every bound checkout is repointed at the build
                        // just installed, now, rather than at the next pane
                        // preparation. Which checkouts those are is asked for
                        // again rather than carried from boot: an assignment
                        // made since is one this daemon has been preparing
                        // panes in, and its settings file names the binary
                        // this update just replaced.
                        let assigned = runners::list_me(assignments).await.ok();
                        repair_installed_hooks(assigned.as_deref(), bound, "after an update");
                        let cause = format!("update {} → {}", o.from, o.to);
                        let next = || drain::NextAttempt {
                            by: "the next update check".into(),
                            due_in: UPDATE_CHECK_INTERVAL.saturating_sub(checked_at.elapsed()),
                        };
                        let outcome = drain::drain_to_idle(
                            drain,
                            "update",
                            &cause,
                            inflight,
                            || close_parked_sessions(runner),
                            next,
                        )
                        .await;
                        match outcome {
                            drain::Drained::NotNow(why) => tracing::warn!(
                                "[update] {} stands on disk and this process keeps serving {} — {why}; the next update check tries again",
                                o.to,
                                o.from
                            ),
                            drain::Drained::GaveUp => {}
                            drain::Drained::Idle => {
                                hand_over(drain, carry, "update", &cause, next());
                            }
                        }
                    }
                    Ok(runner_update::Applied::UpToDate) => {}
                    Err(e) => tracing::warn!("[update] apply failed: {e}"),
                }
            }
        }
        _ => tracing::debug!("[update] up to date"),
    }
}

/// Credential watch (ISS-467): a fresh `forge-runner login` rotates the device
/// token in the cred store, but the HTTP client and the WebSocket were built
/// with the token captured at startup. When the stored token changes, drain
/// in-flight work and exit so systemd relaunches with every client rebuilt.
/// It fires only on an actual change, so it cannot become the old 401
/// fast-restart hammer.
pub(crate) async fn cred_watch(
    startup_token: String,
    inflight: Arc<AtomicUsize>,
    drain: Arc<drain::Drain>,
    runner: Arc<ClaudeCodeRunner>,
    carry: HandOver,
    cancel: watch::Receiver<bool>,
) {
    tokio::time::sleep(std::time::Duration::from_secs(30)).await;
    // What this loop last said about a drain it could not start, so a refusal
    // it meets every thirty seconds is said once.
    let mut said: Option<String> = None;
    let mut ticks = Ticks::new(std::time::Duration::from_secs(30), cancel);
    while ticks.next().await.is_some() {
        // Only act on a confirmed, changed token. None/Err (a transient
        // read during the atomic rename, or a cleared store) is left
        // alone so a blip never triggers a restart.
        if let Ok(Some(current)) = runner_platform::cred_store::load_device_token() {
            if current != startup_token {
                if cfg!(not(unix)) {
                    if said.is_none() {
                        tracing::error!(
                            "[cred] the device token changed (re-login detected), and this daemon cannot take it: {}. Restart forge-runner by hand so it reads the new token; until then it goes on with the token it started with",
                            handover::NO_HANDOVER_HERE
                        );
                    }
                    said = Some("no handover here".into());
                    continue;
                }
                if said.is_none() {
                    tracing::warn!(
                                "[cred] device token changed (re-login detected) — handing over to a fresh image of this build once this process's own work ends, which reads the new token"
                            );
                }
                let next = || drain::NextAttempt {
                    by: "this loop's next handover".into(),
                    due_in: std::time::Duration::from_secs(drain::DRAIN_REOPEN_SECS),
                };
                match drain::drain_to_idle(
                    &drain,
                    "cred",
                    "a new device token",
                    &inflight,
                    || close_parked_sessions(&runner),
                    next,
                )
                .await
                {
                    drain::Drained::Idle => {}
                    drain::Drained::GaveUp => {
                        said = Some("gave up".into());
                        continue;
                    }
                    drain::Drained::NotNow(why) => {
                        // Keyed on the kind, not the sentence: the
                        // time remaining in it changes every minute.
                        let kind = match &why {
                            drain::NotNow::UnderWay { cause } => {
                                format!("under way: {cause}")
                            }
                            drain::NotNow::Reopened { .. } => "reopened".to_string(),
                        };
                        if said.as_deref() != Some(kind.as_str()) {
                            tracing::warn!("[cred] the new device token waits: {why}");
                        }
                        said = Some(kind);
                        continue;
                    }
                }
                hand_over(&drain, &carry, "cred", "a new device token", next());
                said = Some("handover failed".into());
            }
        }
    }
}

/// What a beat's answer is published to: the orientation revisions core names,
/// and the runner build it serves (ISS-1358).
pub(crate) struct Heard {
    pub(crate) revisions: watch::Sender<Option<heartbeat::Revisions>>,
    pub(crate) release: watch::Sender<Option<heartbeat::ServedRelease>>,
}

/// The disk reading and the heartbeat that carries it, which publishes what
/// core names on each answer to `heard`.
pub(crate) fn spawn_heartbeat(
    client: &Arc<CoreClient>,
    heard: Heard,
    boxes: runner_box::Boxes,
    masters: Arc<crate::master::Masters>,
    cancel: &watch::Receiver<bool>,
) {
    let disk = spawn_headroom(cancel.clone());
    let cancel = cancel.clone();
    tokio::spawn(heartbeat(
        client.clone(),
        disk,
        heard,
        boxes,
        masters,
        cancel,
    ));
}

/// The heartbeat, carrying the gate, pool-read and binary conditions and the
/// newest disk reading [`headroom`] took, and publishing the orientation
/// revisions each answer names to `revisions`, which the orientation refresh
/// reads (ISS-1066).
async fn heartbeat(
    client: Arc<CoreClient>,
    disk: watch::Receiver<Option<Vec<runner_proto::disk::Root>>>,
    heard: Heard,
    boxes: runner_box::Boxes,
    masters: Arc<crate::master::Masters>,
    cancel: watch::Receiver<bool>,
) {
    // Whether core may hold a stopped placement of this box's that no beat has cleared: true at
    // start, because a daemon restart forgets what it stopped and core still holds the row.
    let mut may_hold_stopped = true;
    // The verdict this loop last shouted about, so a gate failing open says so
    // once rather than every thirty seconds. Held here and not on disk: a daemon
    // that starts into a gate already failing open states what it inherited.
    let mut shouted: Option<runner_proto::gate::Verdict> = None;
    let period = std::time::Duration::from_secs(heartbeat::INTERVAL_SECS);
    let mut ticks = Ticks::new(period, cancel);
    while ticks.next().await.is_some() {
        // a box whose device stopped answering is failed by name: a warm one before an open can take it (ISS-1324), a live one so it never stands at agent with its emulator gone (ISS-2284)
        let sweep = boxes.clone();
        tokio::spawn(async move { sweep.sweep_devices().await });
        let conditions = heartbeat::Conditions {
            disk: disk.borrow().clone(),
            chat_rooms: runner_agent::claude_code::room::chat_room_facts(),
            boxes: boxes.health(),
            master_placements: placements_report(&masters, may_hold_stopped),
            connectors: runner_workspace::connectors::ClaudeHome::from_env()
                .map(|home| runner_workspace::connectors::known(&home)),
            ..heartbeat_conditions(
                runner_platform::config::config_dir().as_deref(),
                agent_activity::now_ms(),
            )
        };
        if let Some(g) = conditions.gate.as_ref() {
            let _ = announce_gate(g, &mut shouted);
        }
        if beat_once(&client, &conditions, &heard).await {
            may_hold_stopped = conditions
                .master_placements
                .as_ref()
                .is_some_and(|p| !p.is_empty());
        }
    }
}

/// The stopped placements this beat names: the list while any stands, one empty list after the last
/// is gone (or at start) so core clears its row, and no key otherwise: a core that predates the
/// field refuses an unknown key, so a box that never stopped one says nothing it must not.
pub(crate) fn placements_report(
    masters: &crate::master::Masters,
    may_hold_stopped: bool,
) -> Option<runner_proto::master_placement::Report> {
    let report = runner_proto::master_placement::Report {
        stopped: masters.stopped_placements(),
        failing: masters.failing_placements(),
    };
    (!report.is_empty() || may_hold_stopped).then_some(report)
}

/// One beat: what core refused is said, and the revisions it named are
/// published on every answer, moved or not, so a refresh whose read of
/// `me/runners` failed is asked again on the next beat. The build core serves
/// is published only when it changed, so the update loop wakes for a move and
/// not for every beat. A beat core did not answer publishes nothing.
pub(crate) async fn beat_once(
    client: &CoreClient,
    conditions: &heartbeat::Conditions,
    heard: &Heard,
) -> bool {
    match heartbeat::beat(client, conditions).await {
        Err(e) => {
            tracing::warn!("[heartbeat] {e}");
            false
        }
        Ok(answer) => {
            warn_refused(&answer.refused);
            heard.revisions.send_replace(answer.orientations);
            heard.release.send_if_modified(|was| {
                let changed = *was != answer.release;
                if changed {
                    was.clone_from(&answer.release);
                }
                changed
            });
            true
        }
    }
}

/// The workspace-provisioning sweep: catches up a device that was offline when
/// a project was assigned. Core returns only `queued` rows.
pub(crate) async fn provision_sweep(
    client: Arc<CoreClient>,
    cfg: Arc<Config>,
    cancel: watch::Receiver<bool>,
) {
    let mut ticks = Ticks::new(std::time::Duration::from_secs(90), cancel);
    while ticks.next().await.is_some() {
        runner_workspace::provision::run_pending(&client, &cfg).await;
    }
}

/// Reclaim finished runs' checkouts the ledger no longer holds, and start the
/// scratch-root sweep beside it.
pub(crate) async fn worktree_reap(cfg: Arc<Config>, mut cancel_rx: watch::Receiver<bool>) {
    use runner_workspace::worktree_reap::{SweepClock, SWEEP_PERIOD};
    tokio::spawn(scratch::scratch_reap(cancel_rx.clone()));
    let mut clock = SweepClock::default();
    let mut wait = std::time::Duration::ZERO;
    loop {
        tokio::select! {
            _ = tokio::time::sleep(wait) => {
                let held_by = runner_core::ledger::Ledger::default_path()
                    .and_then(|p| runner_core::ledger::Ledger::open(&p))
                    .and_then(|l| runner_workspace::worktree_reap::HeldTrees::from_ledger(&l));
                let held_by = match held_by {
                    Ok(h) => h,
                    Err(err) => {
                        let outage = clock.unreadable(std::time::Instant::now());
                        if outage.announce {
                            tracing::error!(
                                "[worktree-reap] the ledger will not open ({err}) — this sweep is the only thing that removes a finished run's checkout, so none is reclaimed while that holds; retrying in {}s",
                                outage.retry_in.as_secs()
                            );
                        }
                        wait = outage.retry_in;
                        continue;
                    }
                };
                wait = SWEEP_PERIOD;
                if let Some(off_for) = clock.readable(std::time::Instant::now()) {
                    tracing::warn!(
                        "[worktree-reap] the ledger opens again — the sweep was off for {}s, and any checkout that fell due in that time is reclaimed by this one",
                        off_for.as_secs()
                    );
                }
                for (slug, b) in &cfg.bindings {
                    let swept = runner_workspace::worktree_reap::reap_repo(
                        &b.repo_path,
                        runner_workspace::worktree_reap::MIN_AGE,
                        &held_by,
                    )
                    .await;
                    if !swept.removed.is_empty() {
                        tracing::info!(
                            "[worktree-reap] {slug}: removed {} stale worktree(s)",
                            swept.removed.len()
                        );
                    }
                    for (path, run_id) in &swept.held {
                        tracing::info!(
                            "[worktree-reap] {slug}: kept {} for run {run_id}",
                            path.display()
                        );
                    }
                }
            }
            _ = cancel_rx.changed() => { if *cancel_rx.borrow() { break; } }
        }
    }
}

/// Start [`headroom`], answering the receiver the heartbeat reads its newest
/// reading from: `None` until the first reading is taken.
pub(crate) fn spawn_headroom(
    cancel: watch::Receiver<bool>,
) -> watch::Receiver<Option<Vec<runner_proto::disk::Root>>> {
    let (disk, read) = watch::channel(None);
    tokio::spawn(headroom(disk, cancel));
    read
}

/// What the box has left, on its own clock rather than the reap sweep's: the
/// box that raised ISS-1260 crossed both of core's thresholds inside four
/// hours. Each reading is handed to the heartbeat, which carries it to core.
async fn headroom(
    disk: watch::Sender<Option<Vec<runner_proto::disk::Root>>>,
    cancel: watch::Receiver<bool>,
) {
    use runner_workspace::headroom::{self, TICK};
    let roots = headroom::scratch_roots();
    let mut ticks = Ticks::new(TICK, cancel);
    while ticks.next().await.is_some() {
        // `statvfs` blocks for as long as a hung network or FUSE mount does, so
        // it goes to the blocking pool, awaited plainly so at most one reading
        // is ever out (consult 404196 F1, 825bfe F1).
        let here = roots.clone();
        let survey = tokio::task::spawn_blocking(move || headroom::survey(&here))
            .await
            .unwrap_or_else(|e| {
                vec![runner_proto::disk::Root::new(
                    "<none>",
                    runner_proto::disk::Reading::Refused {
                        refused: format!("the reading did not finish ({e})"),
                    },
                )]
            });
        disk.send_replace(Some(survey));
    }
}

/// The shared-skill plugin-marketplace sweep (ISS-739), after a jittered delay
/// of up to ten minutes so a fleet restarting together does not hit the remote
/// at once.
pub(crate) async fn plugin_sweep(
    client: Arc<CoreClient>,
    cfg: Arc<Config>,
    mut cancel: watch::Receiver<bool>,
) {
    let jitter_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .subsec_millis() as u64
        % 1000;
    tokio::select! {
        _ = tokio::time::sleep(std::time::Duration::from_millis(jitter_ms * 600)) => {}
        _ = cancel.changed() => { if *cancel.borrow() { return; } }
    }
    let period = std::time::Duration::from_secs(cfg.plugins.poll_interval_secs.max(1));
    let mut ticks = Ticks::new(period, cancel);
    while ticks.next().await.is_some() {
        sweep_plugins(&client, &cfg).await;
    }
}

/// Adopt the job panes a previous daemon left, then supervise them.
pub(crate) async fn job_panes(
    client: CoreClient,
    panes: Arc<pool_jobs::JobPanes>,
    records: Arc<dyn pool_jobs::Records>,
    activity: Arc<agent_activity::Activities>,
    adopted: watch::Sender<bool>,
    cancel: watch::Receiver<bool>,
) {
    let report = pool_jobs::CoreReport { client: &client };
    pool_jobs::adopt(&pool_jobs::TmuxPanes, &report, records.as_ref(), &panes).await;
    let _ = adopted.send(true);
    let mut ticks = Ticks::new(POOL_SUPERVISE_INTERVAL, cancel);
    while ticks.next().await.is_some() {
        pool_jobs::supervise(
            &pool_jobs::TmuxPanes,
            &report,
            records.as_ref(),
            &panes,
            activity.as_ref(),
        )
        .await;
    }
}

/// The control socket a pane's hooks and `forge-runner run` talk to.
#[cfg(unix)]
pub(crate) fn control(
    client: &Arc<CoreClient>,
    activity: &Arc<agent_activity::Activities>,
    masters: &Arc<master::Masters>,
    drain: &Arc<drain::Drain>,
    cancel_rx: watch::Receiver<bool>,
) -> Result<()> {
    let Some(tokens_path) = session_tokens::default_path() else {
        return Err(runner_platform::error::Error::Other(
            "cannot resolve the control token map path".into(),
        ));
    };
    let ctl_ledger = Arc::new(std::sync::Mutex::new(
        match runner_core::ledger::Ledger::default_path()
            .and_then(|p| runner_core::ledger::Ledger::open(&p))
        {
            Ok(l) => Some(l),
            Err(e) => {
                tracing::error!(
                    "[control] cannot open the run ledger: {e} — declarations will be refused"
                );
                None
            }
        },
    ));
    let ctl = Arc::new(control::Control {
        tokens: session_tokens::SessionTokens::at(tokens_path),
        activity: activity.clone(),
        masters: masters.clone(),
        ledger: ctl_ledger,
        boot_id: runner_core::inflight::boot_identity().unwrap_or_default(),
        config_dir: runner_platform::config::config_dir(),
        promises: std::sync::Mutex::new(control::GateMemory::default()),
        drain: drain.clone(),
        hosts: Arc::new(runner_platform::subagent_host::ProcHosts::system()),
        core: Some(client.clone()),
    });
    tokio::spawn(async move {
        if let Err(e) = control::serve(ctl, cancel_rx).await {
            tracing::error!("[control] {e}");
        }
    });
    Ok(())
}

/// What core would not take off this box's heartbeat, said where an operator
/// reads: a report core refuses is reaching nobody but this box.
fn warn_refused(refused: &heartbeat::Refused) {
    if let Some(r) = &refused.gate {
        tracing::warn!(
            "[gate] core refused this box's gate condition: {r} — the gate's state is reaching \
             nobody but this box, which is the silence the report exists to end"
        );
    }
    if let Some(r) = &refused.pool {
        tracing::warn!(
            "[pool] core refused this box's pool-read report: {r} — which projects this box \
             cannot read is reaching nobody but this box's own status and log"
        );
    }
    if let Some(r) = &refused.disk {
        tracing::warn!(
            "[headroom] core refused this box's disk reading: {r} — how much its scratch \
             filesystems have left is reaching nobody"
        );
    }
    if let Some(r) = &refused.master_placements {
        tracing::warn!(
            "[master] core refused this box's stopped-placement report: {r} — a master this box \
             stopped placing is reaching nobody but this box's own log"
        );
    }
    if let Some(r) = &refused.binaries {
        tracing::warn!(
            "[binaries] core refused this box's missing-binary report: {r} — which pane binaries \
             this box cannot resolve is reaching nobody but this box's own log"
        );
    }
}

/// Say once, at a level somebody watches, that this box's declaration gate has
/// started admitting work it never judged.
///
/// The hook that writes most of these marks is a short-lived process whose
/// output reaches nobody, so before this the journal was silent through 278 of
/// them (ISS-1192). `shouted` is what stops it being said every thirty seconds.
///
/// Returns whether it spoke, so the rule can be asserted rather than read off a
/// log somebody has to capture.
fn announce_gate(
    gate: &runner_proto::gate::Condition,
    shouted: &mut Option<runner_proto::gate::Verdict>,
) -> bool {
    let speak =
        gate.verdict == runner_proto::gate::Verdict::FailingOpen && *shouted != Some(gate.verdict);
    if speak {
        tracing::warn!(
            "[gate] this box's declaration gate is FAILING OPEN: {} dispatch(es) admitted without \
             a decision at {}/day, newest {}s ago. Every one of them ran with the declaration \
             instruction as advice. Last reason: {}",
            gate.count,
            gate.per_day.unwrap_or_default().round(),
            gate.since_last_ms.unwrap_or_default() / 1000,
            gate.last
                .as_ref()
                .map_or("none recorded", |l| l.detail.as_str()),
        );
    }
    *shouted = Some(gate.verdict);
    speak
}

/// One plugin sweep: ask the server which plugins this device's bound projects designate, then
/// reconcile. A server error degrades to local-only config rather than skipping the sweep — the
/// device must keep converging on its own `[plugins]` block when core is unreachable.
async fn sweep_plugins(client: &CoreClient, cfg: &Config) {
    if !cfg.plugins.enabled {
        return;
    }

    let designated = match runner_transport::plugins::list_designated(client).await {
        Ok(list) => list,
        Err(e) => {
            tracing::warn!(
                "[plugins] server designation fetch failed, using local config only: {e}"
            );
            Vec::new()
        }
    };

    let server: Vec<runner_workspace::plugin_sync::PluginTarget> = designated
        .iter()
        .map(|d| {
            if let Some(conflict) = &d.pinned_ref_conflict {
                tracing::warn!(
                    "[plugins] {}/{} — bound projects pinned different refs {:?}; server sent no pin",
                    d.marketplace,
                    d.name,
                    conflict
                );
            }
            tracing::info!(
                "[plugins] designated {}/{} by project(s) {:?}",
                d.marketplace,
                d.name,
                d.projects
            );
            runner_workspace::plugin_sync::PluginTarget {
                marketplace: d.marketplace.clone(),
                name: d.name.clone(),
                pinned_ref: d.pinned_ref.clone(),
                auto_update: true,
            }
        })
        .collect();

    let source = runner_workspace::plugin_source::installed();
    runner_workspace::plugin_sync::ensure_plugins(&cfg.plugins, &server, source).await;
}

/// The gate, answered-dialog and pool conditions off the files beside `config.toml`, none where
/// there is no such directory to read, and the pane binaries this box cannot
/// resolve, read every beat: a binary installed or removed since the last one
/// reaches core within a beat, not at the next pane start.
fn heartbeat_conditions(
    config_dir: Option<&std::path::Path>,
    now_ms: i64,
) -> heartbeat::Conditions {
    let binaries = Some(runner_workspace::terminal::missing_binaries());
    let Some(dir) = config_dir else {
        return heartbeat::Conditions {
            binaries,
            ..heartbeat::Conditions::default()
        };
    };
    heartbeat::Conditions {
        gate: Some(degraded::report(dir, now_ms).degraded),
        pool: pool_reads::report(dir, now_ms).ok(),
        binaries,
        dialogs: runner_core::dialog_answer::report(dir),
        disk: None,
        chat_rooms: None,
        boxes: None,
        master_placements: None,
        connectors: None,
    }
}

#[cfg(all(test, unix))]
mod cancel_tests;

mod frames;
pub(crate) use frames::{on_frame, FrameCtx};

pub(crate) mod served;

mod scratch;
