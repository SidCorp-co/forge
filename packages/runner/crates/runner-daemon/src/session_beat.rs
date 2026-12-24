/*
 * The beat of every live session this box holds, on a clock of its own (ISS-2161).
 *
 * Core fails a run session, and a master session, that has not beaten for ten minutes. The beats
 * once rode the end of the serial master sweep, so a sweep that a slow core stretched past ten
 * minutes silenced runs whose panes were working. This task beats on its own timer: no sweep,
 * recovery pass or master turn stands between a live session and its beat.
 */

use std::collections::BTreeSet;
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use crate::master::Masters;
use crate::master_pass::{self, PaneBeat};
use runner_core::agent_activity::Activities;
use runner_core::ledger::{Ledger, Run};
use runner_transport::run_sessions;
use runner_transport::CoreClient;

/// How often a run session is beaten: a sixth of the window core reaps at.
pub(crate) const RUN_BEAT_EVERY: Duration = Duration::from_secs(60);

/// What one core call of a beat or a sweep may take before it is given up on, so a slow core costs
/// one call and never the whole pass. Under the client's 30s default, over core's p95.
pub const CALL_BOUND: Duration = Duration::from_secs(20);

/// The run sessions `runs` hold, each once.
pub(crate) fn session_ids(runs: &[Run]) -> Vec<String> {
    runs.iter()
        .filter_map(|r| r.session_id.clone())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

/// `beat` for each of `ids` at once, each given up on after `bound`. Returns how many were taken,
/// so one that hangs costs its own `bound` and delays none of the others.
pub(crate) async fn beat_bounded<F, Fut>(ids: Vec<String>, bound: Duration, beat: F) -> usize
where
    F: Fn(String) -> Fut,
    Fut: Future<Output = bool> + Send + 'static,
{
    let mut set = tokio::task::JoinSet::new();
    for id in ids {
        let call = beat(id);
        set.spawn(async move { tokio::time::timeout(bound, call).await.unwrap_or(false) });
    }
    let mut taken = 0;
    while let Some(done) = set.join_next().await {
        if done.unwrap_or(false) {
            taken += 1;
        }
    }
    taken
}

fn live_run_sessions() -> Vec<String> {
    let opened = Ledger::default_path().and_then(|p| Ledger::open_read_only(&p));
    match opened.and_then(|l| l.unclosed_runs()) {
        Ok(runs) => session_ids(&runs),
        Err(e) => {
            tracing::warn!("[session-beat] cannot read the ledger's runs ({e}); no run session beaten this tick");
            Vec::new()
        }
    }
}

/// Beat until `cancel` says stop: the run sessions in the ledger every [`RUN_BEAT_EVERY`], and the
/// master panes on the master pass's own tick.
pub(crate) async fn run(
    client: CoreClient,
    masters: Arc<Masters>,
    activity: Arc<Activities>,
    mut cancel: tokio::sync::watch::Receiver<bool>,
) {
    let mut runs = tokio::time::interval(RUN_BEAT_EVERY);
    runs.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut panes_tick = tokio::time::interval(master_pass::TICK);
    panes_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut panes = PaneBeat::default();
    loop {
        tokio::select! {
            _ = runs.tick() => {
                let ids = live_run_sessions();
                let c = client.clone();
                let n = ids.len();
                let taken = beat_bounded(ids, CALL_BOUND, move |id| {
                    let c = c.clone();
                    async move { run_sessions::beat(&c, &id).await.is_ok() }
                })
                .await;
                if taken < n {
                    tracing::warn!("[session-beat] core took {taken} of {n} run-session beats this tick");
                }
            }
            _ = panes_tick.tick() => {
                let _ = tokio::time::timeout(
                    CALL_BOUND * 2,
                    master_pass::beat_panes(&client, &masters, &activity, &mut panes),
                )
                .await;
            }
            _ = cancel.changed() => { if *cancel.borrow() { break; } }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // ISS-2161: a call core never answers costs its own bound, and the beats beside it still land.
    #[tokio::test]
    async fn a_hung_beat_is_given_up_on_and_does_not_hold_the_others() {
        let started = std::time::Instant::now();
        let taken = beat_bounded(
            vec!["hangs".into(), "a".into(), "b".into()],
            Duration::from_millis(100),
            |id| async move {
                if id == "hangs" {
                    tokio::time::sleep(Duration::from_secs(60)).await;
                }
                true
            },
        )
        .await;
        assert_eq!(taken, 2);
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn the_beat_is_well_inside_the_reap_window() {
        // core reaps a session silent for 10 minutes (SESSION_SILENCE_REAP_MS)
        assert!(RUN_BEAT_EVERY * 5 <= Duration::from_secs(600));
        assert!(CALL_BOUND < Duration::from_secs(30));
    }
}
