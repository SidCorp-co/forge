//! Watches a Claude Code session this box did not start. Watch only: its pane is never created,
//! restarted, ended or typed into, and a pane that exits reads gone and stays gone.

use std::collections::BTreeSet;
use std::time::Duration;

use runner_core::agent_activity::{self, Activities, Activity, Doing, Event, Report};
use runner_core::ledger::{AdoptRefusal, Adopted, Ledger, NewAdoption};
use runner_platform::error::Result;
use runner_transport::adopted::{self as adopted_api, AdoptedReport, Dialog};
use runner_transport::CoreClient;
use runner_workspace::adopted_pane::{self, PaneRead, Tmux};
use runner_workspace::adopted_transcript::Seat;
use runner_workspace::bg_session::prompt;
use runner_workspace::composer::{self, Composer, Standing};
use runner_workspace::terminal::{CHAT_PREFIX, JOB_PREFIX, MASTER_PREFIX};

use crate::control::{AdoptedPane, HookNames};
use crate::master::{dialog_of, PaneSaid};

pub const EVERY: Duration = Duration::from_secs(15);

/// Resent while unchanged, so core's last activity stays current while nothing else moves.
pub const RESEND_EVERY_MS: i64 = 60_000;

/// core's `MASTER_DIALOG_TEXT_MAX`.
const DIALOG_CHARS: usize = 400;

pub fn activity_key(name: &str) -> String {
    format!("adopted:{name}")
}

#[derive(Debug, Clone)]
pub struct AdoptRequest<'a> {
    pub socket: &'a str,
    pub target: &'a str,
    pub name: &'a str,
    pub role: &'a str,
}

fn invalid(req: &AdoptRequest<'_>) -> Option<String> {
    let name_ok = (1..=64).contains(&req.name.chars().count())
        && req
            .name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if !name_ok {
        return Some(format!(
            "`--name {}` is a display name of 1 to 64 letters, digits, `-`, `_` or `.`",
            req.name
        ));
    }
    if req.role.trim().is_empty() || req.role.chars().count() > 64 {
        return Some(
            "`--role` names what the session is for (e.g. ops, dispatcher), at most 64 characters"
                .into(),
        );
    }
    if req.socket.trim().is_empty() {
        return Some(
            "`--socket` names the tmux socket the session runs on (`tmux -L <socket>`)".into(),
        );
    }
    if req.target.trim().is_empty() {
        return Some("`--target` names the tmux session, or `session:window.pane`".into());
    }
    None
}

fn placed_by_this_box(session: &str) -> bool {
    [MASTER_PREFIX, JOB_PREFIX, CHAT_PREFIX]
        .iter()
        .any(|p| session == *p || session.starts_with(&format!("{p}-")))
}

pub async fn adopt(
    led: &mut Ledger,
    tmux: &impl Tmux,
    req: &AdoptRequest<'_>,
) -> Result<std::result::Result<Adopted, AdoptRefusal>> {
    if let Some(why) = invalid(req) {
        return Ok(Err(AdoptRefusal::Invalid(why)));
    }
    let seen = match adopted_pane::resolve(tmux, req.socket, req.target).await {
        Ok(seen) => seen,
        Err(refusal) => return Ok(Err(refusal)),
    };
    if placed_by_this_box(&seen.session) {
        return Ok(Err(AdoptRefusal::PaneIsMaster {
            session: seen.session,
        }));
    }
    led.adopt(&NewAdoption {
        name: req.name.to_string(),
        socket: req.socket.to_string(),
        target: req.target.to_string(),
        socket_path: seen.socket_path,
        pane_id: seen.pane_id,
        pane_pid: seen.pane_pid,
        session: seen.session,
        folder: seen.folder,
        role: req.role.trim().to_string(),
    })
}

