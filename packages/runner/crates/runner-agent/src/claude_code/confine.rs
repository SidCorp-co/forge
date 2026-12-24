//! What a confined chat session is left holding: its turn credential, the checkout it was bound
//! to, Claude Code's own install and login, and nothing else this box keeps.
//!
//! Core asks for it on a chat door's turn (`confined` on `agent:start` / `agent:send`), whose
//! own token cannot file an issue. The box's other credentials can — the token in the
//! checkout's `.mcp.json`, the PAT `forge-runner api` falls back to, the device token, the
//! `forge` CLI's account, `gh`'s token and the SSH key git pushes with — and the session's
//! shell runs as the user that owns all of them. So they are not in its view at all: the home,
//! `/tmp`, `/var` and `/run` are empty in the sandbox, the few paths a session needs are bound
//! back, and its environment is built from a list rather than inherited.
//!
//! The checkout is writable, its git directory is not: the runner's own `git fetch` runs in that
//! directory with every credential the daemon holds, so a `core.sshCommand` or a hook a chat
//! wrote there would be code the daemon runs for it.
//!
//! What it can read it cannot send anywhere it likes either: a chat answers text a stranger may
//! have written — an issue body, feedback, an attachment, a file in the checkout — and a shell
//! that obeys it could post the checkout to any host. Its network is the egress proxy's, which
//! reaches the model's endpoint, Forge core, the MCP servers it was handed and what this box's
//! `[runner] chat_egress_allow` adds, and refuses every other host by name.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use runner_platform::confine::egress::{Egress, Host, Upstream};
use runner_platform::confine::{Mount, Sandbox};
use runner_platform::error::{Error, Result};
use runner_workspace::mcp::config::NEEDS_AUTH_CACHE;

/// The facts of this box a session's sandbox is cut from: read from this process in
/// production, planted in a test.
#[derive(Debug, Clone)]
pub(crate) struct BoxView {
    pub home: PathBuf,
    /// The environment the session would otherwise have inherited.
    pub inherited: Vec<(OsString, OsString)>,
    /// `config.toml`, read by `forge-runner api` inside the session for the core URL. It holds
    /// no credential: those are in `credentials.json` beside it, which stays out of view.
    pub runner_config: Option<PathBuf>,
    /// The `claude` binary as resolved, so its install is bound back wherever it lives.
    pub claude_bin: Option<PathBuf>,
    pub temp_dir: PathBuf,
    /// This runner's own binary, which runs the egress bridge inside the sandbox.
    pub runner_exe: Option<PathBuf>,
    /// Where each session's egress socket directory is made.
    pub egress_dir: PathBuf,
    /// `[runner] chat_egress_allow` from this box's config.
    pub egress_allow: Vec<String>,
}

impl BoxView {
    pub fn current() -> Result<Self> {
        let home = dirs_home()?;
        let config = runner_platform::config::Config::load().map_err(|e| {
            Error::Other(format!(
                "[CHAT_EGRESS_CONFIG] this runner's config, which names the hosts a chat session \
                 may reach, cannot be read: {e}"
            ))
        })?;
        Ok(Self {
            home,
            inherited: std::env::vars_os().collect(),
            runner_config: runner_platform::config::Config::path().ok(),
            claude_bin: Some(PathBuf::from(runner_platform::process::resolve_claude_bin())),
            temp_dir: std::env::temp_dir(),
            runner_exe: runner_platform::exe::own().ok().map(|own| own.path),
            egress_dir: runner_platform::config::base_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("forge-runner"))
                .join("egress"),
            egress_allow: config.runner.chat_egress_allow,
        })
    }

    fn var(&self, name: &str) -> Option<&OsStr> {
        self.inherited
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_os_str())
            .filter(|v| !v.is_empty())
    }
}

fn dirs_home() -> Result<PathBuf> {
    std::env::var_os("HOME")
        .filter(|h| !h.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| {
            Error::Other(
                "[CHAT_CONFINEMENT_UNAVAILABLE] this runner has no $HOME, so the home a chat \
                 session must not see cannot be named"
                    .into(),
            )
        })
}

