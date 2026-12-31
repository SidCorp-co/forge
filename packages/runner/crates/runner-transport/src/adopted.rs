//! An adopted session's health, as the box tells core (ISS-2384): the sessions this box watches and
//! never started, each with what its pane shows and what its hooks last said.
//!
//! The hooks' facts ride in the master pane's own shape ([`PaneFacts`]) and a dialog in the master
//! dialog's (`text`, `source`), so core reads an adopted session's health with the words it already
//! reads a master's in.

use serde::Serialize;

use super::master::PaneFacts;
use super::{status, CoreClient, CALL_DEADLINE};
use runner_platform::error::Result;

/// The dialog an adopted session is stuck on, and where it was read: `pane` or `hooks`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Dialog {
    pub text: String,
    pub source: &'static str,
}

/// One adopted session as one report carries it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdoptedReport {
    pub name: String,
    pub folder: String,
    pub role: String,
    pub socket: String,
    pub target: String,
    pub attach_command: String,
    /// `alive`, `waiting_prompt`, `stuck`, `gone`, or `released` once `session release` let it go.
    pub state: &'static str,
    /// Set exactly where `state` is `stuck`.
    pub dialog: Option<Dialog>,
    /// What its hooks last said; `None` where none has reported since the daemon started.
    pub pane: Option<PaneFacts>,
    /// Since the newest sign of activity: a hook event or the session's transcript being written,
    /// never the pane's drawing.
    pub last_activity_ago_ms: Option<u64>,
}

/// The body `POST /api/devices/me/adopted-sessions` validates.
pub fn report_body(sessions: &[AdoptedReport]) -> serde_json::Value {
    serde_json::json!({ "sessions": sessions })
}

/// Tell core every session this box watches, released ones it has not yet heard of included.
pub async fn report(client: &CoreClient, sessions: &[AdoptedReport]) -> Result<()> {
    let req = client
        .post("/api/devices/me/adopted-sessions")
        .json(&report_body(sessions));
    status::send_within(req, "adopted-sessions", CALL_DEADLINE).await?;
    Ok(())
}
