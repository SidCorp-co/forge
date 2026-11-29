//! Which processes stand in a tree: their working directory is inside it, and
//! they started at or after a given moment.
//!
//! The stop gate asks this of a run's worktree (`runner_core::stop_gate`). A
//! subagent runs inside its master's Claude Code process, so the process tree
//! cannot say which run started what; a worktree of the run's own can, and so
//! can the run's id in a process's environment ([`RUN_VAR`]), which is all a
//! checkout the run shares with its master leaves to go on (ISS-1374). Descent
//! from the host is not required: a process backgrounded with `&` or `nohup` is
//! re-parented to init the moment its shell exits, and is exactly the one left
//! standing. What is asked is the reverse: a process with another Claude Code
//! pane among its ancestors was started by that session (ISS-1504).
//!
//! Every read is of a `/proc`-shaped tree rooted where the caller says, so a
//! test plants one. Off Linux there is no such tree and every reading answers
//! [`Reading::Unreadable`].

use std::path::{Path, PathBuf};

use crate::subagent_host::{read_cmdline, stat, StatRead};

/// `USER_HZ`: `/proc/<pid>/stat` gives a process's start in these ticks since
/// boot, and the kernel fixes it at 100 on every ABI this runner ships for
/// (x86_64, aarch64), whatever the scheduler's own tick rate.
const TICKS_PER_SEC: i64 = 100;

/// How much of a command line a reader is shown.
const COMMAND_CHARS: usize = 120;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Standing {
    pub pid: u32,
    /// Its command line, clipped to [`COMMAND_CHARS`].
    pub command: String,
    /// When it started, in seconds since the epoch.
    pub started_at: i64,
    /// The run its environment names in [`RUN_VAR`], if it names one: a
    /// process a run's shell started with the run's id exported carries it, and
    /// so does everything that process starts (ISS-1374).
    pub run: Option<String>,
    /// The Claude Code session its environment names in [`SESSION_VAR`]: every
    /// process a session starts carries its id, so one that names another
    /// session than the stopping run's was started by that session.
    pub session: Option<String>,
    /// Its parent's pid (0 where unread), and the parent's command as
    /// [`command_of`] shows it, so a reader can compare both with its own tool
    /// calls (ISS-1504).
    pub ppid: u32,
    pub parent: String,
    /// Whether an ancestor of it is a Claude Code process other than the
    /// stopping run's own: another session's pane started it, whatever its
    /// working directory (ISS-1504). A process re-parented to init has no such
    /// ancestor, so it is never read as another pane's.
    pub other_pane: bool,
}

/// The variable Claude Code sets to its session's id in every process it starts.
pub const SESSION_VAR: &str = "CLAUDE_CODE_SESSION_ID";

/// The variable a run exports its id in (`FORGE_RUN=<id>`, the brief's own
/// line), which every process it starts inherits.
pub const RUN_VAR: &str = "FORGE_RUN";

/// The value of [`RUN_VAR`] in `pid`'s environment, where it is set and readable.
fn run_of(root: &Path, pid: u32) -> Option<String> {
    env_of(root, pid, RUN_VAR)
}

/// The value of [`SESSION_VAR`] in `pid`'s environment, where it is set and readable.
fn session_of(root: &Path, pid: u32) -> Option<String> {
    env_of(root, pid, SESSION_VAR)
}

