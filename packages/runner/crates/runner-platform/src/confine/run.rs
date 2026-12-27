//! The view a dispatched run's pane starts in (ISS-2056): its checkout, the credential it was
//! handed, the tools on its `PATH`, and what this box's owner named, with the home, `/tmp` and the
//! runtime and XDG trees empty and an environment built from a list.
//!
//! A run is a shell as the box's user, so without this it reads every key in `~/.ssh` and every
//! token another session keeps. Unlike a chat turn it keeps the box's network (it fetches
//! packages, pushes, runs a database) and writes its git directory (it commits); what it loses is
//! everything this box keeps that its grant does not name.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use super::{Availability, Mount, Sandbox};

/// The code a box that cannot confine a run answers with while its policy says confine.
pub const REFUSAL_CODE: &str = "BOX_CANNOT_CONFINE_RUN";

/// Kept under the home when they exist: a toolchain and its config, git's own config. Never the
/// SSH directory, a package registry's login, or another tool's credentials.
const READS: &[&str] = &[".rustup", ".cargo/config.toml", ".gitconfig", ".config/git"];

/// Writable under the home when they exist: caches a build reuses, none holding a credential.
const CACHES: &[&str] = &[
    ".cargo/registry",
    ".cargo/git",
    ".cache/pnpm",
    ".local/share/pnpm",
    ".npm/_cacache",
    ".cache/ms-playwright",
];

/// What a run's own `forge-runner` calls use in the runner's config directory: the read of the
/// core URL, the control socket its hooks report through (one capability token authenticates
/// each frame), the marks its gates append. `credentials.json`, `control-tokens.json`, the tmux
/// socket and the other jobs' MCP configs are not here.
const CONFIG_READS: &[&str] = &["config.toml"];
const CONFIG_WRITES: &[&str] = &[
    "control.sock",
    "gate-marks.jsonl",
    "stop-gate.jsonl",
    "dialog-answers.jsonl",
    "inflight",
    "locks",
];

const PASSED: &[&str] = &[
    "PATH",
    "HOME",
    "LANG",
    "LANGUAGE",
    "TZ",
    "TERM",
    "COLORTERM",
    "USER",
    "LOGNAME",
    "SHELL",
    "GIT_EDITOR",
    "XDG_CONFIG_HOME",
    "FORGE_RUNNER_CONFIG_DIR",
    "CARGO_HOME",
    "RUSTUP_HOME",
    "PNPM_HOME",
    "NVM_DIR",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "all_proxy",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
    "CLAUDE_CONFIG_DIR",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_MAX_OUTPUT_TOKENS",
    "MCP_TIMEOUT",
    "MCP_TOOL_TIMEOUT",
];

const PASSED_PREFIXES: &[&str] = &["LC_", "ANTHROPIC_", "CLAUDE_CODE_DISABLE_"];

/// `Err` naming why where this box cannot confine a run; the run is then refused, never started
/// bare.
pub fn require(availability: &Availability) -> Result<(), String> {
    match availability {
        Availability::Available => Ok(()),
        Availability::Unavailable(why) => Err(format!(
            "[{REFUSAL_CODE}] this box's policy confines a run to what it was handed, and this box \
             cannot confine it: {why}"
        )),
    }
}

/// The facts of this box a run's sandbox is cut from.
#[derive(Debug, Clone)]
pub struct RunView {
    pub home: PathBuf,
    pub temp_dir: PathBuf,
    pub inherited: Vec<(OsString, OsString)>,
    pub claude_bin: Option<PathBuf>,
}

impl RunView {
    pub fn current() -> crate::Result<Self> {
        let home = std::env::var_os("HOME")
            .filter(|h| !h.is_empty())
            .map(PathBuf::from)
            .ok_or_else(|| {
                crate::Error::Other(format!(
                    "[{REFUSAL_CODE}] this runner has no $HOME, so the home a run must not see \
                     cannot be named"
                ))
            })?;
        Ok(Self {
            home,
            temp_dir: std::env::temp_dir(),
            inherited: std::env::vars_os().collect(),
            claude_bin: Some(PathBuf::from(crate::process::resolve_claude_bin())),
        })
    }