/// What core and the runner handed this one session.
pub(crate) struct Handed<'a> {
    pub repo: &'a Path,
    /// Its `$FORGE_PAT`, where it holds one: a resident session reads its token from
    /// `bearer_dir` through its MCP config, and its environment holds none.
    pub credential: Option<&'a str>,
    pub mcp_config: &'a Path,
    /// A resident session's bearer file directory, bound read-only.
    pub bearer_dir: Option<&'a Path>,
    pub reads: &'a [PathBuf],
    /// How the session sees `repo`: writable, read-only, or not at all. A `Build` view's `repo` is
    /// already the room's working copy, which it writes.
    pub checkout: &'a crate::CheckoutView,
    /// The followed projects' checkouts (ISS-874), each shown read-only at its own path.
    pub siblings: &'a [PathBuf],
    pub project_slug: Option<&'a str>,
    pub project_id: &'a str,
    /// The checkout's git directories, read outside the sandbox: `--absolute-git-dir` and
    /// `--git-common-dir`. Empty where the checkout is not a git repository.
    pub git_dirs: Vec<PathBuf>,
    /// `user.name` and `user.email` as git reads them outside, so a commit inside is still
    /// attributed: the session does not see `~/.gitconfig`.
    pub git_identity: Option<(String, String)>,
    /// The core this runner talks to, which the session's MCP server and `forge-runner api`
    /// reach.
    pub core_url: &'a str,
    /// Where this session's egress proxy listens.
    pub egress_socket: PathBuf,
    /// An owner-mode agent's `gh` shim directory, put first on its `PATH` (ISS-765).
    pub gh_shim_dir: Option<&'a Path>,
    /// The session's own needs-auth cache, bound over Claude Code's (ISS-1201): see
    /// [`needs_auth_cache_for`].
    pub needs_auth_cache: PathBuf,
    /// A room agent's own directories (ISS-1268 BR): its sandbox holds Claude Code's background
    /// service, so it gets a config dir, `/tmp` and runtime dir of its own in place of the box's.
    pub room: Option<&'a runner_workspace::bg_session::room::RoomDirs>,
}