fn env_of(root: &Path, pid: u32, var: &str) -> Option<String> {
    let raw = std::fs::read(root.join(pid.to_string()).join("environ")).ok()?;
    let prefix = format!("{var}=");
    raw.split(|b| *b == 0).find_map(|kv| {
        let v = kv.strip_prefix(prefix.as_bytes())?;
        let v = String::from_utf8_lossy(v).trim().to_string();
        (!v.is_empty()).then_some(v)
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reading {
    /// The whole table was read; these stand in the tree, none where empty.
    Read(Vec<Standing>),
    /// The table could not be read, and why. Not the same as nothing standing.
    Unreadable(String),
}

/// The box's own process table, where this platform has one.
pub fn system_root() -> Option<PathBuf> {
    cfg!(target_os = "linux").then(|| PathBuf::from("/proc"))
}

/// `pid` and every process above it up to init, as the table under `root`
/// reads it: the process asking, which must never be counted as standing.
pub fn chain_at(root: &Path, pid: u32) -> Vec<u32> {
    let mut chain = vec![pid];
    let mut at = pid;
    while let StatRead::Read(s) = stat(root, at) {
        if s.ppid <= 1 || chain.contains(&s.ppid) {
            break;
        }
        chain.push(s.ppid);
        at = s.ppid;
    }
    chain
}

fn boot_secs(root: &Path) -> Option<i64> {
    std::fs::read_to_string(root.join("stat"))
        .ok()?
        .lines()
        .find_map(|l| l.strip_prefix("btime ")?.trim().parse().ok())
}

/// Whether a command line is a Claude Code process: the pane a run lives in.
fn is_claude(line: &str) -> bool {
    line.split_whitespace()
        .take(2)
        .any(|w| w.rsplit('/').next().is_some_and(|b| b == "claude"))
}

/// A word that may carry a credential: a `key=value` whose key names one, a
/// bearer or `ey...` token, or a long opaque run. Job panes carry their token
/// in argv, so such a word is never printed (ISS-1504).
fn secret_word(w: &str) -> bool {
    let lower = w.to_ascii_lowercase();
    if let Some((k, _)) = lower.split_once('=') {
        if [
            "token", "secret", "password", "passwd", "key", "auth", "bearer", "pat",
        ]
        .iter()
        .any(|n| k.contains(n))
        {
            return true;
        }
    }
    if lower.starts_with("bearer") || lower.starts_with("ey") && w.len() > 20 {
        return true;
    }
    w.len() >= 32
        && !w.contains('/')
        && !w.contains(' ')
        && w.chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.+=".contains(c))
}

/// A process's command as shown to a reader: its own words with the value of
/// a token-ish flag (`--token X`, `-H Authorization`) and any word that may
/// carry a credential left out, clipped to [`COMMAND_CHARS`].
fn command_of(root: &Path, pid: u32) -> String {
    let argv = read_cmdline(root, pid).unwrap_or_default();
    let line = if argv.is_empty() {
        std::fs::read_to_string(root.join(pid.to_string()).join("comm"))
            .unwrap_or_default()
            .trim()
            .to_string()
    } else {
        let mut out = Vec::new();
        let mut skip = false;
        for w in &argv {
            if skip {
                skip = false;
                out.push("<redacted>".to_string());
                continue;
            }
            let lw = w.to_ascii_lowercase();
            let flag_with_secret = lw.starts_with('-')
                && !lw.contains('=')
                && [
                    "token",
                    "secret",
                    "password",
                    "bearer",
                    "authorization",
                    "api-key",
                ]
                .iter()
                .any(|n| lw.contains(n));
            if flag_with_secret || lw == "-h" || lw == "--header" {
                skip = true;
                out.push(w.clone());
            } else if secret_word(w) {
                out.push("<redacted>".to_string());
            } else {
                out.push(w.clone());
            }
        }
        out.join(" ")
    };
    if line.chars().count() > COMMAND_CHARS {
        format!("{}…", line.chars().take(COMMAND_CHARS).collect::<String>())
    } else {
        line
    }
}

fn raw_command(root: &Path, pid: u32) -> String {
    read_cmdline(root, pid).unwrap_or_default().join(" ")
}

/// The live processes under `root` whose working directory is `tree` or below
/// it and which started at or after `since` (seconds since the epoch), leaving
/// out every pid in `exclude`. A process that exits while the table is read,
/// or whose directory this user may not read, is passed over: it is not one
/// this user's run can have left.
pub fn standing_in(root: &Path, tree: &Path, since: i64, exclude: &[u32]) -> Reading {
    let Some(boot) = boot_secs(root) else {
        return Reading::Unreadable(format!(
            "{} names no boot time, so no process's start can be placed",
            root.join("stat").display()
        ));
    };
    let entries = match std::fs::read_dir(root) {
        Ok(e) => e,
        Err(e) => {
            return Reading::Unreadable(format!(
                "the process table at {} could not be listed: {e}",
                root.display()
            ))
        }
    };
    let tree = std::fs::canonicalize(tree).unwrap_or_else(|_| tree.to_path_buf());
    // The stopping run's own pane: the Claude Code process above the asker.
    let own_pane = exclude
        .iter()
        .copied()
        .find(|p| is_claude(&raw_command(root, *p)));
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|n| n.parse::<u32>().ok())
        else {
            continue;
        };
        if exclude.contains(&pid) {
            continue;
        }
        let Ok(cwd) = std::fs::read_link(entry.path().join("cwd")) else {
            continue;
        };
        let cwd = cwd.to_string_lossy();
        let cwd = Path::new(cwd.strip_suffix(" (deleted)").unwrap_or(&cwd));
        if !cwd.starts_with(&tree) {
            continue;
        }
        let StatRead::Read(s) = stat(root, pid) else {
            continue;
        };
        if matches!(s.state, 'Z' | 'X') {
            continue;
        }
        let Ok(ticks) = s.start.parse::<i64>() else {
            continue;
        };
        let started_at = boot + ticks / TICKS_PER_SEC;
        if started_at < since {
            continue;
        }
        let other_pane = own_pane.is_some()
            && chain_at(root, pid)
                .iter()
                .skip(1)
                .any(|a| Some(*a) != own_pane && is_claude(&raw_command(root, *a)));
        found.push(Standing {
            pid,
            ppid: s.ppid,
            parent: if s.ppid > 0 {
                command_of(root, s.ppid)
            } else {
                String::new()
            },
            other_pane,
            command: command_of(root, pid),
            started_at,
            run: run_of(root, pid),
            session: session_of(root, pid),
        });
    }
    found.sort_by_key(|s| s.pid);
    Reading::Read(found)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    const BOOT: i64 = 1_791_000_000;

    struct Table {
        root: PathBuf,
    }

    impl Table {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!(
                "standing-{name}-{}-{}",
                std::process::id(),
                runner_seq()
            ));
            let _ = std::fs::remove_dir_all(&root);
            std::fs::create_dir_all(&root).unwrap();
            std::fs::write(root.join("stat"), format!("cpu 1 2 3\nbtime {BOOT}\n")).unwrap();
            Self { root }
        }

        /// One process: its state, parent, start (seconds after boot), cwd and command.
        fn proc(&self, pid: u32, state: char, ppid: u32, after_boot: i64, cwd: &Path, cmd: &str) {
            let dir = self.root.join(pid.to_string());
            std::fs::create_dir_all(&dir).unwrap();
            let ticks = after_boot * TICKS_PER_SEC;
            let mut fields = vec![state.to_string(), ppid.to_string()];
            fields.extend((0..17).map(|_| "0".to_string()));
            fields.push(ticks.to_string());
            std::fs::write(
                dir.join("stat"),
                format!("{pid} (x) {}\n", fields.join(" ")),
            )
            .unwrap();
            std::os::unix::fs::symlink(cwd, dir.join("cwd")).unwrap();
            std::fs::write(dir.join("cmdline"), cmd.replace(' ', "\0")).unwrap();
        }
    }

    impl Drop for Table {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    fn runner_seq() -> u64 {
        use std::sync::atomic::{AtomicU64, Ordering};
        static N: AtomicU64 = AtomicU64::new(0);
        N.fetch_add(1, Ordering::Relaxed)
    }

    fn tree(t: &Table) -> PathBuf {
        let tree = t.root.join("work").join("ISS-1");
        std::fs::create_dir_all(tree.join("sub")).unwrap();
        std::fs::canonicalize(tree).unwrap()
    }

    #[test]
    fn a_process_started_since_and_standing_in_the_tree_is_found_and_nothing_else_is() {
        let t = Table::new("found");
        let tree = tree(&t);
        let sibling = t.root.join("work").join("ISS-10");
        std::fs::create_dir_all(&sibling).unwrap();
        let since = BOOT + 500;
        t.proc(100, 'S', 1, 600, &tree, "cargo watch -x test");
        t.proc(101, 'R', 100, 601, &tree.join("sub"), "node server.js");
        t.proc(102, 'S', 1, 600, &t.root, "vim elsewhere");
        t.proc(
            103,
            'S',
            1,
            400,
            &tree,
            "bash -- a person's shell, older than the run",
        );
        t.proc(104, 'Z', 1, 600, &tree, "defunct");
        t.proc(105, 'S', 1, 600, &tree, "the hook itself");
        t.proc(
            106,
            'S',
            1,
            600,
            &sibling,
            "a sibling tree sharing the prefix",
        );
        std::fs::write(
            t.root.join("101").join("environ"),
            "PATH=/usr/bin\0FORGE_RUN=96b0c1e2\0CLAUDE_CODE_SESSION_ID=sess-9\0HOME=/h\0",
        )
        .unwrap();
        let Reading::Read(found) = standing_in(&t.root, &tree, since, &[105]) else {
            panic!("the planted table was read as unreadable");
        };
        let pids: Vec<u32> = found.iter().map(|s| s.pid).collect();
        assert_eq!(pids, vec![100, 101], "{found:?}");
        assert_eq!(found[0].command, "cargo watch -x test");
        assert_eq!(found[0].started_at, BOOT + 600);
        // ISS-1374: the run a process's environment names is read with it.
        assert_eq!(found[0].run, None);
        assert_eq!(found[1].run.as_deref(), Some("96b0c1e2"));
        // ISS-1459: so is the Claude Code session it was started in.
        assert_eq!(found[0].session, None);
        assert_eq!(found[1].session.as_deref(), Some("sess-9"));
    }

    #[test]
    fn a_process_under_another_claude_pane_is_marked_and_the_own_pane_and_orphans_are_not() {
        let t = Table::new("panes");
        let tree = tree(&t);
        let since = BOOT + 500;
        // the stopping run's pane: claude (10) > hook shell (11) > hook (12)
        t.proc(10, 'S', 1, 100, &tree, "claude --resume");
        t.proc(11, 'S', 10, 600, &tree, "bash");
        t.proc(12, 'S', 11, 601, &tree, "forge-runner hook stop");
        // its own build, under its own pane
        t.proc(13, 'S', 11, 602, &tree, "pnpm dev");
        // another session's pane and its gate in the same tree
        t.proc(20, 'S', 1, 100, &tree, "claude --resume");
        t.proc(
            21,
            'S',
            20,
            600,
            &tree,
            "bash -lc cd x && node scripts/test.mjs",
        );
        t.proc(22, 'S', 21, 601, &tree, "node scripts/test.mjs");
        // an orphan re-parented to init
        t.proc(30, 'S', 1, 603, &tree, "node server.js");
        let own = chain_at(&t.root, 12);
        let Reading::Read(found) = standing_in(&t.root, &tree, since, &own) else {
            panic!("unreadable");
        };
        let mark = |pid: u32| found.iter().find(|s| s.pid == pid).unwrap().other_pane;
        assert!(!mark(13) && !mark(30), "{found:?}");
        assert!(mark(21) && mark(22), "{found:?}");
        let p13 = found.iter().find(|s| s.pid == 13).unwrap();
        assert_eq!((p13.ppid, p13.parent.as_str()), (11, "bash"));
    }

    #[test]
    fn a_command_line_is_shown_without_what_may_be_a_credential() {
        let t = Table::new("redact");
        let tree = tree(&t);
        t.proc(
            40,
            'S',
            1,
            600,
            &tree,
            "forge-runner api --token abcdef FORGE_PAT=zzz node scripts/test.mjs \
             0123456789abcdef0123456789abcdef0123",
        );
        let c = command_of(&t.root, 40);
        assert!(
            c.contains("node scripts/test.mjs") && c.contains("--token <redacted>"),
            "{c}"
        );
        assert!(
            !c.contains("abcdef ") && !c.contains("zzz") && !c.contains("0123456789abcdef"),
            "{c}"
        );
    }

    #[test]
    fn a_table_with_no_boot_time_or_no_listing_is_unreadable_not_empty() {
        let t = Table::new("unreadable");
        let tree = tree(&t);
        std::fs::write(t.root.join("stat"), "cpu 1 2 3\n").unwrap();
        assert!(matches!(
            standing_in(&t.root, &tree, 0, &[]),
            Reading::Unreadable(why) if why.contains("boot time")
        ));
        let gone = t.root.join("no-such-proc");
        assert!(matches!(
            standing_in(&gone, &tree, 0, &[]),
            Reading::Unreadable(_)
        ));
    }

    #[test]
    fn the_chain_walks_up_to_init_and_stops_at_a_loop() {
        let t = Table::new("chain");
        let tree = tree(&t);
        t.proc(300, 'S', 200, 1, &tree, "hook");
        t.proc(200, 'S', 100, 1, &tree, "sh");
        t.proc(100, 'S', 1, 1, &tree, "claude");
        assert_eq!(chain_at(&t.root, 300), vec![300, 200, 100]);
        t.proc(400, 'S', 401, 1, &tree, "a");
        t.proc(401, 'S', 400, 1, &tree, "b");
        assert_eq!(chain_at(&t.root, 400), vec![400, 401]);
    }
}