    fn var(&self, name: &str) -> Option<&OsStr> {
        self.inherited
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_os_str())
            .filter(|v| !v.is_empty())
    }

    fn home_path(&self, relative: &str) -> PathBuf {
        self.home.join(relative)
    }
}

/// What core and the runner handed this one run.
pub struct RunHanded<'a> {
    pub cwd: &'a Path,
    /// The checkout's git directories, writable: a run commits.
    pub git_dirs: &'a [PathBuf],
    /// Files this run reads that sit in an emptied directory: its MCP config, its checkout
    /// credential.
    pub reads: &'a [PathBuf],
    /// `[runner] confine_runs_reads` / `confine_runs_writes`, already expanded.
    pub extra_reads: &'a [PathBuf],
    pub extra_writes: &'a [PathBuf],
    /// The environment the pane was placed with: its project, its job, its capability token.
    pub env: &'a [(String, String)],
}

fn passed(name: &OsStr) -> bool {
    name.to_str()
        .is_some_and(|n| PASSED.contains(&n) || PASSED_PREFIXES.iter().any(|p| n.starts_with(p)))
}

/// `~/x` and `~` as this box's home, a relative entry refused: an allow-list entry names a place.
pub fn expand(home: &Path, entry: &str) -> Option<PathBuf> {
    let path = match entry.strip_prefix("~/") {
        Some(rest) => home.join(rest),
        None if entry == "~" => home.to_path_buf(),
        None => PathBuf::from(entry),
    };
    (path.is_absolute() && path != Path::new("/")).then_some(path)
}

/// The executables on `path` that live in an emptied directory, to be bound back read-only. A
/// `bin` whose parent holds `lib` is a prefix (`~/.nvm/versions/node/vN`), whose scripts resolve
/// into that `lib`, so the prefix is bound; the home and `~/.local` are never one, since they hold
/// every application's data.
pub fn tool_dirs(
    path: Option<&OsStr>,
    home: &Path,
    emptied: &[PathBuf],
    claude_bin: Option<&Path>,
) -> Vec<PathBuf> {
    let under_emptied = |p: &Path| emptied.iter().any(|e| p.starts_with(e));
    let mut out: Vec<PathBuf> = Vec::new();
    if let Some(path) = path {
        for dir in std::env::split_paths(path) {
            if !dir.is_absolute() || !under_emptied(&dir) || !dir.is_dir() {
                continue;
            }
            let prefix = dir
                .parent()
                .filter(|_| dir.file_name() == Some(OsStr::new("bin")))
                .filter(|p| *p != home && *p != home.join(".local"))
                .filter(|p| p.join("lib").is_dir());
            out.push(prefix.map_or(dir.clone(), Path::to_path_buf));
        }
    }
    if let Some(real) = claude_bin.and_then(|b| b.canonicalize().ok()) {
        if let Some(dir) = real.parent().filter(|d| under_emptied(d)) {
            out.push(dir.to_path_buf());
        }
    }
    out.sort();
    out.dedup();
    out
}

