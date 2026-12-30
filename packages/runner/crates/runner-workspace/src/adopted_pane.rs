//! Looking at a tmux pane this box did not start, and never doing anything else to it (ISS-2384).
//!
//! An adopted session is an operator's own Claude Code session on a tmux socket of theirs. The box
//! watches it and is its owner in nothing: every call here goes through [`Tmux`], whose only verbs
//! are the two that read ([`READ_VERBS`]), and the real seam refuses any other verb before tmux is
//! run. So no path that holds an adoption can create, restart, re-place, end or type into its pane:
//! there is no write it could reach the pane with.
//!
//! [`terminal`](crate::terminal) is the box's OWN tmux server (`-S <config>/tmux.sock`), where it
//! places and ends panes; nothing here goes through it, and nothing there names another socket.

use std::time::Duration;

use runner_core::ledger::AdoptRefusal;

/// The tmux verbs an adopted pane is ever asked: what it shows, and what tmux knows of it.
pub const READ_VERBS: [&str; 2] = ["display-message", "capture-pane"];

/// What tmux answered.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer {
    pub ok: bool,
    pub stdout: String,
    pub stderr: String,
}

/// The one door to the adopted pane's tmux server.
#[expect(
    async_fn_in_trait,
    reason = "a test seam implemented only inside this workspace; no caller needs its future to be Send"
)]
pub trait Tmux {
    /// Ask the server on `socket` (a `-L` name, or a path for `-S`) one read: `args[0]` is one of
    /// [`READ_VERBS`]. `Err` where tmux could not be run at all.
    async fn ask(&self, socket: &str, args: &[&str]) -> Result<Answer, String>;
}

/// The box's tmux binary.
pub struct SystemTmux;

/// The socket flag for what the operator named: a path is `-S`, a bare name `-L`.
pub fn socket_flag(socket: &str) -> &'static str {
    if socket.contains('/') {
        "-S"
    } else {
        "-L"
    }
}

impl Tmux for SystemTmux {
    async fn ask(&self, socket: &str, args: &[&str]) -> Result<Answer, String> {
        let verb = args.first().copied().unwrap_or_default();
        if !READ_VERBS.contains(&verb) {
            return Err(format!(
                "`tmux {verb}` was refused before it ran: an adopted pane is only ever read ({})",
                READ_VERBS.join(", ")
            ));
        }
        let out = tokio::process::Command::new("tmux")
            .arg(socket_flag(socket))
            .arg(socket)
            .args(args)
            .stdin(std::process::Stdio::null())
            .output()
            .await
            .map_err(|e| format!("tmux could not be run: {e}"))?;
        Ok(Answer {
            ok: out.status.success(),
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).trim().to_string(),
        })
    }
}

/// The pane a target names, as tmux answers for it at adoption.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PaneSeen {
    pub pane_id: String,
    pub session: String,
    pub pane_pid: Option<u32>,
    pub folder: String,
    pub socket_path: String,
}

const RESOLVE_FORMAT: &str =
    "#{pane_id}\t#{session_name}\t#{pane_pid}\t#{pane_current_path}\t#{socket_path}";

/// tmux's words for a server that is not there.
fn no_server(said: &str) -> bool {
    let s = said.to_lowercase();
    s.contains("no server running")
        || s.contains("error connecting to")
        || s.contains("no such file or directory")
        || s.contains("connection refused")
}

/// tmux's words for a session, window or pane it does not hold.
fn no_target(said: &str) -> bool {
    let s = said.to_lowercase();
    s.contains("can't find") || s.contains("not found")
}