/// Variables a session inherits by name: locale, terminal, proxies and trust roots, and Claude
/// Code's own login. Nothing else the runner holds reaches it — not a `CLAUDE_CODE_*` variable a
/// parent Claude Code session left in the runner's environment (its session id, its messaging
/// socket and token), which is why that family is named one by one rather than by prefix.
const PASSED: &[&str] = &[
    "PATH",
    "LANG",
    "LANGUAGE",
    "TZ",
    "TERM",
    "USER",
    "LOGNAME",
    "SHELL",
    "XDG_CONFIG_HOME",
    "FORGE_RUNNER_CONFIG_DIR",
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

fn passed(name: &OsStr) -> bool {
    let Some(name) = name.to_str() else {
        return false;
    };
    PASSED.contains(&name) || PASSED_PREFIXES.iter().any(|p| name.starts_with(p))
}

/// Directories emptied in the session's view: the home, the shared temp and runtime trees,
/// and wherever this box's XDG variables move its config, data, state or cache.
fn emptied(view: &BoxView) -> Vec<PathBuf> {
    runner_platform::confine::private_dirs(&view.home, &view.temp_dir, |name| {
        view.var(name).map(OsStr::to_os_string)
    })
}

/// The executables on the session's `PATH` that live in an emptied directory, bound back
/// read-only. A `bin` whose parent holds `lib` is a prefix (`~/.nvm/versions/node/vN`), whose
/// scripts resolve into that `lib`, so the prefix is bound; `~/.local` is not, since it holds
/// every application's data.
fn tool_dirs(view: &BoxView, emptied: &[PathBuf]) -> Vec<PathBuf> {
    runner_platform::confine::run::tool_dirs(
        view.var("PATH"),
        &view.home,
        emptied,
        view.claude_bin.as_deref(),
    )
}

/// The sandbox a confined chat session runs in. Refused by name where this runner cannot name
/// its own binary, which the sandbox's network runs through. `/run/systemd/resolve` stays
/// empty: its resolver socket would answer a lookup for any name, and a name is a message.
pub(crate) fn chat_sandbox(view: &BoxView, handed: &Handed<'_>) -> Result<Sandbox> {
    let bridge = view.runner_exe.clone().ok_or_else(|| {
        Error::Other(
            "[CHAT_CONFINEMENT_UNAVAILABLE] this runner cannot name its own binary, which carries \
             a confined chat session's network, so the session would have none"
                .into(),
        )
    })?;
    let emptied = emptied(view);
    let mut mounts: Vec<Mount> = emptied.iter().cloned().map(Mount::Empty).collect();
    for dir in tool_dirs(view, &emptied) {
        mounts.push(Mount::Read(dir));
    }
    for file in view
        .runner_config
        .iter()
        .map(PathBuf::as_path)
        .chain([handed.mcp_config])
        .chain(handed.bearer_dir)
        .chain(handed.reads.iter().map(PathBuf::as_path))
    {
        if file.exists() {
            mounts.push(Mount::Read(file.to_path_buf()));
        }
    }
    match handed.room {
        Some(room) => mounts.extend(room_mounts(room)),
        None => mounts.extend(claude_mounts(view, handed)),
    }
    if let Some(shim) = handed.gh_shim_dir.filter(|d| d.is_dir()) {
        mounts.push(Mount::Read(shim.to_path_buf()));
    }
    mounts.extend(checkout_mounts(handed));
    mounts.extend(sibling_mounts(handed.siblings));

    Ok(Sandbox {
        mounts,
        env: chat_env(view, handed),
        cwd: handed.repo.to_path_buf(),
        egress: Some(Egress {
            socket: handed.egress_socket.clone(),
            bridge,
        }),
    })
}

/// The box's Claude Code config writable, with the session's own needs-auth cache over its one.
fn claude_mounts(view: &BoxView, handed: &Handed<'_>) -> Vec<Mount> {
    let claude_dir = claude_dir(view);
    let mut mounts = Vec::new();
    let mut writable = vec![claude_dir.clone()];
    if view.var("CLAUDE_CONFIG_DIR").is_none() {
        writable.push(view.home.join(".claude.json"));
    }
    for path in writable.into_iter().filter(|p| p.exists()) {
        mounts.push(Mount::Write(path));
    }
    if claude_dir.is_dir() {
        mounts.push(Mount::Bind {
            source: handed.needs_auth_cache.clone(),
            target: claude_dir.join(NEEDS_AUTH_CACHE),
        });
    }
    mounts
}

/// A room's own directories in place of the box's Claude Code config (ISS-1268 BR): its root
/// writable, its `tmp` as `/tmp`, and the box's Claude login alone copied into its config dir
/// ([`room_login_ready`]) — not bound, since a refresh renames a new file over the old and a bind keeps the old inode (ISS-1525). The
/// box's config dir, where every master's session records, keys and transcripts are, is not in
/// view, and neither is the box's runtime dir, where their peer sockets are. `/tmp` is bound before
/// the root, so a root under `/tmp` (a runner directory there, or a CI runner's temp dir) stays in
/// view: bound after it, the room's `/tmp` covered its own root, and a GitHub runner release check
/// failed on it (ISS-1358's first dev build).
fn room_mounts(room: &runner_workspace::bg_session::room::RoomDirs) -> Vec<Mount> {
    let mut mounts = vec![
        Mount::Bind {
            source: room.tmp.clone(),
            target: PathBuf::from("/tmp"),
        },
        Mount::Write(room.root.clone()),
    ];
    if room.settings.is_file() {
        mounts.push(Mount::Read(room.settings.clone()));
    }
    mounts
}

/// The box's Claude login, as the runner reads it to copy into a room: `$CLAUDE_CONFIG_DIR`, else
/// `~/.claude`, the `.credentials.json` in it.
pub(crate) fn host_login() -> Option<PathBuf> {
    let dir = std::env::var_os("CLAUDE_CONFIG_DIR")
        .filter(|d| !d.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs_home().ok().map(|h| h.join(".claude")))?;
    Some(dir.join(".credentials.json"))
}

/// How close to its expiry a copied access token is too close for a turn: inside this, the
/// sandboxed `claude` would refresh it itself, and a room never does.
const LOGIN_TURN_WINDOW: std::time::Duration = std::time::Duration::from_secs(300);
/// How long a turn waits for the host to refresh before it is refused.
const LOGIN_WAIT: std::time::Duration = std::time::Duration::from_secs(90);

/// [`room_login_ready`], and a turn only when the copied token outlasts [`LOGIN_TURN_WINDOW`]:
/// otherwise wait up to [`LOGIN_WAIT`] for the host's own `claude` to refresh the box's login and
/// copy the new one in, else refuse by name. A room never refreshes inside the sandbox.
pub(crate) async fn room_login_ready(
    room: &runner_workspace::bg_session::room::RoomDirs,
) -> Result<()> {
    room_login_ready_in(room, host_login().as_deref(), LOGIN_TURN_WINDOW, LOGIN_WAIT).await
}

pub(crate) async fn room_login_ready_in(
    room: &runner_workspace::bg_session::room::RoomDirs,
    host: Option<&Path>,
    window: std::time::Duration,
    wait: std::time::Duration,
) -> Result<()> {
    let sync = || match host {
        Some(host) => room.sync_login(host).map(drop).map_err(Error::Other),
        None => Ok(()),
    };
    sync()?;
    // Where the box has no login to copy, a copy an older runner left stays as it was: it must
    // not be what a sandbox starts with.
    if room.login_carries_refresh_token() {
        return Err(Error::Other(
            "[CHAT_ROOM_LOGIN_REFRESH_TOKEN] the room's copy of the box login holds a refresh \
             token and the box has no login to replace it with; a room starts with the access \
             token only, since a refresh token it used would log the box out"
                .into(),
        ));
    }
    let deadline = std::time::Instant::now() + wait;
    while room.login_expires_within(window) {
        if std::time::Instant::now() >= deadline {
            return Err(Error::Other(
                "[CHAT_ROOM_LOGIN_EXPIRING] the box's Claude login expires within the turn's \
                 window and the host has not refreshed it; a room never refreshes it inside \
                 the sandbox, so the turn waits for the host's refresh"
                    .into(),
            ));
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        sync()?;
    }
    Ok(())
}

/// How often a resident room's login is brought up to the box's while the room lives.
pub(crate) const LOGIN_KEEP_EVERY: std::time::Duration = std::time::Duration::from_secs(30);

/// Keep a resident room's copy of the box login current for as long as this task runs: the copy
/// is otherwise brought up only at a turn's start, and a turn longer than the token's remaining
/// life would reach its expiry in the sandbox, where there is no refresh token to use (ISS-1525).
/// A failed copy is logged and tried again; it never ends the room.
pub(crate) async fn keep_room_login(
    room: runner_workspace::bg_session::room::RoomDirs,
    host: Option<PathBuf>,
    every: std::time::Duration,
) {
    let Some(host) = host else { return };
    loop {
        tokio::time::sleep(every).await;
        if let Err(e) = room.sync_login(&host) {
            tracing::warn!("[room login] {e}");
        }
    }
}

/// Claude Code's config directory as the session sees it: `$CLAUDE_CONFIG_DIR`, else `~/.claude`.
fn claude_dir(view: &BoxView) -> PathBuf {
    view.var("CLAUDE_CONFIG_DIR")
        .map_or_else(|| view.home.join(".claude"), PathBuf::from)
}

/// Where a session's own needs-auth cache is kept: its bearer directory, where
/// [`runner_workspace::mcp::config::refresh_bearer`] clears its `forge` entry before each turn,
/// else the directory of its egress socket, which is its alone and goes when the session ends.
pub(crate) fn needs_auth_cache_for(bearer_dir: Option<&Path>, egress_socket: &Path) -> PathBuf {
    bearer_dir
        .or_else(|| egress_socket.parent())
        .unwrap_or(egress_socket)
        .join(NEEDS_AUTH_CACHE)
}

/// Claude Code skips, at connect, every MCP server its needs-auth cache lists, keyed by name
/// alone, and every chat session's server is `forge` (ISS-1201): with the one cache in the shared
/// config directory, one pane's 401 is every later pane's skip. So the session's own cache starts
/// empty at each spawn, owner-only, and is bound over the shared one ([`chat_sandbox`]). Written in
/// once its directory exists: an egress directory is made by its proxy.
///
/// The bind needs a target. Where the box has no cache yet, bubblewrap would make an empty
/// read-only file there, which this box's own Claude Code then could not write; so it is made
/// here instead, as Claude Code reads an absent one (`{}`) and owner-only. Nothing else is made
/// in the config directory, and an existing cache is never touched.
pub(crate) fn own_needs_auth_cache(view: &BoxView, handed: &Handed<'_>) -> Result<()> {
    let refuse = |path: &Path, e: std::io::Error| {
        Error::Other(format!(
            "[CHAT_CONFINEMENT_UNAVAILABLE] a confined session's needs-auth cache {} cannot be \
             made: {e}",
            path.display()
        ))
    };
    let own = &handed.needs_auth_cache;
    owner_only_file(own, true).map_err(|e| refuse(own, e))?;
    let claude_dir = claude_dir(view);
    if claude_dir.is_dir() {
        let target = claude_dir.join(NEEDS_AUTH_CACHE);
        match owner_only_file(&target, false) {
            Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => {
                return Err(refuse(&target, e))
            }
            _ => {}
        }
    }
    Ok(())
}

/// `{}` at `path`, owner-only: replacing what is there, or only where nothing is.
fn owner_only_file(path: &Path, replace: bool) -> std::io::Result<()> {
    use std::io::Write;
    let mut open = std::fs::OpenOptions::new();
    open.write(true);
    if replace {
        open.create(true).truncate(true);
    } else {
        open.create_new(true);
    }
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut open, 0o600);
    open.open(path)?.write_all(b"{}")
}

/// The checkout as the turn's view shows it. Written or read, its git directories are read-only
/// and its `.mcp.json` hidden; shown as an empty folder, nothing of it or its git directory is in
/// view at all.
pub(crate) fn checkout_mounts(handed: &Handed<'_>) -> Vec<Mount> {
    use crate::CheckoutView;
    let repo = handed.repo.to_path_buf();
    let mut mounts = Vec::new();
    match handed.checkout {
        CheckoutView::None => {
            if repo.exists() {
                mounts.push(Mount::Empty(repo));
            }
            return mounts;
        }
        CheckoutView::Read if repo.exists() => mounts.push(Mount::Read(repo)),
        CheckoutView::Write | CheckoutView::Build { .. } if repo.exists() => {
            mounts.push(Mount::Write(repo));
        }
        // an owner-mode agent's own clone: its git directory is its own, inside it and writable
        CheckoutView::Own { .. } if repo.exists() => mounts.push(Mount::Write(repo)),
        _ => {}
    }
    let own = matches!(handed.checkout, CheckoutView::Own { .. });
    for dir in handed.git_dirs.iter().filter(|_| !own) {
        if dir.exists() {
            mounts.push(Mount::Read(dir.clone()));
        }
    }
    let settings = handed.repo.join(".claude");
    if settings.is_dir() {
        mounts.push(Mount::Read(settings));
    }
    let workspace_mcp = handed.repo.join(".mcp.json");
    if workspace_mcp.is_file() {
        mounts.push(Mount::Hide(workspace_mcp));
    }
    mounts
}

/// The checkouts of the projects a channel agent follows besides its home (ISS-874): each read-only,
/// its git directory with it, and its `.mcp.json` hidden as the home checkout's is. Their `.claude`
/// settings are never loaded: the session runs in its own checkout.
pub(crate) fn sibling_mounts(siblings: &[PathBuf]) -> Vec<Mount> {
    let mut mounts = Vec::new();
    for dir in siblings.iter().filter(|d| d.is_dir()) {
        mounts.push(Mount::Read(dir.clone()));
        let workspace_mcp = dir.join(".mcp.json");
        if workspace_mcp.is_file() {
            mounts.push(Mount::Hide(workspace_mcp));
        }
    }
    mounts
}

/// The Anthropic hosts a session reaches by default: the API, and where a claude.ai login
/// refreshes its token.
const MODEL_HOSTS: &[&str] = &["https://api.anthropic.com", "https://platform.claude.com"];

/// Where a model endpoint is moved, each replacing nothing but adding its host.
const MODEL_ENDPOINT_VARS: &[&str] = &[
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_BEDROCK_BASE_URL",
    "ANTHROPIC_VERTEX_BASE_URL",
];

/// Every host a confined session may reach: the model's endpoint as this box's Claude Code login
/// names it, the core, each URL-typed MCP server it was handed, and the box's configured extras.
/// An entry that names no host is refused by name rather than dropped.
pub(crate) fn egress_allow(view: &BoxView, handed: &Handed<'_>) -> Result<Vec<Host>> {
    let refuse = |what: &str, why: String| {
        Error::Other(format!(
            "[CHAT_EGRESS_CONFIG] {what} cannot be allowed to a confined chat session: {why}"
        ))
    };
    let mut out: Vec<Host> = Vec::new();
    for url in MODEL_HOSTS {
        out.push(Host::parse(url).map_err(|e| refuse("the model's endpoint", e))?);
    }
    for name in MODEL_ENDPOINT_VARS {
        if let Some(url) = view.var(name) {
            let url = url.to_string_lossy();
            out.push(Host::parse(&url).map_err(|e| refuse(&format!("${name}"), e))?);
        }
    }
    out.push(Host::parse(handed.core_url).map_err(|e| refuse("the core URL", e))?);
    let config = std::fs::read_to_string(handed.mcp_config).unwrap_or_default();
    let config: serde_json::Value = serde_json::from_str(&config).unwrap_or_default();
    if let Some(servers) = config.get("mcpServers").and_then(|s| s.as_object()) {
        for (name, server) in servers {
            if let Some(url) = server.get("url").and_then(|u| u.as_str()) {
                out.push(Host::parse(url).map_err(|e| refuse(&format!("MCP server `{name}`"), e))?);
            }
        }
    }
    for entry in &view.egress_allow {
        out.push(Host::parse(entry).map_err(|e| refuse("`[runner] chat_egress_allow`", e))?);
    }
    if let crate::CheckoutView::Own { hosts, .. } = handed.checkout {
        for host in hosts {
            out.push(Host::parse(host).map_err(|e| refuse("the repository's host", e))?);
        }
    }
    out.sort();
    out.dedup();
    Ok(out)
}

/// This box's own upstream proxy, which the egress proxy chains through.
pub(crate) fn upstream(view: &BoxView) -> Result<Option<Upstream>> {
    Upstream::from_env(|name| view.var(name).map(|v| v.to_string_lossy().into_owned()))
        .map_err(|why| Error::Other(format!("[CHAT_EGRESS_CONFIG] {why}")))
}

fn chat_env(view: &BoxView, handed: &Handed<'_>) -> Vec<(OsString, OsString)> {
    let mut env: Vec<(OsString, OsString)> = view
        .inherited
        .iter()
        .filter(|(k, _)| passed(k))
        .cloned()
        .collect();
    let mut set = |k: &str, v: &OsStr| {
        env.retain(|(name, _)| name != k);
        env.push((k.into(), v.to_os_string()));
    };
    set("HOME", view.home.as_os_str());
    set("TMPDIR", OsStr::new("/tmp"));
    if let Some(credential) = handed.credential {
        set("FORGE_PAT", OsStr::new(credential));
    }
    if let crate::CheckoutView::Own { .. } = handed.checkout {
        for (k, v) in own_git_env(view, handed) {
            set(&k, &v);
        }
    }
    if let Some(slug) = handed.project_slug {
        set("FORGE_PROJECT_SLUG", OsStr::new(slug));
    }
    if !handed.project_id.is_empty() {
        set("FORGE_PROJECT_ID", OsStr::new(handed.project_id));
    }
    set("GIT_TERMINAL_PROMPT", OsStr::new("0"));
    set("GIT_ASKPASS", OsStr::new(""));
    set("GCM_INTERACTIVE", OsStr::new("never"));
    // The install is bound read-only, so an update could only fail.
    set("DISABLE_AUTOUPDATER", OsStr::new("1"));
    if let Some(room) = handed.room {
        set("CLAUDE_CONFIG_DIR", room.claude.as_os_str());
        set("XDG_RUNTIME_DIR", room.run.as_os_str());
    }
    if let Some((name, email)) = &handed.git_identity {
        for k in ["GIT_AUTHOR_NAME", "GIT_COMMITTER_NAME"] {
            set(k, OsStr::new(name));
        }
        for k in ["GIT_AUTHOR_EMAIL", "GIT_COMMITTER_EMAIL"] {
            set(k, OsStr::new(email));
        }
    }
    if view.var("MCP_TIMEOUT").is_none() {
        set("MCP_TIMEOUT", OsStr::new("15000"));
    }
    if let Some(v) =
        runner_platform::process::mcp_tool_timeout_default(view.var("MCP_TOOL_TIMEOUT"))
    {
        set("MCP_TOOL_TIMEOUT", OsStr::new(v));
    }
    env
}

/// The environment an owner-mode agent's git and `gh` run under (ISS-765): git asks this runner's
/// `git-credential --session` for every repository it reaches, which asks core with the session's
/// own turn token, and core mints for the project's own repository alone; no other helper this box
/// configures is in view. Where the turn's token sits in a file (a resident session), its path.
fn own_git_env(view: &BoxView, handed: &Handed<'_>) -> Vec<(String, OsString)> {
    let mut env: Vec<(String, OsString)> = Vec::new();
    let Some(exe) = view.runner_exe.as_deref() else {
        return env;
    };
    let helper = format!(
        "!'{}' git-credential --session",
        exe.to_string_lossy().replace('\'', "'\\''")
    );
    let config: [(&str, &str); 3] = [
        // an empty value first drops every helper configured before it
        ("credential.helper", ""),
        ("credential.helper", &helper),
        ("credential.useHttpPath", "true"),
    ];
    env.push(("GIT_CONFIG_COUNT".into(), config.len().to_string().into()));
    for (i, (key, value)) in config.iter().enumerate() {
        env.push((format!("GIT_CONFIG_KEY_{i}"), (*key).into()));
        env.push((format!("GIT_CONFIG_VALUE_{i}"), (*value).into()));
    }
    if let Some(dir) = handed.bearer_dir {
        env.push((
            "FORGE_SESSION_BEARER_FILE".into(),
            dir.join(runner_workspace::mcp::config::BEARER_FILE)
                .into_os_string(),
        ));
    }
    if let Some(shim) = handed.gh_shim_dir {
        let path = view
            .var("PATH")
            .map(OsStr::to_os_string)
            .unwrap_or_default();
        let mut dirs = vec![shim.to_path_buf()];
        dirs.extend(std::env::split_paths(&path));
        if let Ok(joined) = std::env::join_paths(dirs) {
            env.push(("PATH".into(), joined));
        }
    }
    env
}

/// The checkout's git directories and identity, read with the runner's own view.
pub(crate) async fn read_git(repo: &Path) -> (Vec<PathBuf>, Option<(String, String)>) {
    use runner_platform::git::git_line;
    let mut dirs: Vec<PathBuf> = Vec::new();
    for arg in ["--absolute-git-dir", "--git-common-dir"] {
        if let Some(line) = git_line(repo, &["rev-parse", "--path-format=absolute", arg]).await {
            let dir = PathBuf::from(line);
            if !dirs.contains(&dir) {
                dirs.push(dir);
            }
        }
    }
    let name = git_line(repo, &["config", "user.name"]).await;
    let email = git_line(repo, &["config", "user.email"]).await;
    (dirs, name.zip(email))
}

/// `user.name` and `user.email` as this box's own git config holds them, read outside any
/// repository: an owner-mode agent's clone is the session's, and this box runs no git in it.
pub(crate) async fn read_identity() -> Option<(String, String)> {
    use runner_platform::git::git_line;
    let root = std::path::Path::new("/");
    let name = git_line(root, &["config", "--global", "user.name"]).await;
    let email = git_line(root, &["config", "--global", "user.email"]).await;
    name.zip(email)
}

/// The `gh` an owner-mode agent runs (ISS-765): a shim that has this runner mint a token for the
/// session's own repository and run the real `gh` with it, in a folder of this box's own put first
/// on the session's `PATH`. Written at each spawn, so it names this runner's binary as it is now.
pub(crate) fn write_gh_shim(view: &BoxView) -> Result<Option<PathBuf>> {
    let Some(exe) = view.runner_exe.as_deref() else {
        return Ok(None);
    };
    let dir = view.egress_dir.with_file_name("owner-bin");
    std::fs::create_dir_all(&dir).map_err(|e| {
        Error::Other(format!(
            "[CHAT_CONFINEMENT_UNAVAILABLE] the owner-mode gh shim's folder {} cannot be made: {e}",
            dir.display()
        ))
    })?;
    let body = format!(
        "#!/bin/sh\n# {GH_SHIM_MARK}: gh holding a token for this session's own repository alone\nexec '{}' session-gh -- \"$@\"\n",
        exe.to_string_lossy().replace('\'', "'\\''")
    );
    let shim = dir.join("gh");
    let tmp = dir.join(format!("gh.tmp.{}", std::process::id()));
    std::fs::write(&tmp, body)
        .and_then(|()| executable(&tmp))
        .and_then(|()| std::fs::rename(&tmp, &shim))
        .map_err(|e| {
            Error::Other(format!(
                "[CHAT_CONFINEMENT_UNAVAILABLE] the owner-mode gh shim {} cannot be written: {e}",
                shim.display()
            ))
        })?;
    Ok(Some(dir))
}

#[cfg(unix)]
fn executable(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755))
}

/// No box but a Linux one confines a session, and none other runs the shim.
#[cfg(not(unix))]
fn executable(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

use runner_platform::confine::GH_SHIM_MARK;