/// The run's sandbox: every emptied directory first, then what is bound back into them, so a
/// later entry is never covered by an earlier emptying.
pub fn run_sandbox(view: &RunView, handed: &RunHanded<'_>) -> Sandbox {
    let emptied = super::private_dirs(&view.home, &view.temp_dir, |name| {
        view.var(name).map(OsStr::to_os_string)
    });
    let mut mounts: Vec<Mount> = emptied.iter().cloned().map(Mount::Empty).collect();
    let path = handed
        .env
        .iter()
        .find(|(k, _)| k == "PATH")
        .map(|(_, v)| OsString::from(v));
    let path = path.as_deref().or_else(|| view.var("PATH"));
    for dir in tool_dirs(path, &view.home, &emptied, view.claude_bin.as_deref()) {
        mounts.push(Mount::Read(dir));
    }
    let present = |p: &PathBuf| p.exists();
    for rel in READS {
        let p = view.home_path(rel);
        if present(&p) {
            mounts.push(Mount::Read(p));
        }
    }
    let config_dir = view
        .var(crate::config::CONFIG_DIR_ENV)
        .map(PathBuf::from)
        .or_else(|| crate::config::base_dir().ok());
    if let Some(dir) = &config_dir {
        for name in CONFIG_READS {
            let p = dir.join(name);
            if present(&p) {
                mounts.push(Mount::Read(p));
            }
        }
    }
    for p in handed.reads.iter().chain(handed.extra_reads) {
        if present(p) {
            mounts.push(Mount::Read(p.clone()));
        }
    }
    let claude_dir = view
        .var("CLAUDE_CONFIG_DIR")
        .map_or_else(|| view.home_path(".claude"), PathBuf::from);
    let mut writes = vec![claude_dir];
    if view.var("CLAUDE_CONFIG_DIR").is_none() {
        writes.push(view.home_path(".claude.json"));
    }
    writes.extend(CACHES.iter().map(|rel| view.home_path(rel)));
    if let Some(dir) = &config_dir {
        writes.extend(CONFIG_WRITES.iter().map(|name| dir.join(name)));
    }
    writes.extend(handed.extra_writes.iter().cloned());
    for p in writes.into_iter().filter(present) {
        mounts.push(Mount::Write(p));
    }
    // after the config dir is bound back, so its channel tokens stay out of it
    mounts.extend(channel_state(view).map(Mount::Empty));
    mounts.push(Mount::Write(handed.cwd.to_path_buf()));
    for dir in handed.git_dirs.iter().filter(|d| present(d)) {
        mounts.push(Mount::Write(dir.clone()));
    }

    let mut env: Vec<(OsString, OsString)> = view
        .inherited
        .iter()
        .filter(|(k, _)| passed(k))
        .cloned()
        .collect();
    for (k, v) in handed.env {
        env.retain(|(have, _)| have != OsStr::new(k));
        env.push((k.into(), v.into()));
    }
    env.retain(|(k, _)| k != "HOME");
    env.push(("HOME".into(), view.home.clone().into_os_string()));
    env.push(("GIT_TERMINAL_PROMPT".into(), "0".into()));
    env.push(("DISABLE_AUTOUPDATER".into(), "1".into()));
    Sandbox {
        mounts,
        env,
        cwd: handed.cwd.to_path_buf(),
        egress: None,
    }
}

/// The box user's chat channel state under the Claude config dir: each directory holds one bot's
/// token, so no placed session other than that channel's own has a reason to read it (ISS-2095).
pub fn channel_state(view: &RunView) -> Option<PathBuf> {
    let claude_dir = view
        .var("CLAUDE_CONFIG_DIR")
        .map_or_else(|| view.home_path(".claude"), PathBuf::from);
    Some(claude_dir.join("channels")).filter(|p| p.is_dir())
}

/// What a run this box does not confine still `exec`s in front of the agent: the box as it is,
/// with [`channel_state`] empty. `None` where there is none to hide.
#[cfg(target_os = "linux")]
pub fn mask_prefix(view: &RunView) -> Option<Vec<String>> {
    let hidden = channel_state(view)?;
    Some(
        [
            "bwrap",
            "--dev-bind",
            "/",
            "/",
            "--tmpfs",
            &hidden.to_string_lossy(),
            "--",
        ]
        .map(String::from)
        .to_vec(),
    )
}

#[cfg(not(target_os = "linux"))]
pub fn mask_prefix(_view: &RunView) -> Option<Vec<String>> {
    None
}

/// `bwrap` and its arguments, up to and including the `--` the program follows, as a shell word
/// list: what a pane's launch line `exec`s in front of the agent.
#[cfg(target_os = "linux")]
pub fn prefix(sandbox: &Sandbox) -> Vec<String> {
    let mut words = vec!["bwrap".to_string()];
    words.extend(
        sandbox
            .bwrap_args_with_env()
            .into_iter()
            .map(|a| a.to_string_lossy().into_owned()),
    );
    words
}

#[cfg(not(target_os = "linux"))]
pub fn prefix(_: &Sandbox) -> Vec<String> {
    Vec::new()
}

