//! A process that holds only what it was handed: a view of the filesystem in which the
//! directories named empty are empty, apart from the paths bound back into them, and an
//! environment holding only the variables named.
//!
//! A chat session needs this because it runs a shell as this box's user, and this box's user
//! can read every credential the box holds: the stored PAT and device token, the token written
//! into each checkout's `.mcp.json`, the `forge` CLI's account, SSH keys, `gh`'s token. A deny
//! rule or a prompt does not stop a shell that can `cat` a path, so the paths are simply not
//! there.
//!
//! A shell that holds nothing still sends whatever it can read wherever it can connect, so a
//! sandbox given an [`egress::Egress`] has a network of its own as well, and reaches only the
//! hosts its proxy was started with.
//!
//! Linux only, through bubblewrap: a mount namespace for the view, a PID namespace so no other
//! process's `/proc/<pid>/environ` or `/proc/<pid>/root` is reachable, a network namespace so no
//! connection leaves except through the egress proxy. Elsewhere, and on a Linux box where
//! bubblewrap cannot start, [`availability`] says why, so the box declares it and core refuses
//! the turn by name instead of running it unconfined.

pub mod egress;
pub mod run;

/// What marks the `gh` shim an owner-mode channel agent runs (ISS-765), so `forge-runner
/// session-gh` never runs the shim itself as the real `gh`.
pub const GH_SHIM_MARK: &str = "forge-runner owner-mode gh shim";

use std::ffi::OsString;
use std::path::{Path, PathBuf};
#[cfg(target_os = "linux")]
use std::sync::OnceLock;

/// One entry of the sandbox's filesystem, applied in order: a later entry wins over an
/// earlier one for the same path or a path beneath it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Mount {
    /// Replaced by an empty in-memory directory.
    Empty(PathBuf),
    /// The real path, read-only.
    Read(PathBuf),
    /// The real path, writable.
    Write(PathBuf),
    /// An existing file replaced by an empty one, so a reader finds nothing in it.
    Hide(PathBuf),
    /// `source`, a path of this box's, writable at `target` in place of what is there. Like
    /// bubblewrap, `target` is made where it does not exist, so a caller that must not have
    /// bubblewrap make it makes it first.
    Bind { source: PathBuf, target: PathBuf },
}

/// The ceilings every process in a sandbox runs under (REQ-30 BC-11, ADR 0012), inherited across
/// bubblewrap's exec by each command a session runs: CPU seconds per process (`SIGXCPU`, then
/// `SIGKILL`, past it), the data segment a process may grow to, and the largest file it may write.
/// Generous on purpose: they stop a runaway command from taking the box, never a real session's
/// work. Time on the wall is bounded by core's turn timeouts, and the network by [`egress`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub cpu_seconds: u64,
    pub data_bytes: u64,
    pub file_bytes: u64,
}

pub const LIMITS: Limits = Limits {
    cpu_seconds: 2 * 60 * 60,
    data_bytes: 16 * 1024 * 1024 * 1024,
    file_bytes: 4 * 1024 * 1024 * 1024,
};

impl Limits {
    /// Sets each ceiling on the calling process, soft and hard alike, so nothing inside raises it.
    #[cfg(target_os = "linux")]
    pub fn apply(&self) -> std::io::Result<()> {
        use nix::sys::resource::{setrlimit, Resource};
        for (resource, value) in [
            (Resource::RLIMIT_CPU, self.cpu_seconds),
            (Resource::RLIMIT_DATA, self.data_bytes),
            (Resource::RLIMIT_FSIZE, self.file_bytes),
        ] {
            setrlimit(resource, value, value).map_err(std::io::Error::other)?;
        }
        Ok(())
    }
}

/// What a confined process sees: everything on the box read-only, then `mounts` in order, run
/// in `cwd` with exactly `env`. With `egress`, it has no network but its proxy.
#[derive(Debug, Clone, Default)]
pub struct Sandbox {
    pub mounts: Vec<Mount>,
    pub env: Vec<(OsString, OsString)>,
    pub cwd: PathBuf,
    pub egress: Option<egress::Egress>,
}

