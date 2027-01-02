//! Who a frame comes from and what it may declare: the holder its capability was minted for, the
//! session it acts under, and the project it is the master of (ISS-1050, ISS-1316).

use super::Control;
use crate::session_tokens::Holder;

/// Who a frame's token was minted for, and the session the frame acts under.
///
/// A capability carrying its record acts under the session this daemon holds
/// for the record's project where this daemon's master pane for that project
/// is the record's pane: core can replace the row a pane was placed under, and
/// the daemon then holds the new one, which is the session every run, close and
/// choice on this box is keyed by (ISS-1316). The record itself is never
/// rewritten — what moves is which session this daemon serves the pane under.
/// Anywhere else, and for a capability minted before the record, the frame acts
/// under the session the capability names.
///
/// A token that resolves to no one is refused with its cause, the map absent
/// that entry or the map unreadable, and the way back (ISS-1306). It is never
/// a bare `unknown_token`.
pub(super) fn caller_of(
    ctl: &Control,
    token: &str,
) -> Result<(Holder, String), crate::session_tokens::Unresolved> {
    let holder = ctl.tokens.resolve(token).map_err(|why| match why {
        crate::session_tokens::Unresolved::Replaced { retired, .. } => {
            let serving = ctl.masters.live_for_project(&retired.project);
            crate::session_tokens::Unresolved::Replaced { retired, serving }
        }
        other => other,
    })?;
    let session = acting_session(&ctl.masters, &holder);
    Ok((holder, session))
}

pub(crate) fn acting_session(masters: &crate::master::Masters, holder: &Holder) -> String {
    match holder {
        Holder::Minted(m) => match masters.live_for_project(&m.project) {
            Some((session, pane)) if pane == m.pane => session,
            _ => m.session.clone(),
        },
        Holder::Legacy { session } => session.clone(),
    }
}

/// Whether `named` is the project a record was minted for, by the id or by the
/// slug the record carries — `--project` is what an operator types, and both
/// name one project (a slug compared against an id refused a pane minted for
/// that very project).
fn names_minted_project(m: &crate::session_tokens::Minted, named: &str) -> bool {
    m.project == named || m.slug.as_deref() == Some(named)
}

/// Which project a declaring caller is the master for, or why it is none.
///
/// A record bounds it by itself: the project it was minted for, and only while
/// this daemon's master pane for that project is the pane it was minted for, so
/// a capability handed to a job pane of the same project declares nothing. The
/// declared project is compared against the record and never read off the
/// frame (ISS-1050 criterion 7, re-established here by ISS-1316). With no master
/// placed, the tmux pane a waiting cutover holds is that pane
/// ([`waiting_declares`]). A capability minted before the record keeps the bound
/// it always had.
pub(super) fn declaring_project(
    masters: &crate::master::Masters,
    holder: &Holder,
    project_id: &str,
    session_id: &str,
) -> Result<String, String> {
    match holder {
        Holder::Minted(m) => {
            if !names_minted_project(m, project_id) {
                let known = m
                    .slug
                    .as_deref()
                    .map_or_else(|| m.project.clone(), |s| format!("{s} ({})", m.project));
                return Err(format!(
                    "this pane's capability was minted for pane {} as the master for {known}, and cannot declare a run for {project_id} — `--project` takes this project's id or its slug and no other. Nothing was recorded",
                    m.pane
                ));
            }
            match masters.live_for_project(&m.project) {
                Some((_, pane)) if pane == m.pane => Ok(m.project.clone()),
                Some((_, pane)) => Err(format!(
                    "this box's master for {} is pane {pane}, and your capability was minted for pane {} — only the project's master pane declares its runs. Nothing was recorded",
                    m.project, m.pane
                )),
                None => waiting_declares(masters, m),
            }
        }
        Holder::Legacy { .. } => masters
            .project_for_session(session_id)
            .ok_or_else(|| masters.why_unplaced(project_id)),
    }
}

/// Whether a pane minted for its project's master declares while no master is
/// placed, which it does only as the tmux pane its cutover waits on (ISS-1316).
///
/// ISS-1304 keeps a busy tmux master where it is until a sweep reads it idle,
/// and the box places none meanwhile. That pane is the only session working for
/// its project, so it declares, dispatches and closes its runs under the session
/// it was placed with. The cutover's resume then carries them to the background
/// session with the conversation. Any other pane is refused, with what holds
/// the master and how it gets through.
fn waiting_declares(
    masters: &crate::master::Masters,
    m: &crate::session_tokens::Minted,
) -> Result<String, String> {
    let Some((detail, pane)) = masters.cutover_waits(&m.project) else {
        return Err(masters.why_unplaced(&m.project));
    };
    match pane {
        Some(pane) if pane == m.pane => Ok(m.project.clone()),
        Some(pane) => Err(format!(
            "this box's master for {} waits in tmux pane {pane} for its move to a background session: {detail}. Pane {pane} declares, dispatches and closes this project's runs until it moves, and this capability was minted for pane {}, which is not it. Declare from {pane}. Nothing was recorded",
            m.project, m.pane
        )),
        None => Err(format!(
            "this box places no master for {} while another process holds its conversation: {detail}. A capability minted for pane {} declares nothing until then. The way through is to end that process, or let it end, and the next sweep resumes the conversation as this project's master. Nothing was recorded",
            m.project, m.pane
        )),
    }
}
