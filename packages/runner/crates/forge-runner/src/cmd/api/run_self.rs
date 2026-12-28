//! `self` in a testing-secrets read made from a declared run's own checkout names that run.
//!
//! Core answers `GET jobs/<id>/testing-profiles/<profile>/secrets` to a job's credential with `self`,
//! and to a box's checkout credential with the id of a run a master on the box declared
//! (`packages/core/src/project-config/testing-secrets.ts:resolveTestingSecrets`). A declared run's
//! subagent shares its master's pane, so nothing in its shell says which run it is, and `self` is the
//! reading the route invites: adminhub-api's ISS-49 and ISS-85 judges (2026-10-30) sent `self` and ids
//! of their own making, and were refused `TESTING_SECRETS_NOT_A_JOB_CREDENTIAL` each time. The box
//! knows: the run is the checkout it was declared over, so `self` said from inside that checkout is
//! sent as the run's id, and the line saying so goes to stderr.
//!
//! The same reading names the run every call made from that checkout is made in (`x-forge-run`), so
//! core counts a run's reads and writes apart from its master's though one credential serves both.

use std::path::{Path, PathBuf};

use runner_core::ledger::{Ledger, Run};

const SELF_READ: &str = "jobs/self/testing-profiles/";

/// Where `path` reads testing secrets as `self`, spelled any way `api` takes it, the index in
/// `path` at which `jobs/self/` begins.
fn self_read_at(path: &str) -> Option<usize> {
    let base = path.split(['?', '#']).next().unwrap_or("");
    let bare = base.trim_start_matches('/');
    let bare = bare.strip_prefix("api/").unwrap_or(bare);
    bare.starts_with(SELF_READ).then(|| base.len() - bare.len())
}

/// The checkout `dir` stands in: the nearest directory, `dir` or above it, that holds `.git`.
fn checkout_of(dir: &Path) -> Option<PathBuf> {
    dir.ancestors()
        .find(|d| d.join(".git").exists())
        .map(Path::to_path_buf)
}

/// What becomes of a call's path.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum SelfNamed {
    /// No testing-secrets read as `self`: the path goes as written.
    Untouched,
    /// The read as the run declared over this checkout, and the line that says so.
    Run { path: String, note: String },
    /// A read as `self` no declared run here answers for: the path goes as written, and the line
    /// says why, since core's refusal of `self` under a box's credential cannot see this checkout.
    AsWritten(String),
}

/// `path` with `self` named as the open run declared over the checkout `here` stands in, read from
/// `ledger`.
pub(crate) fn name_self(
    path: &str,
    here: &Path,
    ledger: impl FnOnce() -> Result<Ledger, String>,
) -> SelfNamed {
    let Some(at) = self_read_at(path) else {
        return SelfNamed::Untouched;
    };
    let Some(tree) = checkout_of(here) else {
        return SelfNamed::AsWritten(format!(
            "note: `self` went as written: {} is in no checkout, so no run this box declared is named by it",
            here.display()
        ));
    };
    let run: Result<Option<Run>, String> =
        ledger().and_then(|led| led.open_run_at_tree(&tree).map_err(|e| e.to_string()));
    match run {
        Ok(Some(run)) => {
            let after = &path[at + "jobs/self".len()..];
            let sent = format!("{}jobs/{}{after}", &path[..at], run.run_id);
            SelfNamed::Run {
                note: format!(
                    "note: `self` is run {} here, the run this box declared over {}; sent as {sent}",
                    run.run_id,
                    tree.display()
                ),
                path: sent,
            }
        }
        Ok(None) => SelfNamed::AsWritten(format!(
            "note: `self` went as written: no open run this box declared is over {}, so `self` names only a job this credential runs",
            tree.display()
        )),
        Err(e) => SelfNamed::AsWritten(format!(
            "note: `self` went as written: this box's run ledger could not be read ({e})"
        )),
    }
}

/// The header a call names its run by (`packages/contracts/src/run-context.ts:RUN_CONTEXT_RUN_HEADER`).
pub(crate) const RUN_HEADER: &str = "x-forge-run";