/// The directories a sandbox empties so nothing this box keeps for its user is in view: the
/// home, the shared temp and runtime trees, wherever the XDG variables `var` reads move its
/// config, data, state or cache, and the runner config dir `FORGE_RUNNER_CONFIG_DIR` names,
/// whose `credentials.json` sits beside `config.toml`. Only existing absolute directories are
/// named, and none beneath another named one.
pub fn private_dirs(
    home: &Path,
    temp_dir: &Path,
    var: impl Fn(&str) -> Option<OsString>,
) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = vec![
        home.to_path_buf(),
        "/tmp".into(),
        "/var".into(),
        "/run".into(),
        temp_dir.to_path_buf(),
    ];
    for name in [
        "XDG_CONFIG_HOME",
        "XDG_DATA_HOME",
        "XDG_STATE_HOME",
        "XDG_CACHE_HOME",
        "XDG_RUNTIME_DIR",
        "TMPDIR",
        crate::config::CONFIG_DIR_ENV,
    ] {
        if let Some(dir) = var(name).filter(|v| !v.is_empty()) {
            out.push(PathBuf::from(dir));
        }
    }
    let mut kept: Vec<PathBuf> = Vec::new();
    for dir in out {
        let fresh = !kept.iter().any(|k| dir.starts_with(k));
        if dir.is_absolute() && dir != Path::new("/") && dir.is_dir() && fresh {
            kept.retain(|k| !k.starts_with(&dir));
            kept.push(dir);
        }
    }
    kept
}

/// Whether this box can confine a process, and if not, the reason a person can act on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Availability {
    Available,
    Unavailable(String),
}

/// Whether this box can confine a process, probed once per process.
pub fn availability() -> &'static Availability {
    #[cfg(target_os = "linux")]
    {
        static PROBED: OnceLock<Availability> = OnceLock::new();
        PROBED.get_or_init(probe)
    }
    #[cfg(not(target_os = "linux"))]
    {
        static UNAVAILABLE: std::sync::OnceLock<Availability> = std::sync::OnceLock::new();
        UNAVAILABLE.get_or_init(|| {
            Availability::Unavailable(format!(
                "a chat session is confined to its own credential only on Linux, through \
                 bubblewrap, and this box runs {}",
                std::env::consts::OS
            ))
        })
    }
}

/// Start an empty sandbox and read whether it ran.
#[cfg(target_os = "linux")]
fn probe() -> Availability {
    probe_in(std::env::var_os("PATH"))
}

/// [`probe`] looking for `bwrap` on `path`.
#[cfg(target_os = "linux")]
pub fn probe_in(path: Option<OsString>) -> Availability {
    let found = match path {
        Some(p) => which::which_in("bwrap", Some(p), "/"),
        None => Err(which::Error::CannotFindBinaryPath),
    };
    let Ok(bwrap) = found else {
        return Availability::Unavailable(
            "bubblewrap (`bwrap`) is not installed on this box; install it (`apt install \
             bubblewrap`, `dnf install bubblewrap`)"
                .to_string(),
        );
    };
    let probe = Sandbox {
        cwd: PathBuf::from("/"),
        ..Sandbox::default()
    };
    let mut args: Vec<OsString> = vec!["--unshare-net".into()];
    args.extend(probe.bwrap_args());
    args.push("true".into());
    match std::process::Command::new(&bwrap)
        .args(&args)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .stdin(std::process::Stdio::null())
        .output()
    {
        Ok(out) if out.status.success() => Availability::Available,
        Ok(out) => Availability::Unavailable(format!(
            "bubblewrap could not start a sandbox on this box ({}): {}",
            out.status,
            String::from_utf8_lossy(&out.stderr).trim()
        )),
        Err(e) => Availability::Unavailable(format!(
            "bubblewrap at {} could not be run: {e}",
            bwrap.display()
        )),
    }
}

impl Sandbox {
    /// The bubblewrap arguments up to and including `--`; the program and its arguments follow.
    ///
    /// The whole tree is bound read-only first, so nothing not named is writable. `/dev` and
    /// `/proc` are fresh, and the PID namespace makes this process tree the only one `/proc`
    /// shows. With egress the network namespace is new too, and the proxy's socket directory and
    /// the bridge binary are bound back last, so no emptied directory covers them. `--die-with-parent` ends the tree with the runner's child, and no `--new-session`,
    /// so the runner's kill of the process group still reaches every process inside.
    #[cfg(target_os = "linux")]
    pub fn bwrap_args(&self) -> Vec<OsString> {
        self.bwrap_args_in(false)
    }