/// Which pane `target` names on `socket`, refused by name where the socket or the session is not
/// there.
pub async fn resolve(
    tmux: &impl Tmux,
    socket: &str,
    target: &str,
) -> Result<PaneSeen, AdoptRefusal> {
    let answer = tmux
        .ask(
            socket,
            &["display-message", "-p", "-t", target, RESOLVE_FORMAT],
        )
        .await
        .map_err(AdoptRefusal::Invalid)?;
    if !answer.ok {
        let said = answer.stderr;
        if no_server(&said) {
            return Err(AdoptRefusal::SocketNotFound {
                socket: socket.to_string(),
                said,
            });
        }
        if no_target(&said) {
            return Err(AdoptRefusal::SessionNotFound {
                socket: socket.to_string(),
                target: target.to_string(),
                said,
            });
        }
        return Err(AdoptRefusal::Invalid(format!(
            "tmux on `{socket}` answered `{said}` for `{target}`, which is not its wording for a \
             missing server or session"
        )));
    }
    let line = answer.stdout.lines().next().unwrap_or_default();
    let mut f = line.split('\t');
    let mut next = || f.next().map(str::trim).unwrap_or_default().to_string();
    let (pane_id, session, pid, folder, socket_path) = (next(), next(), next(), next(), next());
    if !pane_id.starts_with('%') || session.is_empty() {
        return Err(AdoptRefusal::SessionNotFound {
            socket: socket.to_string(),
            target: target.to_string(),
            said: format!("tmux answered no pane for it (`{line}`)"),
        });
    }
    Ok(PaneSeen {
        pane_id,
        session,
        pane_pid: pid.parse().ok(),
        folder,
        socket_path,
    })
}

/// What one look at an adopted pane found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PaneRead {
    /// The pane is drawn: what it shows now, and how long its window has written nothing.
    Seen {
        screen: String,
        idle: Option<Duration>,
    },
    /// The server, the pane, or the process in it is no longer there. Never respawned.
    Gone(String),
    /// tmux answered something that is neither: the pane's state is not known this look.
    Unread(String),
}

/// Look at pane `pane_id` on `socket`: is it there, and what does it show.
pub async fn read(tmux: &impl Tmux, socket: &str, pane_id: &str, now_secs: u64) -> PaneRead {
    let facts = match tmux
        .ask(
            socket,
            &[
                "display-message",
                "-p",
                "-t",
                pane_id,
                "#{pane_id}\t#{pane_dead}\t#{window_activity}",
            ],
        )
        .await
    {
        Ok(a) => a,
        Err(e) => return PaneRead::Unread(e),
    };
    if !facts.ok {
        if no_server(&facts.stderr) {
            return PaneRead::Gone(format!("no tmux server answers on `{socket}` any more"));
        }
        if no_target(&facts.stderr) {
            return PaneRead::Gone(format!(
                "tmux on `{socket}` holds no pane {pane_id} any more"
            ));
        }
        return PaneRead::Unread(facts.stderr);
    }
    let line = facts.stdout.lines().next().unwrap_or_default().to_string();
    let mut f = line.split('\t');
    let (id, dead, activity) = (f.next(), f.next(), f.next());
    // tmux answers a pane id that is gone with the current pane instead of an error on some
    // versions, so the id it answered for is checked against the one asked
    if id.map(str::trim) != Some(pane_id) {
        return PaneRead::Gone(format!(
            "tmux on `{socket}` holds no pane {pane_id} any more"
        ));
    }
    if dead.map(str::trim) == Some("1") {
        return PaneRead::Gone(format!("the process in pane {pane_id} has exited"));
    }
    let idle = activity
        .and_then(|a| a.trim().parse::<u64>().ok())
        .map(|at| Duration::from_secs(now_secs.saturating_sub(at)));
    let shown = match tmux
        .ask(socket, &["capture-pane", "-p", "-e", "-t", pane_id])
        .await
    {
        Ok(a) if a.ok => a.stdout,
        Ok(a) => return PaneRead::Unread(a.stderr),
        Err(e) => return PaneRead::Unread(e),
    };
    PaneRead::Seen {
        screen: shown,
        idle,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_system_seam_refuses_every_verb_that_is_not_a_read_before_tmux_runs() {
        for verb in [
            "send-keys",
            "kill-session",
            "kill-pane",
            "respawn-pane",
            "new-session",
            "paste-buffer",
            "kill-server",
        ] {
            let said = SystemTmux
                .ask("forge-adopt-never-a-server", &[verb, "-t", "%0"])
                .await
                .expect_err("a write verb reached tmux");
            assert!(said.contains("refused before it ran"), "{said}");
        }
    }

    #[test]
    fn a_socket_path_is_dash_s_and_a_name_dash_l() {
        assert_eq!(socket_flag("roto"), "-L");
        assert_eq!(socket_flag("/tmp/tmux-1000/roto"), "-S");
    }
}