pub fn record_event(
    led: &Ledger,
    activity: &Activities,
    pane: &AdoptedPane,
    event: &str,
    names: &HookNames,
    ancestry: Option<&BTreeSet<u32>>,
) -> Result<std::result::Result<(String, Doing), AdoptRefusal>> {
    let Some(parsed) = Event::from_wire(event) else {
        return Ok(Err(AdoptRefusal::Invalid(format!(
            "unknown_event: {event}"
        ))));
    };
    let Some(row) = led.adopted_on_pane(&pane.socket_path, &pane.pane_id)? else {
        return Ok(Err(AdoptRefusal::EventNotAdopted {
            socket: pane.socket_path.clone(),
            pane: pane.pane_id.clone(),
        }));
    };
    if let (Some(pid), Some(chain)) = (row.pane_pid, ancestry) {
        if !chain.contains(&pid) {
            return Ok(Err(AdoptRefusal::EventNotFromPane {
                name: row.name,
                pane: pane.pane_id.clone(),
            }));
        }
    }
    let after = activity.record(
        &activity_key(&row.name),
        Report {
            event: parsed,
            at: agent_activity::now_ms(),
            subject: names.agent_id.as_deref(),
            conversation: names.conversation_id.as_deref(),
            transcript: names.transcript_path.as_deref(),
        },
    );
    Ok(Ok((row.name, after.doing())))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Health {
    Alive,
    WaitingPrompt,
    Stuck {
        dialog: String,
        source: &'static str,
    },
    Gone(String),
}

impl Health {
    pub fn wire(&self) -> &'static str {
        match self {
            Health::Alive => "alive",
            Health::WaitingPrompt => "waiting_prompt",
            Health::Stuck { .. } => "stuck",
            Health::Gone(_) => "gone",
        }
    }
}

pub fn dialog_on_screen(screen: &str) -> Option<String> {
    let said = match composer::standing(screen) {
        Standing::Nothing => return None,
        Standing::Permission(p) => {
            let head = p
                .head
                .iter()
                .take(2)
                .cloned()
                .collect::<Vec<_>>()
                .join(": ");
            format!("permission prompt ({head}): {}", p.question)
        }
        Standing::UsageLimit { reset, .. } => match reset {
            Some(at) => format!("usage-limit list (resets {at})"),
            None => "usage-limit list".to_string(),
        },
        Standing::Other { highlighted, .. } => {
            let text = prompt::dialog_text(screen);
            if crate::prompt_watch::account_dialog(&text) {
                format!(
                    "account switch: {}",
                    text.lines().next().unwrap_or_default()
                )
            } else {
                format!("a choice list (highlighted: {highlighted})")
            }
        }
    };
    Some(composer::excerpt(&said, DIALOG_CHARS))
}

/// The hooks name a dialog only where the screen could not be read, so a closed one clears on the
/// next look.
pub fn health(read: &PaneRead, hooks: Option<&Activity>) -> Health {
    let screen = match read {
        PaneRead::Gone(why) => return Health::Gone(why.clone()),
        PaneRead::Seen { screen, .. } => Some(screen.as_str()),
        PaneRead::Unread(_) => None,
    };
    let said = match screen {
        Some(s) => dialog_on_screen(s).map_or(PaneSaid::Clear, PaneSaid::Dialog),
        None => PaneSaid::Unread,
    };
    if let Some((dialog, source)) = dialog_of(said, hooks) {
        return Health::Stuck { dialog, source };
    }
    if let Some(s) = screen {
        if composer::turn_running(s) {
            return Health::Alive;
        }
        if matches!(composer::read(s), Composer::Empty | Composer::Holds(_)) {
            return Health::WaitingPrompt;
        }
    }
    match hooks.map(Activity::doing) {
        Some(Doing::Idle) => Health::WaitingPrompt,
        _ => Health::Alive,
    }
}

/// `written_ms` is when the session last wrote its transcript (unix ms), where it was found.
pub fn report_of(
    a: &Adopted,
    read: Option<(&PaneRead, &Health)>,
    hooks: Option<&Activity>,
    written_ms: Option<i64>,
    now_ms: i64,
) -> AdoptedReport {
    let (state, dialog) = match read.map(|(_, h)| h) {
        None => ("released", None),
        Some(Health::Stuck { dialog, source }) => (
            "stuck",
            Some(Dialog {
                text: dialog.clone(),
                source,
            }),
        ),
        Some(h) => (h.wire(), None),
    };
    let pane = hooks.map(|h| crate::master_pass::pane_facts(h, None, now_ms));
    let written = written_ms.map(|at| u64::try_from(now_ms.saturating_sub(at)).unwrap_or(0));
    let last_activity_ago_ms = match (pane.as_ref().map(|p| p.last_event_ago_ms), written) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (a, b) => a.or(b),
    };
    AdoptedReport {
        name: a.name.clone(),
        folder: a.folder.clone(),
        role: a.role.clone(),
        socket: a.socket.clone(),
        target: a.target.clone(),
        attach_command: a.attach_command(),
        state,
        dialog,
        pane,
        last_activity_ago_ms,
    }
}