    /// [`Sandbox::bwrap_args`] with the environment carried as arguments, for a caller that cannot
    /// set a child's: the inherited one cleared, then exactly [`Sandbox::env`].
    #[cfg(target_os = "linux")]
    pub fn bwrap_args_with_env(&self) -> Vec<OsString> {
        self.bwrap_args_in(true)
    }

    #[cfg(target_os = "linux")]
    fn bwrap_args_in(&self, carry_env: bool) -> Vec<OsString> {
        let mut args: Vec<OsString> = [
            "--die-with-parent",
            "--unshare-pid",
            "--unshare-ipc",
            "--ro-bind",
            "/",
            "/",
            "--dev",
            "/dev",
            "--proc",
            "/proc",
        ]
        .into_iter()
        .map(OsString::from)
        .collect();
        for mount in &self.mounts {
            let (flag, source, target) = match mount {
                Mount::Empty(p) => ("--tmpfs", None, p),
                Mount::Read(p) => ("--ro-bind", Some(p.as_os_str()), p),
                Mount::Write(p) => ("--bind", Some(p.as_os_str()), p),
                Mount::Hide(p) => ("--ro-bind", Some(std::ffi::OsStr::new("/dev/null")), p),
                Mount::Bind { source, target } => ("--bind", Some(source.as_os_str()), target),
            };
            args.push(flag.into());
            if let Some(source) = source {
                args.push(source.to_os_string());
            }
            args.push(target.as_os_str().to_os_string());
        }
        if let Some(egress) = &self.egress {
            args.insert(0, "--unshare-net".into());
            let dir = egress.socket.parent().unwrap_or(&egress.socket);
            for path in [dir, egress.bridge.as_path()] {
                args.push("--ro-bind".into());
                args.push(path.as_os_str().to_os_string());
                args.push(path.as_os_str().to_os_string());
            }
        }
        if carry_env {
            args.push("--clearenv".into());
            for (k, v) in &self.env {
                args.push("--setenv".into());
                args.push(k.clone());
                args.push(v.clone());
            }
        }
        args.push("--chdir".into());
        args.push(self.cwd.as_os_str().to_os_string());
        args.push("--".into());
        args
    }

