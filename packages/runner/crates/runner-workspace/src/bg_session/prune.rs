//! Taking a resident's ended sessions off Claude Code's background list (ISS-2382).
//!
//! `claude stop` keeps a session listed (`blocked`, `stopped`, `done`), and every placement starts
//! or continues one more, so a box that stops and re-places its residents grows the list without
//! end: 1075 entries on sid-xeon-1, 1054 of them stopped. `claude rm <id>` takes an entry off the
//! list and keeps its conversation (`claude --resume` still finds it), so a successor that resumes
//! the conversation by its session id is unaffected (measured on 2.1.354, `claude rm --help`).
//!
//! The rule, for masters ([`super::resident`]) and room agents ([`super::room`]) alike:
//! - a session this box stopped is removed once the roster reads no process running it;
//! - placing a resident removes every entry of its name no process runs, but the conversation it
//!   resumes, so a box with leftovers holds one entry per resident name after one placement;
//! - a removal Claude Code refuses (an unsafe worktree, unpushed commits) is said by name once in
//!   the journal and never tried again by this runner.

use std::collections::HashSet;
use std::future::Future;
use std::sync::{LazyLock, Mutex, PoisonError};

use super::roster::BgSession;

/// The conversations whose removal Claude Code refused, never asked again by this process.
static REFUSED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

/// What one pass of removals did.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Removal {
    /// The short ids taken off the list.
    pub removed: Vec<String>,
    /// Each refusal, as the journal says it.
    pub refused: Vec<String>,
}

/// The entries named `name` in `roster` that no process runs, but the conversation `keep`'s:
/// what placing the resident `name` takes off the list.
pub fn stale<'a>(roster: &'a [BgSession], name: &str, keep: Option<&str>) -> Vec<&'a BgSession> {
    roster
        .iter()
        .filter(|s| s.is_background() && !s.is_live() && s.name.as_deref() == Some(name))
        .filter(|s| keep != Some(s.session_id.as_str()))
        .collect()
}

/// The entries of `stopped` (short ids this box just stopped) that `roster` lists with no process
/// running them: a stop that has not ended its process yet is left listed.
pub fn ended<'a>(roster: &'a [BgSession], stopped: &[String]) -> Vec<&'a BgSession> {
    roster
        .iter()
        .filter(|s| !s.is_live() && s.id.as_ref().is_some_and(|id| stopped.contains(id)))
        .collect()
}

/// Take each of `entries` off the list with `rm` (`claude rm <id>`). A refusal is said once in
/// the journal by its code, the session and what Claude Code printed, and that conversation is
/// never asked again by this process; an entry with no short id cannot be removed and is skipped.
pub async fn remove<M, Fut>(entries: &[&BgSession], rm: M) -> Removal
where
    M: Fn(String) -> Fut,
    Fut: Future<Output = Result<(), String>>,
{
    let mut done = Removal::default();
    for s in entries {
        let Some(id) = s.id.clone() else { continue };
        if refused_before(&s.session_id) {
            continue;
        }
        match rm(id.clone()).await {
            Ok(()) => done.removed.push(id),
            Err(why) => {
                REFUSED
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .insert(s.session_id.clone());
                let line = format!(
                    "[BG_RM_REFUSED] Claude Code would not take {}'s ended session {id} \
                     (conversation {}) off its background list: {why}. It stays listed, and this \
                     runner does not ask again until it restarts",
                    s.name.as_deref().unwrap_or("an unnamed session"),
                    s.session_id
                );
                tracing::warn!("{line}");
                done.refused.push(line);
            }
        }
    }
    done
}

fn refused_before(session_id: &str) -> bool {
    REFUSED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .contains(session_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, sid: &str, name: &str, pid: Option<u32>) -> BgSession {
        BgSession {
            id: Some(id.into()),
            session_id: sid.into(),
            cwd: None,
            kind: Some("background".into()),
            name: Some(name.into()),
            pid,
            status: None,
            state: Some("blocked".into()),
            waiting_for: None,
            started_at: None,
        }
    }

    #[test]
    fn placement_takes_every_ended_entry_of_the_name_but_the_one_it_resumes() {
        let roster = vec![
            entry("a1", "prune-s1", "forge-master-p", None),
            entry("a2", "prune-s2", "forge-master-p", None),
            entry("a3", "prune-s3", "forge-master-p", Some(7)),
            entry("a4", "prune-s4", "forge-master-q", None),
            BgSession {
                kind: Some("interactive".into()),
                ..entry("a5", "prune-s5", "forge-master-p", None)
            },
        ];
        let ids = |v: Vec<&BgSession>| v.iter().filter_map(|s| s.id.clone()).collect::<Vec<_>>();
        assert_eq!(ids(stale(&roster, "forge-master-p", None)), ["a1", "a2"]);
        assert_eq!(
            ids(stale(&roster, "forge-master-p", Some("prune-s2"))),
            ["a1"]
        );
        assert_eq!(
            ids(ended(&roster, &["a1".into(), "a3".into()])),
            ["a1"],
            "a stopped session whose process still runs is not removed"
        );
    }

    #[tokio::test]
    async fn a_refused_removal_is_said_once_and_never_asked_again() {
        let e = entry("r1", "prune-refused-1", "forge-chat-x", None);
        let asked = std::sync::atomic::AtomicU32::new(0);
        let rm = |_id: String| {
            asked.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async { Err("it has unpushed commits: --discard-unpushed abc@wt1".to_string()) }
        };
        let first = remove(&[&e], &rm).await;
        assert!(first.removed.is_empty());
        assert_eq!(first.refused.len(), 1);
        assert!(first.refused[0].starts_with("[BG_RM_REFUSED]"), "{first:?}");
        assert!(first.refused[0].contains("unpushed commits"), "{first:?}");
        let again = remove(&[&e], &rm).await;
        assert_eq!(again, Removal::default());
        assert_eq!(asked.load(std::sync::atomic::Ordering::SeqCst), 1);
    }
}