#[expect(
    async_fn_in_trait,
    reason = "a test seam implemented only inside this workspace; no caller needs its future to be Send"
)]
pub trait Core {
    async fn report(&self, sessions: &[AdoptedReport]) -> std::result::Result<(), String>;
}

impl Core for CoreClient {
    async fn report(&self, sessions: &[AdoptedReport]) -> std::result::Result<(), String> {
        adopted_api::report(self, sessions)
            .await
            .map_err(|e| e.to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Seen {
    pub name: String,
    /// `None` for a released adoption, which is told and not looked at.
    pub health: Option<Health>,
}

#[derive(Default)]
pub struct Watch {
    sent: Option<(String, i64)>,
    unheard: Option<String>,
}

fn fingerprint(reports: &[AdoptedReport]) -> String {
    reports
        .iter()
        .map(|r| {
            format!(
                "{}|{}|{}|{}",
                r.name,
                r.state,
                r.dialog.as_ref().map_or("", |d| d.text.as_str()),
                r.pane.as_ref().map_or("", |p| p.doing)
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

impl Watch {
    pub async fn pass(
        &mut self,
        led: &mut Ledger,
        tmux: &impl Tmux,
        activity: &Activities,
        seat: &Seat,
        core: &impl Core,
        now_ms: i64,
    ) -> Vec<Seen> {
        let rows = match led.adopted_sessions() {
            Ok(rows) => rows,
            Err(e) => {
                tracing::warn!("[adopted] the ledger's adoptions could not be read: {e}");
                return Vec::new();
            }
        };
        if rows.is_empty() {
            self.sent = None;
            return Vec::new();
        }
        let mut seen = Vec::new();
        let mut reports = Vec::new();
        for a in &rows {
            let hooks = activity.get(&activity_key(&a.name));
            if a.released_at.is_some() {
                reports.push(report_of(a, None, hooks.as_ref(), None, now_ms));
                seen.push(Seen {
                    name: a.name.clone(),
                    health: None,
                });
                continue;
            }
            let read = adopted_pane::read(tmux, &a.socket, &a.pane_id).await;
            let h = health(&read, hooks.as_ref());
            let written = match &read {
                PaneRead::Seen { pid: Some(pid), .. } => seat.last_written_ms(*pid),
                _ => None,
            };
            reports.push(report_of(
                a,
                Some((&read, &h)),
                hooks.as_ref(),
                written,
                now_ms,
            ));
            seen.push(Seen {
                name: a.name.clone(),
                health: Some(h),
            });
        }
        let print = fingerprint(&reports);
        let due = match &self.sent {
            Some((last, at)) => *last != print || now_ms - at >= RESEND_EVERY_MS,
            None => true,
        };
        if !due {
            return seen;
        }
        match core.report(&reports).await {
            Ok(()) => {
                self.sent = Some((print, now_ms));
                self.unheard = None;
                for a in rows.iter().filter(|a| a.released_at.is_some()) {
                    if let Some(at) = a.released_at {
                        if let Err(e) = led.forget_released(&a.name, at) {
                            tracing::warn!(
                                "[adopted] {}: core holds the release, and the ledger row could not be dropped: {e}",
                                a.name
                            );
                        }
                    }
                }
            }
            Err(e) => {
                if self.unheard.as_deref() != Some(&e) {
                    tracing::warn!(
                        "[adopted] core was not told the adopted sessions' health ({e}); sent again next look"
                    );
                    self.unheard = Some(e);
                }
            }
        }
        seen
    }
}

pub async fn run(
    client: CoreClient,
    activity: std::sync::Arc<Activities>,
    mut cancel: tokio::sync::watch::Receiver<bool>,
) {
    let client = client.bounded(crate::session_beat::CALL_BOUND);
    let mut watch = Watch::default();
    let seat = Seat::system();
    let mut ledger: Option<Ledger> = None;
    let mut tick = tokio::time::interval(EVERY);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = tick.tick() => {
                if ledger.is_none() {
                    ledger = Ledger::default_path().and_then(|p| Ledger::open(&p)).ok();
                }
                let Some(led) = ledger.as_mut() else { continue };
                watch
                    .pass(
                        led,
                        &adopted_pane::SystemTmux,
                        &activity,
                        &seat,
                        &client,
                        agent_activity::now_ms(),
                    )
                    .await;
            }
            _ = cancel.changed() => { if *cancel.borrow() { break; } }
        }
    }
}

#[cfg(test)]
mod tests;
