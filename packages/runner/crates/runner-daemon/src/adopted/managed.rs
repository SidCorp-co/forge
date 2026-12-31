//! The acts a managed session takes and a watch-only one never does (ISS-2408): started again when
//! it is gone, and a dialog its allowlist names answered. Both reach tmux through [`Hands`], which
//! nothing else in the watch holds.

use runner_core::ledger::{Adopted, Ledger, Managed};
use runner_workspace::adopted_pane::{self, Hands, PaneRead, Tmux};
use runner_workspace::adopted_transcript::Seat;
use runner_workspace::composer;
use runner_workspace::launch_spec::LaunchSpec;

use super::Seen;

const RESTARTS_IN_WINDOW: i64 = 3;
const RESTART_WINDOW_MS: i64 = 30 * 60_000;

/// Allowlisted kinds: a permission prompt and an unknown dialog are a person's.
pub const ANSWERABLE: [&str; 3] = ["account_switch", "usage_limit", "development_channels"];

/// The arrow presses from the highlighted option to the one `answer` opens, then Enter.
fn keys_to(screen: &str, answer: &str) -> Option<Vec<&'static str>> {
    let (options, at) = composer::choice_list(screen)?;
    let want = answer.to_lowercase();
    let to = options
        .iter()
        .position(|o| o.to_lowercase().starts_with(&want))?;
    let step = if to > at { "Down" } else { "Up" };
    let mut keys = vec![step; to.abs_diff(at)];
    keys.push("Enter");
    Some(keys)
}

fn spec_of(led: &mut Ledger, name: &str) -> Option<LaunchSpec> {
    serde_json::from_str(&led.launch(name).ok()??).ok()
}

/// A conversation can move on to a new id while the session runs, and a restart continues the last.
fn follow_conversation(led: &mut Ledger, a: &Adopted, seat: &Seat, pid: u32) {
    let Some(mut spec) = spec_of(led, &a.name) else {
        return;
    };
    let Some((_, id)) = seat.session_of(pid) else {
        return;
    };
    if spec.resume_id != id {
        spec.resume_id = id;
        if let Ok(raw) = serde_json::to_string(&spec) {
            if let Err(e) = led.set_launch(&a.name, &raw) {
                tracing::warn!(
                    "[adopted] {}: the conversation id was not stored: {e}",
                    a.name
                );
            }
        }
    }
}

async fn restart(
    led: &mut Ledger,
    a: &Adopted,
    tmux: &impl Tmux,
    hands: &impl Hands,
    now_ms: i64,
) -> runner_platform::error::Result<()> {
    let tried = led.restarts_since(&a.name, now_ms - RESTART_WINDOW_MS)?;
    if tried >= RESTARTS_IN_WINDOW {
        return Ok(());
    }
    let Some(spec) = spec_of(led, &a.name) else {
        return Ok(());
    };
    led.note_restart(&a.name, now_ms)?;
    let last = if tried + 1 == RESTARTS_IN_WINDOW {
        "; no further restart for 30 minutes"
    } else {
        ""
    };
    let stood = match hands.start(&spec).await {
        Ok(()) => adopted_pane::resolve(tmux, &spec.socket, &spec.session)
            .await
            .map_err(|r| r.to_string()),
        Err(e) => Err(e),
    };
    let (act, detail) = match stood {
        Ok(seen) => {
            led.repoint(&a.name, &seen.socket_path, &seen.pane_id, seen.pane_pid)?;
            (
                "restarted",
                format!(
                    "resumed conversation {} in {}{last}",
                    spec.resume_id, spec.cwd
                ),
            )
        }
        Err(e) => (
            "restart_failed",
            composer::excerpt(&format!("{e}{last}"), 500),
        ),
    };
    tracing::warn!("[adopted] {}: {act}: {detail}", a.name);
    led.note_act(&a.name, act, now_ms, &detail)
}

async fn answer(
    led: &mut Ledger,
    a: &Adopted,
    m: &Managed,
    tmux: &impl Tmux,
    hands: &impl Hands,
    now_ms: i64,
) -> runner_platform::error::Result<()> {
    let Some(open) = led
        .stops(&a.name)?
        .into_iter()
        .find(|s| s.cleared_at.is_none() && !s.answered)
    else {
        return Ok(());
    };
    let Some((_, option)) = m
        .answers
        .iter()
        .find(|(kind, _)| *kind == open.kind && ANSWERABLE.contains(&kind.as_str()))
    else {
        return Ok(());
    };
    let PaneRead::Seen { screen, .. } = adopted_pane::read(tmux, &a.socket, &a.pane_id).await
    else {
        return Ok(());
    };
    // the screen is read again here, and only the dialog recorded is answered
    if crate::stop::on_screen(&screen).is_none_or(|s| s.kind != open.kind) {
        return Ok(());
    }
    let Some(keys) = keys_to(&screen, option) else {
        return Ok(());
    };
    led.mark_answered(&a.name, open.first_seen_at)?;
    if let Err(e) = hands.keys(&a.socket, &a.pane_id, &keys).await {
        tracing::warn!(
            "[adopted] {}: the {} dialog was not answered: {e}",
            a.name,
            open.kind
        );
        return Ok(());
    }
    let detail = format!("{}: answered `{option}`", open.kind);
    tracing::info!("[adopted] {}: {detail}", a.name);
    led.note_act(&a.name, "answered", now_ms, &detail)
}

pub async fn act(
    led: &mut Ledger,
    tmux: &impl Tmux,
    hands: &impl Hands,
    seat: &Seat,
    seen: &[Seen],
    now_ms: i64,
) {
    let Ok(rows) = led.adopted_sessions() else {
        return;
    };
    for a in rows.iter().filter(|a| a.released_at.is_none()) {
        let Ok(Some(m)) = led.managed(&a.name) else {
            continue;
        };
        let Some(health) = seen
            .iter()
            .find(|s| s.name == a.name)
            .and_then(|s| s.health.as_ref())
        else {
            continue;
        };
        let done = match health {
            super::Health::Gone(_) => restart(led, a, tmux, hands, now_ms).await,
            _ => {
                if let Some(pid) = a.pane_pid {
                    follow_conversation(led, a, seat, pid);
                }
                answer(led, a, &m, tmux, hands, now_ms).await
            }
        };
        if let Err(e) = done {
            tracing::warn!(
                "[adopted] {}: the ledger refused the managed act: {e}",
                a.name
            );
        }
    }
}