/// The run a call made from `here` is made in, so core counts its reads and writes under that run
/// rather than under the box its master's credential is (ISS-1251): none where the call already names
/// one (`-H x-forge-run`), else `$FORGE_RUN` as `forge-runner run`'s brief exports it, else the open
/// run this box declared over the checkout `here` stands in. A subagent building a declared run shares
/// its master's pane, so only its checkout says which run it is; a ledger that cannot be read names
/// none, and the call goes as the box's.
///
/// The pane's own session (`seat` lead) names no run by its checkout: a run declared over the
/// master's own checkout made every call of the master's read as that run's (FB-1665).
pub(crate) fn run_of_call(
    headers: &[(String, String)],
    env_run: Option<&str>,
    seat: Option<&str>,
    here: &Path,
    ledger: impl FnOnce() -> Result<Ledger, String>,
) -> Option<String> {
    if headers
        .iter()
        .any(|(name, _)| name.eq_ignore_ascii_case(RUN_HEADER))
    {
        return None;
    }
    if let Some(run) = env_run.map(str::trim).filter(|r| !r.is_empty()) {
        return Some(run.to_string());
    }
    if seat == Some(crate::cmd::pane_seat::LEAD) {
        return None;
    }
    let tree = checkout_of(here)?;
    ledger()
        .ok()?
        .open_run_at_tree(&tree)
        .ok()?
        .map(|run| run.run_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use runner_core::ledger::NewRun;

    struct Scratch(PathBuf);
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A box with one run declared over `<root>/run`, a checkout of its own, beside a pool job's
    /// checkout nested in it at `<root>/run/nested`.
    fn box_with_a_run(name: &str) -> (Scratch, Ledger) {
        let root =
            std::env::temp_dir().join(format!("forge-api-self-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let run = root.join("run");
        std::fs::create_dir_all(run.join("src")).unwrap();
        std::fs::write(run.join(".git"), "gitdir: /elsewhere\n").unwrap();
        std::fs::create_dir_all(run.join("nested")).unwrap();
        std::fs::write(run.join("nested/.git"), "gitdir: /elsewhere2\n").unwrap();
        let mut led = Ledger::open(&root.join("ledger.sqlite")).unwrap();
        led.create_run_group(NewRun {
            run_id: "53077902-cb16-408f-904c-e0e4b762a1c9".into(),
            project_id: "e42c7e01-e30c-4a1c-9198-9eb3dccdbf49".into(),
            master_session_id: "m".into(),
            worktree_path: run.clone(),
            boot_id: "b".into(),
            issue_keys: vec!["ISS-49".into()],
            role: Some("qa".into()),
            requirements: Vec::new(),
            name: None,
            worktree_origin: runner_core::ledger::TreeOrigin::Created,
            worktree_base: None,
            tree_project: None,
        })
        .unwrap();
        (Scratch(root), led)
    }

    const READ: &str = "jobs/self/testing-profiles/stg/secrets?ref=secret://test/stg-admin";
    const AS_RUN: &str =
        "jobs/53077902-cb16-408f-904c-e0e4b762a1c9/testing-profiles/stg/secrets?ref=secret://test/stg-admin";

    /// adminhub-api ISS-49's judge, run 53077902, sent `self` from its own checkout and core was
    /// handed `self`, which names no job under a box's credential.
    #[test]
    fn self_said_in_a_declared_runs_checkout_is_sent_as_that_run() {
        let (root, _led) = box_with_a_run("named");
        for here in [root.0.join("run"), root.0.join("run/src")] {
            let got = name_self(READ, &here, || Ok(reopen(&root)));
            let SelfNamed::Run { path, note } = got else {
                panic!(
                    "`self` from {} was not named as the run: {got:?}",
                    here.display()
                );
            };
            assert_eq!(path, AS_RUN);
            assert!(
                note.contains("53077902-cb16-408f-904c-e0e4b762a1c9"),
                "{note}"
            );
        }
    }

    fn reopen(root: &Scratch) -> Ledger {
        Ledger::open(&root.0.join("ledger.sqlite")).unwrap()
    }

    #[test]
    fn every_spelling_of_the_path_keeps_its_own_prefix() {
        let (root, _led) = box_with_a_run("spell");
        for (asked, sent) in [
            (format!("/{READ}"), format!("/{AS_RUN}")),
            (format!("/api/{READ}"), format!("/api/{AS_RUN}")),
            (format!("api/{READ}"), format!("api/{AS_RUN}")),
        ] {
            let got = name_self(&asked, &root.0.join("run"), || Ok(reopen(&root)));
            assert!(
                matches!(&got, SelfNamed::Run { path, .. } if *path == sent),
                "{asked}: {got:?}"
            );
        }
    }

    /// A pool job's checkout nested in the run's is not the run's: its `self` is its own job's.
    #[test]
    fn self_in_any_other_checkout_or_an_ended_run_goes_as_written_saying_why() {
        let (root, led) = box_with_a_run("other");
        let nested = name_self(READ, &root.0.join("run/nested"), || Ok(reopen(&root)));
        assert!(
            matches!(&nested, SelfNamed::AsWritten(why) if why.contains("no open run")),
            "{nested:?}"
        );
        led.end_run("53077902-cb16-408f-904c-e0e4b762a1c9", "master", "judged")
            .unwrap();
        let ended = name_self(READ, &root.0.join("run"), || Ok(reopen(&root)));
        assert!(
            matches!(&ended, SelfNamed::AsWritten(why) if why.contains("no open run")),
            "{ended:?}"
        );
        let unread = name_self(READ, &root.0.join("run"), || Err("no such file".into()));
        assert!(
            matches!(&unread, SelfNamed::AsWritten(why) if why.contains("could not be read (no such file)")),
            "{unread:?}"
        );
    }

    /// dev.701: one box credential served forge's master and its runs, so their writes counted as
    /// one; a call from a declared run's checkout now names the run.
    #[test]
    fn a_call_from_a_declared_runs_checkout_names_that_run_unless_it_names_one_itself() {
        let (root, led) = box_with_a_run("header");
        const RUN: &str = "53077902-cb16-408f-904c-e0e4b762a1c9";
        let here = root.0.join("run/src");
        let named = |headers: &[(String, String)], env: Option<&str>, at: &Path| {
            run_of_call(headers, env, None, at, || Ok(reopen(&root)))
        };
        assert_eq!(named(&[], None, &here).as_deref(), Some(RUN));
        assert_eq!(named(&[], Some(" r-env "), &here).as_deref(), Some("r-env"));
        let own = [("X-Forge-Run".to_string(), "r-own".to_string())];
        assert_eq!(named(&own, Some("r-env"), &here), None);
        // the master's checkout, a pool job's nested in the run's, and no checkout at all name none
        assert_eq!(named(&[], None, &root.0.join("run/nested")), None);
        assert_eq!(named(&[], None, &root.0), None);
        assert_eq!(
            run_of_call(&[], None, None, &here, || Err("gone".into())),
            None
        );
        led.end_run(RUN, "master", "landed").unwrap();
        assert_eq!(named(&[], None, &here), None);
    }

    /// FB-1665 part 2: adminhub-fe's master declared a run over its own checkout, and its pane's
    /// calls named that run, so core refused it its own doors; the lead's seat names none, and a
    /// subagent's call there still names the run.
    #[test]
    fn the_pane_s_lead_names_no_run_by_its_checkout_and_a_subagent_still_does() {
        let (root, _led) = box_with_a_run("lead");
        const RUN: &str = "53077902-cb16-408f-904c-e0e4b762a1c9";
        let here = root.0.join("run");
        let named = |env: Option<&str>, seat: Option<&str>| {
            run_of_call(&[], env, seat, &here, || Ok(reopen(&root)))
        };
        assert_eq!(named(None, Some("lead")), None);
        assert_eq!(named(None, Some("subagent")).as_deref(), Some(RUN));
        assert_eq!(named(None, None).as_deref(), Some(RUN));
        assert_eq!(named(Some("r-env"), Some("lead")).as_deref(), Some("r-env"));
    }

    #[test]
    fn a_path_that_is_no_testing_secrets_read_as_self_is_untouched() {
        let (root, _led) = box_with_a_run("untouched");
        for path in [
            AS_RUN,
            "jobs/self/events",
            "issues/self/testing-profiles/stg/secrets",
            "projects/p/testing-profiles",
        ] {
            assert_eq!(
                name_self(path, &root.0.join("run"), || Ok(reopen(&root))),
                SelfNamed::Untouched,
                "{path}"
            );
        }
    }
}
