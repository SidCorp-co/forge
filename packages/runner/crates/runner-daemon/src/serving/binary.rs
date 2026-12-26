//! Whether a master verb runs the binary the recorded daemon serves (ISS-2094 c6): another binary
//! on the same configuration wrote where that daemon never reads and answered success.

use super::*;

/// What this command is: the file it runs from, and the build compiled into it.
pub struct OwnBinary<'a> {
    pub exe: &'a Path,
    pub version: &'a str,
    pub commit: &'a str,
}

/// The refusal owed where the daemon recorded for `dir` is alive and runs another file than this
/// command, naming both and their builds; `None` where they are the same file or it cannot be told.
pub fn foreign_binary(
    dir: &Path,
    record: &Record,
    live: Liveness,
    daemon_exe: Option<&Path>,
    own: &OwnBinary<'_>,
) -> Option<String> {
    if !matches!(live, Liveness::Same | Liveness::Unverified) {
        return None;
    }
    let theirs = daemon_exe?;
    let bare = |p: &Path| runner_platform::exe::strip_deleted(p).unwrap_or_else(|| p.to_path_buf());
    let same = |a: &Path, b: &Path| {
        a == b || matches!((a.canonicalize(), b.canonicalize()), (Ok(x), Ok(y)) if x == y)
    };
    let (theirs, ours) = (bare(theirs), bare(own.exe));
    if same(&theirs, &ours) {
        return None;
    }
    Some(format!(
        "MASTER_VERB_WRONG_BINARY: this forge-runner is {} ({} {}), but the daemon serving {} is pid {} running {} ({} {}). A master verb run by another binary writes where that daemon does not read and reads panes it does not hold, so nothing was written. Run it with {}.",
        ours.display(),
        own.version,
        own.commit,
        dir.display(),
        record.pid,
        theirs.display(),
        record.version,
        record.commit,
        theirs.display(),
    ))
}

/// [`foreign_binary`] for the configuration this command resolves, read off this box.
pub fn foreign_binary_here() -> Option<String> {
    let dir = runner_platform::config::config_dir()?;
    let record = read(&dir).ok()??;
    let live = liveness(&record, &Probe::this_box());
    let daemon_exe = std::fs::read_link(format!("/proc/{}/exe", record.pid)).ok();
    let exe = std::env::current_exe().ok()?;
    foreign_binary(
        &dir,
        &record,
        live,
        daemon_exe.as_deref(),
        &OwnBinary {
            exe: &exe,
            version: runner_update::CURRENT_VERSION,
            commit: runner_update::BUILD_COMMIT,
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record() -> Record {
        Record {
            pid: 3374,
            boot_id: None,
            start_ticks: None,
            version: "0.18.0-dev.65".into(),
            commit: "7fb915bd21".into(),
            started_at_ms: 0,
            drain: None,
        }
    }

    const BETA: &str = "/home/dev/.local/bin/forge-runner";
    const DEV: &str = "/home/dev/.forge-dev-runner/bin/forge-runner";

    fn own(exe: &str) -> OwnBinary<'_> {
        OwnBinary {
            exe: Path::new(exe),
            version: "0.17.4",
            commit: "abc1234",
        }
    }

    #[test]
    fn another_binary_on_a_live_daemon_is_refused_naming_both_and_their_builds() {
        let dir = Path::new("/home/dev/.forge-dev-runner/xdg/forge-runner");
        let why = foreign_binary(
            dir,
            &record(),
            Liveness::Same,
            Some(Path::new(DEV)),
            &own(BETA),
        )
        .expect("the beta binary on the dev daemon's configuration was let through");
        for said in [
            BETA,
            DEV,
            "0.17.4",
            "0.18.0-dev.65",
            "pid 3374",
            "MASTER_VERB_WRONG_BINARY",
        ] {
            assert!(why.contains(said), "{said} missing from: {why}");
        }
    }

    #[test]
    fn the_serving_binary_passes_even_once_self_update_replaced_its_file() {
        let dir = Path::new("/x");
        let replaced = format!("{DEV} (deleted)");
        for daemon in [DEV, replaced.as_str()] {
            let got = foreign_binary(
                dir,
                &record(),
                Liveness::Same,
                Some(Path::new(daemon)),
                &own(DEV),
            );
            assert_eq!(got, None, "the serving binary was refused against {daemon}");
        }
    }

    #[test]
    fn no_live_daemon_or_an_unreadable_link_refuses_nothing() {
        let dir = Path::new("/x");
        for live in [Liveness::Gone, Liveness::Reused] {
            assert_eq!(
                foreign_binary(dir, &record(), live, Some(Path::new(DEV)), &own(BETA)),
                None
            );
        }
        assert_eq!(
            foreign_binary(dir, &record(), Liveness::Same, None, &own(BETA)),
            None
        );
    }
}