/// The checkout's git directories, read with the runner's own view.
pub async fn git_dirs(repo: &Path) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    for arg in ["--absolute-git-dir", "--git-common-dir"] {
        if let Some(line) =
            crate::git::git_line(repo, &["rev-parse", "--path-format=absolute", arg]).await
        {
            let dir = PathBuf::from(line);
            if !dirs.contains(&dir) {
                dirs.push(dir);
            }
        }
    }
    dirs
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::process::Command;

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(tag: &str) -> Self {
            let root = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!(
                "../../target/run-confine-{tag}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&root).unwrap();
            Self(root.canonicalize().unwrap())
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    const KEY: &str = "PLANTED-PRIVATE-KEY";

    /// A fake box: a home holding another agent's key, a checkout, a tool on `PATH`.
    fn fake_box(s: &Scratch) -> (RunView, PathBuf, Vec<(String, String)>) {
        let home = s.0.join("home");
        std::fs::create_dir_all(home.join(".ssh")).unwrap();
        std::fs::write(home.join(".ssh/roto_dev_ed25519"), KEY).unwrap();
        std::fs::create_dir_all(home.join("bin")).unwrap();
        let repo = home.join("work/repo");
        std::fs::create_dir_all(&repo).unwrap();
        let view = RunView {
            home: home.clone(),
            temp_dir: s.0.join("tmp"),
            inherited: vec![
                ("PATH".into(), "/usr/bin:/bin".into()),
                ("SSH_AUTH_SOCK".into(), "/run/user/1000/agent.sock".into()),
                ("FORGE_PAT".into(), "forge_pat_secret".into()),
            ],
            claude_bin: None,
        };
        let env = vec![("FORGE_PROJECT_SLUG".to_string(), "forge".to_string())];
        (view, repo, env)
    }

    fn run_in(sandbox: Option<&Sandbox>, view: &RunView, script: &str) -> (bool, String) {
        let mut cmd = match sandbox {
            Some(sb) => {
                let words = prefix(sb);
                let mut c = Command::new(&words[0]);
                c.args(&words[1..]);
                c.args(["sh", "-c", script]);
                c
            }
            None => {
                let mut c = Command::new("sh");
                c.args(["-c", script]);
                c.env("FORGE_PAT", "forge_pat_secret");
                c
            }
        };
        let out = cmd.env("HOME", &view.home).output().expect("runs");
        (
            out.status.success(),
            String::from_utf8_lossy(&out.stdout).into_owned(),
        )
    }

    fn sandbox_for(view: &RunView, repo: &Path, env: &[(String, String)]) -> Sandbox {
        run_sandbox(
            view,
            &RunHanded {
                cwd: repo,
                git_dirs: &[],
                reads: &[],
                extra_reads: &[],
                extra_writes: &[],
                env,
            },
        )
    }

    fn can_confine() -> bool {
        matches!(super::super::availability(), Availability::Available)
    }

    #[test]
    fn a_run_not_confined_reads_another_agents_key_and_a_confined_one_does_not() {
        if !can_confine() {
            return;
        }
        let s = Scratch::new("key");
        let (view, repo, env) = fake_box(&s);
        let script = "cat \"$HOME/.ssh/roto_dev_ed25519\"";
        let (ok, said) = run_in(None, &view, script);
        assert!(
            ok && said == KEY,
            "the unconfined run must read the planted key: {said}"
        );
        let sb = sandbox_for(&view, &repo, &env);
        let (ok, said) = run_in(Some(&sb), &view, script);
        assert!(
            !ok && !said.contains(KEY),
            "a confined run read the key: {said}"
        );
        let (ok, said) = run_in(Some(&sb), &view, "ls -A \"$HOME\"");
        assert!(
            ok && !said.contains(".ssh"),
            "the home still lists .ssh: {said}"
        );
    }

    /// ISS-2095: another session's channel token, planted under the Claude config dir, which a
    /// run reads and writes for its own login and transcripts.
    #[test]
    fn a_placed_run_reads_no_other_sessions_channel_token() {
        if !can_confine() {
            return;
        }
        let s = Scratch::new("channel");
        let (view, repo, env) = fake_box(&s);
        let other = view.home.join(".claude/channels/rocketchat-other");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join(".env"), KEY).unwrap();
        std::fs::write(view.home.join(".claude/settings.json"), "{}").unwrap();
        let script = "cat \"$HOME/.claude/channels/rocketchat-other/.env\"";
        let (ok, said) = run_in(None, &view, script);
        assert!(
            ok && said == KEY,
            "the planted token must be readable bare: {said}"
        );

        let confined = sandbox_for(&view, &repo, &env);
        let (ok, said) = run_in(Some(&confined), &view, script);
        assert!(!ok && !said.contains(KEY), "a confined run read it: {said}");

        let mut words = mask_prefix(&view).expect("there is channel state to hide");
        words.extend(["sh", "-c"].map(String::from));
        words.push(format!(
            "{script} 2>/dev/null; cat \"$HOME/.claude/settings.json\"; echo x > \"$HOME/kept\""
        ));
        let out = Command::new(&words[0])
            .args(&words[1..])
            .env("HOME", &view.home)
            .output()
            .expect("runs");
        let said = String::from_utf8_lossy(&out.stdout);
        assert!(!said.contains(KEY), "an unconfined run read it: {said}");
        assert!(
            said.contains("{}") && view.home.join("kept").exists(),
            "the rest of the box stays: {said}"
        );
    }

    #[test]
    fn a_confined_run_holds_its_grant_and_nothing_inherited() {
        if !can_confine() {
            return;
        }
        let s = Scratch::new("env");
        let (view, repo, env) = fake_box(&s);
        let sb = sandbox_for(&view, &repo, &env);
        let (ok, said) = run_in(
            Some(&sb),
            &view,
            "echo \"slug=$FORGE_PROJECT_SLUG pat=${FORGE_PAT-unset} sock=${SSH_AUTH_SOCK-unset}\"",
        );
        assert!(ok, "{said}");
        assert_eq!(said.trim(), "slug=forge pat=unset sock=unset");
    }

    #[test]
    fn a_confined_run_writes_its_checkout_and_keeps_the_network_namespace() {
        if !can_confine() {
            return;
        }
        let s = Scratch::new("write");
        let (view, repo, env) = fake_box(&s);
        let sb = sandbox_for(&view, &repo, &env);
        let (ok, said) = run_in(
            Some(&sb),
            &view,
            "echo built > \"$PWD/out.txt\" && cat out.txt && echo x > \"$HOME/escaped\"",
        );
        assert!(ok && said.trim() == "built", "{said}");
        assert!(
            !view.home.join("escaped").exists(),
            "a write to the emptied home reached the box"
        );
        assert_eq!(
            std::fs::read_to_string(repo.join("out.txt"))
                .unwrap()
                .trim(),
            "built"
        );
        assert!(!sb
            .bwrap_args_with_env()
            .iter()
            .any(|a| a == "--unshare-net"));
    }

    #[test]
    fn a_box_without_bubblewrap_refuses_a_run_by_name() {
        let none = super::super::probe_in(Some("/nonexistent-dir".into()));
        let Availability::Unavailable(why) = &none else {
            panic!("a PATH with no bwrap probed as available");
        };
        assert!(why.contains("bubblewrap"), "{why}");
        let refusal = require(&none).unwrap_err();
        assert!(refusal.starts_with("[BOX_CANNOT_CONFINE_RUN]"), "{refusal}");
        assert!(refusal.contains(why.as_str()), "{refusal}");
        assert!(require(&Availability::Available).is_ok());
    }

    #[test]
    fn an_allow_list_entry_names_an_absolute_place() {
        let home = Path::new("/home/u");
        assert_eq!(
            expand(home, "~/.cache/x"),
            Some(PathBuf::from("/home/u/.cache/x"))
        );
        assert_eq!(
            expand(home, "/srv/store"),
            Some(PathBuf::from("/srv/store"))
        );
        assert_eq!(expand(home, "store"), None);
        assert_eq!(expand(home, "/"), None);
    }

    #[test]
    fn the_runner_credentials_are_never_in_the_config_dir_allow_list() {
        for secret in ["credentials.json", "control-tokens.json", "tmux.sock"] {
            assert!(
                !CONFIG_READS.contains(&secret) && !CONFIG_WRITES.contains(&secret),
                "{secret}"
            );
        }
        assert!(READS.iter().all(|r| !r.contains(".ssh")));
    }
}