    /// `program args` inside this sandbox, its environment exactly [`Sandbox::env`] — with
    /// egress, the proxy variables replaced by the bridge's, and the bridge running the program.
    /// Refused, naming why, where [`availability`] says this box cannot confine.
    pub fn command(
        &self,
        program: &std::ffi::OsStr,
        args: &[String],
    ) -> crate::Result<tokio::process::Command> {
        if let Availability::Unavailable(why) = availability() {
            return Err(crate::Error::Other(format!(
                "[CHAT_CONFINEMENT_UNAVAILABLE] this session must hold only its own credential, \
                 and this box cannot confine it: {why}"
            )));
        }
        #[cfg(target_os = "linux")]
        {
            let mut cmd = tokio::process::Command::new("bwrap");
            cmd.args(self.bwrap_args());
            let mut env = self.env.clone();
            match &self.egress {
                Some(egress) => {
                    let (bridge, wrapped) = egress.wrap(program, args);
                    cmd.arg(bridge).args(wrapped);
                    env.retain(|(k, _)| !egress::Egress::sets(k));
                    env.extend(egress::Egress::env());
                }
                None => {
                    cmd.arg(program).args(args);
                }
            }
            cmd.env_clear().envs(env);
            cmd.current_dir(&self.cwd);
            // SAFETY: `apply` only calls setrlimit(2), which is async-signal-safe, between fork
            // and exec; it allocates nothing and takes no lock.
            unsafe {
                cmd.pre_exec(|| LIMITS.apply());
            }
            Ok(cmd)
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (program, args);
            Err(crate::Error::Other(
                "[CHAT_CONFINEMENT_UNAVAILABLE] confinement is Linux-only".into(),
            ))
        }
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    #[test]
    fn limits_bound_cpu_data_and_file_size_and_take_effect_in_a_child() {
        let mut cmd = std::process::Command::new("sh");
        cmd.args(["-c", "ulimit -t; ulimit -f"]);
        // SAFETY: as in `Sandbox::command`, only setrlimit(2) runs between fork and exec.
        unsafe {
            std::os::unix::process::CommandExt::pre_exec(&mut cmd, || LIMITS.apply());
        }
        let out = cmd.output().expect("sh runs");
        let said = String::from_utf8_lossy(&out.stdout);
        let mut lines = said.lines();
        assert_eq!(
            lines.next(),
            Some(LIMITS.cpu_seconds.to_string().as_str()),
            "{said}"
        );
        // `ulimit -f` counts 512-byte blocks in POSIX sh
        let blocks: u64 = lines
            .next()
            .and_then(|l| l.trim().parse().ok())
            .expect("a number");
        assert!(
            blocks * 512 == LIMITS.file_bytes || blocks * 1024 == LIMITS.file_bytes,
            "{said}"
        );
    }

    #[test]
    fn mounts_are_applied_in_the_order_named_after_the_read_only_root() {
        let sandbox = Sandbox {
            mounts: vec![
                Mount::Empty("/home/u".into()),
                Mount::Write("/home/u/repo".into()),
                Mount::Hide("/home/u/repo/.mcp.json".into()),
            ],
            env: vec![],
            cwd: "/home/u/repo".into(),
            egress: None,
        };
        let args: Vec<String> = sandbox
            .bwrap_args()
            .into_iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        let root = args.iter().position(|a| a == "--ro-bind").unwrap();
        let home = args.iter().position(|a| a == "/home/u").unwrap();
        let repo = args.iter().position(|a| a == "--bind").unwrap();
        let hide = args.iter().position(|a| a == "/dev/null").unwrap();
        assert!(
            root < home && home < repo && repo < hide,
            "a later mount must come later, or the home's emptying would cover the checkout: {args:?}"
        );
        assert_eq!(args.last().map(String::as_str), Some("--"));
        assert!(
            !args.iter().any(|a| a == "--new-session"),
            "a new session would put the tree outside the process group the runner kills: {args:?}"
        );
    }

    #[test]
    fn with_egress_the_network_is_new_and_the_proxy_and_bridge_are_bound_back_last() {
        let sandbox = Sandbox {
            mounts: vec![Mount::Empty("/home/u".into())],
            env: vec![("HTTPS_PROXY".into(), "http://box-proxy:3128".into())],
            cwd: "/home/u/repo".into(),
            egress: Some(egress::Egress {
                socket: "/home/u/.config/forge-runner/egress/s1/proxy.sock".into(),
                bridge: "/home/u/.local/bin/forge-runner".into(),
            }),
        };
        let args: Vec<String> = sandbox
            .bwrap_args()
            .into_iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert!(args.iter().any(|a| a == "--unshare-net"), "{args:?}");
        let home = args.iter().position(|a| a == "/home/u").unwrap();
        let dir = args
            .iter()
            .position(|a| a == "/home/u/.config/forge-runner/egress/s1")
            .expect("the proxy's socket directory is bound into the sandbox");
        let bridge = args
            .iter()
            .position(|a| a == "/home/u/.local/bin/forge-runner")
            .expect("the bridge binary is bound into the sandbox");
        assert!(
            home < dir && home < bridge,
            "the emptied home would cover the socket and the bridge: {args:?}"
        );
    }

    #[test]
    fn a_runner_config_dir_named_outside_the_home_is_emptied_too() {
        // not under the temp dir: /tmp is emptied whole, so a dir inside it is never listed alone
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!(
            "../../target/confine-cfg-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let home = root.join("home");
        let daemon = root.join("srv/forge-runner");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&daemon).unwrap();
        let named = daemon.clone();
        let dirs = private_dirs(&home, &home, |k| {
            (k == crate::config::CONFIG_DIR_ENV).then(|| named.clone().into_os_string())
        });
        let _ = std::fs::remove_dir_all(&root);
        assert!(
            dirs.contains(&daemon),
            "the runner config dir {} (credentials.json beside config.toml) stays in a sandbox's view: {dirs:?}",
            daemon.display()
        );
    }
}
