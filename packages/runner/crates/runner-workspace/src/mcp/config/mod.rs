//! Build a temp MCP config file for a job run.

mod identity;
pub use identity::*;
mod session;
pub use session::*;
mod reach;
pub use reach::*;
mod master_session;
pub use master_session::*;

use std::path::{Path, PathBuf};

use serde_json::Value;

use runner_platform::cred_store::{credential_file_path, load_device_token, load_pat};
use runner_platform::error::{Error, Result};

/// The credential a job's `forge` MCP server and its `$FORGE_PAT` carry: the
/// box's stored personal access token, or a refusal naming what was wanted and
/// what the box holds.
///
/// The device token is refused rather than substituted. It is a PAT since
/// ISS-932, but fenced to its holder: a box paired by a person is minted one
/// that reaches no project, and nothing on the box says which kind it holds.
pub fn job_credential() -> Result<String> {
    let file = credential_file_path().ok();
    decide_job_credential(
        load_pat(),
        load_device_token(),
        file.as_deref(),
        &crate::pairing::box_name(),
    )
}

/// Where a person gets the token the refusals below ask for.
const TOKEN_PAGE: &str = "Forge's web app under Settings → API Tokens";

/// The refusal reaches whoever started the job, often a person in a chat
/// rather than the operator of this box, and a project may be served by
/// several boxes, so it names the box before anything else.
fn decide_job_credential(
    pat: Result<Option<String>>,
    device_token: Result<Option<String>>,
    file: Option<&Path>,
    box_name: &str,
) -> Result<String> {
    let lead = format!(
        "the runner box `{box_name}` cannot start this job: the job's Forge tools need a personal access token"
    );
    // `load_pat` reads `$FORGE_PAT` first and swallows a keychain miss, so an
    // error here is the credential file's: its path, its read or its parse.
    let pat = pat.map_err(|e| {
        let file = file.map_or_else(
            || "its credential file".to_string(),
            |p| format!("its credential file `{}`", p.display()),
        );
        Error::Other(format!(
            "{lead}, and {file} could not be read ({e}). Whoever operates `{box_name}` repairs \
             that file (it also holds the box's pairing, so deleting it unpairs the box), or \
             sets `$FORGE_PAT` for the runner, which is read before the file."
        ))
    })?;
    if let Some(pat) = pat.map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) {
        return Ok(pat);
    }
    let held = match device_token {
        Ok(Some(t)) if !t.trim().is_empty() => "a device token from pairing, which connects \
             the box to Forge and is never handed to a job"
            .to_string(),
        Ok(_) => "no device token either, so the box is not paired (`forge-runner login` pairs it)"
            .to_string(),
        Err(e) => format!("a device token that could not be read ({e})"),
    };
    Err(Error::Other(format!(
        "{lead}, and the box holds none (read from {}). What it holds: {held}. Whoever operates \
         `{box_name}` creates a token in {TOKEN_PAGE} and runs \
         `forge-runner login --pat <token>` on that box; jobs started after that carry it, \
         with no restart.",
        pat_sources(file)
    )))
}

/// Where `load_pat` looks, in its own order.
fn pat_sources(file: Option<&Path>) -> String {
    let file = file.map_or_else(
        || "the credential file".to_string(),
        |p| format!("`{}`", p.display()),
    );
    if cfg!(any(target_os = "macos", target_os = "windows")) {
        format!("`$FORGE_PAT`, the OS keychain, or the `pat` key of {file}")
    } else {
        format!("`$FORGE_PAT` or the `pat` key of {file}")
    }
}

pub fn write(
    core_url: &str,
    credential: &str,
    project_slug: &str,
    job_id: &str,
    override_servers: Option<&Value>,
) -> Result<PathBuf> {
    write_in(
        &mcp_config_dir(),
        core_url,
        ForgeBearer::Fixed(credential),
        project_slug,
        job_id,
        override_servers,
    )
}

/// A session config whose `forge` server reads its bearer from a file beside it, and that file's
/// directory, which a confined session is handed read-only.
pub struct Refreshable {
    pub config: PathBuf,
    pub bearer_dir: PathBuf,
}

/// [`write`] for a session that stays resident across turns that each carry a token (REQ-75
/// BC-11): the `forge` server's `Authorization` comes from `headersHelper`, which reads the file
/// [`refresh_bearer`] rewrites before each turn is written in. Core hands a room's session the one
/// token it holds across turns (ISS-1202), and a fresh one only near its expiry or on another box;
/// where the token changed, the next turn's first call is answered 401, and Claude Code runs the
/// helper again and retries with the token the file now holds (measured on Claude Code 2.1.310).
pub fn write_refreshable(
    core_url: &str,
    credential: &str,
    project_slug: &str,
    job_id: &str,
    override_servers: Option<&Value>,
) -> Result<Refreshable> {
    write_refreshable_in(
        &mcp_config_dir(),
        core_url,
        credential,
        project_slug,
        job_id,
        override_servers,
    )
}

fn write_refreshable_in(
    dir: &Path,
    core_url: &str,
    credential: &str,
    project_slug: &str,
    job_id: &str,
    override_servers: Option<&Value>,
) -> Result<Refreshable> {
    let bearer_dir = dir.join(format!(
        "{BEARER_DIR_PREFIX}{}-{}",
        sanitize_slug(project_slug),
        sanitize_slug(job_id)
    ));
    if bearer_dir.to_string_lossy().contains('\'') {
        return Err(Error::Other(format!(
            "the MCP config directory `{}` holds a quote, which the `headersHelper` command that \
             reads a resident session's bearer cannot carry",
            bearer_dir.display()
        )));
    }
    std::fs::create_dir_all(&bearer_dir)?;
    restrict_dir_perms(&bearer_dir);
    refresh_bearer(&bearer_dir, credential)?;
    let config = write_in(
        dir,
        core_url,
        ForgeBearer::FromFile(&bearer_dir.join(BEARER_FILE)),
        project_slug,
        job_id,
        override_servers,
    )?;
    Ok(Refreshable { config, bearer_dir })
}

/// Put `credential` in the file a refreshable session's `headersHelper` reads. Written beside and
/// renamed in, so the helper never reads half a token; the directory, not the file, is what a
/// confined session has bound, so it sees the new file.
///
/// The session's own needs-auth cache beside it loses its [`FORGE_SERVER`] entry too (ISS-1201):
/// a reconnect that presented a token no longer live (one core re-minted, or one that expired) was
/// answered 401 and Claude Code skips `forge` for fifteen minutes after; the token written here is
/// the one that answers, so the skip is stale the moment it is written.
pub fn refresh_bearer(bearer_dir: &Path, credential: &str) -> Result<()> {
    let body = serde_json::json!({ "Authorization": format!("Bearer {credential}") }).to_string();
    let path = bearer_dir.join(BEARER_FILE);
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    let _ = std::fs::remove_file(&tmp);
    write_owner_only(&tmp, &body)?;
    std::fs::rename(&tmp, &path)?;
    forget_forge_needs_auth(&bearer_dir.join(NEEDS_AUTH_CACHE))
}

/// Drop [`FORGE_SERVER`] from the needs-auth cache at `path`, written in place: the file is
/// bound over the session's own view of the cache, so a file renamed in would never reach it. A
/// cache that is absent or holds no `forge` entry is left as it is, and so is one that is not a
/// JSON object, which Claude Code reads as empty.
fn forget_forge_needs_auth(path: &Path) -> Result<()> {
    let body = match std::fs::read_to_string(path) {
        Ok(body) => body,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(needs_auth_unclearable(path, &e.to_string())),
    };
    let Ok(Value::Object(mut cache)) = serde_json::from_str::<Value>(&body) else {
        return Ok(());
    };
    if cache.remove(FORGE_SERVER).is_none() {
        return Ok(());
    }
    std::fs::write(path, Value::Object(cache).to_string())
        .map_err(|e| needs_auth_unclearable(path, &e.to_string()))
}

fn needs_auth_unclearable(path: &Path, why: &str) -> Error {
    Error::Other(format!(
        "[NEEDS_AUTH_CACHE_UNCLEARED] the session's own needs-auth cache {} cannot be cleared of \
         `{FORGE_SERVER}`, so Claude Code would skip it this turn: {why}",
        path.display()
    ))
}

const BEARER_DIR_PREFIX: &str = "forge-bearer-";
/// The file in a resident session's bearer directory that holds its turn token as a header.
pub const BEARER_FILE: &str = "headers.json";
/// Claude Code's needs-auth cache, by its own file name: the MCP servers it skips at connect as
/// needing sign-in, keyed by server name alone. A confined session's own copy sits in its bearer
/// directory, or its egress directory where it has none, and is bound over the shared one.
pub const NEEDS_AUTH_CACHE: &str = "mcp-needs-auth-cache.json";

/// Where the `forge` server's bearer comes from.
enum ForgeBearer<'a> {
    /// Written into the config: the session holds this one token for as long as it lives.
    Fixed(&'a str),
    /// Read by `headersHelper` from this file whenever Claude Code (re)connects.
    FromFile(&'a Path),
}

fn write_in(
    dir: &Path,
    core_url: &str,
    bearer: ForgeBearer<'_>,
    project_slug: &str,
    job_id: &str,
    override_servers: Option<&Value>,
) -> Result<PathBuf> {
    let mcp_url = format!("{}/mcp", core_url.trim_end_matches('/'));
    let forge = match bearer {
        ForgeBearer::Fixed(credential) => serde_json::json!({
            "type": "http",
            "url": mcp_url,
            "headers": {
                "Authorization": format!("Bearer {credential}"),
                "X-Forge-Project-Slug": project_slug
            }
        }),
        ForgeBearer::FromFile(file) => serde_json::json!({
            "type": "http",
            "url": mcp_url,
            "headers": { "X-Forge-Project-Slug": project_slug },
            "headersHelper": format!("cat '{}'", file.display())
        }),
    };
    let mut servers = serde_json::json!({ "forge": forge });

    if let Some(extra) = override_servers {
        if let (Some(base), Some(extra)) = (servers.as_object_mut(), extra.as_object()) {
            for (name, cfg) in extra {
                // ISS-683 belt-and-suspenders: a non-object entry (e.g. a
                // catalog-shorthand `true` that failed to expand upstream)
                // is not a valid MCP server spec — writing it verbatim would
                // silently break that server's `claude --mcp-config` parse.
                // Skip and warn rather than propagate an invalid entry.
                if !cfg.is_object() {
                    tracing::warn!(
                        "mcp config: skipping non-object override entry for server={name} (expected an object spec)"
                    );
                    continue;
                }
                let enabled = cfg.get("enabled").and_then(Value::as_bool).unwrap_or(true);
                if enabled {
                    base.insert(name.clone(), cfg.clone());
                }
            }
        }
    }

    let doc = serde_json::json!({ "mcpServers": servers });

    sweep_stale(dir);
    let path = dir.join(format!(
        "forge-mcp-{}-{}.json",
        sanitize_slug(project_slug),
        sanitize_slug(job_id)
    ));
    let body = serde_json::to_string_pretty(&doc).map_err(|e| Error::Other(e.to_string()))?;
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    write_owner_only(&tmp, &body)?;
    std::fs::rename(&tmp, &path)?;
    Ok(path)
}

/// Restrict the MCP folder to owner-only (`0700`). Best-effort; no-op on non-unix.
#[cfg(unix)]
fn restrict_dir_perms(dir: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
}
#[cfg(not(unix))]
fn restrict_dir_perms(_dir: &Path) {}

#[cfg(unix)]
fn write_owner_only(path: &Path, body: &str) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    write_owner_only_checked(path, body, |f| {
        Ok(f.metadata()?.permissions().mode() & 0o777)
    })
}

/// [`write_owner_only`] with the mode reading named rather than performed.
///
/// The seam exists because on every filesystem this repo's tests can create,
/// `create_new` + `mode(0o600)` always yields `0600` — so the branch that
/// refuses a file whose mode did not take is unreachable from a real write, and
/// an unreachable branch is one nothing has ever proved.
#[cfg(unix)]
fn write_owner_only_checked(
    path: &Path,
    body: &str,
    mode_of: impl Fn(&std::fs::File) -> Result<u32>,
) -> Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let _ = std::fs::remove_file(path);
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    let mode = mode_of(&f)?;
    if mode != 0o600 {
        drop(f);
        let _ = std::fs::remove_file(path);
        return Err(Error::Other(format!(
            "{}: could not be made owner-only (mode {mode:o}) and it is about to carry a credential — not written",
            path.display()
        )));
    }
    if let Err(e) = f.write_all(body.as_bytes()).and_then(|()| f.sync_all()) {
        drop(f);
        let _ = std::fs::remove_file(path);
        return Err(Error::Io(e));
    }
    Ok(())
}
#[cfg(not(unix))]
fn write_owner_only(path: &Path, body: &str) -> Result<()> {
    std::fs::write(path, body)?;
    Ok(())
}

/// What `write_persistent` did. The skip is a real outcome, not a success: a
/// provisioned folder with no `forge` entry looks finished and is not, and the
/// caller has to be able to say so rather than log it and report `ready`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PersistentMcp {
    Written,
    /// No PAT is stored on this box, so there is no credential to write.
    SkippedNoPat,
}

/// `credential` is the token core minted for this checkout, delivered with the
/// provision. It is preferred over anything stored on the box: it is fenced to
/// this one project, and the box's own stored PAT (when it has one at all) is
/// whatever a human happened to paste.
pub fn write_persistent(
    repo_path: &Path,
    core_url: &str,
    project_slug: &str,
    credential: Option<&str>,
) -> Result<PersistentMcp> {
    let path = repo_path.join(".mcp.json");
    // Checked before any credential is looked up: a tracked file is refused whatever this box
    // holds, so the way out the refusal names is the one that is in the way.
    if git_tracks(repo_path, ".mcp.json") {
        return Err(tracked_refusal(&path));
    }
    let from_server = credential
        .map(str::trim)
        .filter(|c| !c.is_empty())
        .map(str::to_string);
    let Some(pat) = from_server.or_else(|| load_pat().ok().flatten()) else {
        tracing::warn!(
            project_slug,
            "mcp config: no stored PAT — leaving the `forge` entry in the provisioned \
             .mcp.json alone. Run `forge-runner login --pat <token>` so a human running \
             `claude` in this folder reaches Forge."
        );
        return Ok(PersistentMcp::SkippedNoPat);
    };
    let forge_server = forge_server(core_url, &pat, project_slug);

    // Start from the existing doc when present so other servers survive. A
    // malformed existing file is a refuse-to-clobber situation, not a reset.
    let mut doc = match std::fs::read_to_string(&path) {
        Ok(existing) if !existing.trim().is_empty() => {
            serde_json::from_str::<Value>(&existing).map_err(|e| {
                Error::Other(format!(
                    ".mcp.json exists but is not valid JSON ({e}); refusing to overwrite — fix or remove it, then re-provision"
                ))
            })?
        }
        _ => serde_json::json!({}),
    };
    let root = doc.as_object_mut().ok_or_else(|| {
        Error::Other(".mcp.json top-level value is not an object; refusing to overwrite".into())
    })?;

    // Ensure `mcpServers` is an object, then upsert `forge` (override on collision).
    let servers = root
        .entry("mcpServers")
        .or_insert_with(|| serde_json::json!({}));
    if !servers.is_object() {
        *servers = serde_json::json!({});
    }
    servers
        .as_object_mut()
        .expect("mcpServers coerced to object above")
        .insert("forge".to_string(), forge_server);

    let body = serde_json::to_string_pretty(&doc).map_err(|e| Error::Other(e.to_string()))?;
    // ignored before the credential lands, through the checkout's common git dir, so a linked
    // worktree (whose `.git` is a file) is covered and a folder outside git gets no `.git/`
    crate::git_exclude::ensure_ignored_by(repo_path, ".mcp.json", ".mcp.json", "/.mcp.json")
        .map_err(|e| {
            Error::Other(format!(
                "{} is not ignored by its checkout's git and cannot be made so: {e}; the credential was not written there",
                path.display()
            ))
        })?;
    std::fs::write(&path, body)?;
    Ok(PersistentMcp::Written)
}

/// The `forge` server a checkout's own `claude` reaches Forge through: `core_url`'s MCP endpoint,
/// carrying `credential` and the project's slug. One shape wherever the runner leaves it for a
/// session that is not a job's: the checkout's `.mcp.json`, or a master pane's session config
/// where git tracks that file.
pub(crate) fn forge_server(core_url: &str, credential: &str, project_slug: &str) -> Value {
    serde_json::json!({
        "type": "http",
        "url": format!("{}/mcp", core_url.trim_end_matches('/')),
        "headers": {
            "Authorization": format!("Bearer {credential}"),
            "X-Forge-Project-Slug": project_slug
        }
    })
}

/// The variable the `forge` CLI reads a borrowed account from: a path to a
/// config file whose `url` and `token` it takes in place of its own home's.
pub const CLI_BORROW_VAR: &str = "FORGE_BORROW_FROM";

/// What [`write_cli_borrow`] left for a project's panes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CliBorrow {
    /// The checkout's credential, at this path, for the pane's `forge` CLI.
    Written(PathBuf),
    /// Core minted no credential for the checkout, so no file is left and the
    /// pane's CLI reads its home's own account.
    Absent,
}

/// The file every pane started for a project, master or job, hands its `forge` CLI under
/// [`CLI_BORROW_VAR`], keyed by the project's id.
pub fn cli_borrow_path(project_id: &str) -> Result<PathBuf> {
    Ok(cli_borrow_path_in(
        &runner_platform::config::base_dir()?,
        project_id,
    ))
}

/// [`cli_borrow_path`] under the daemon config directory `base`.
pub fn cli_borrow_path_in(base: &Path, project_id: &str) -> PathBuf {
    base.join("checkout")
        .join(project_id)
        .join("forge-cli.json")
}

pub fn legacy_cli_borrow_path_in(base: &Path, slug: &str) -> PathBuf {
    runner_platform::config::master_dir_in(base, slug).join("forge-cli.json")
}

// one credential per checkout: the token core minted for it is what `.mcp.json` carries, so the pane's CLI borrows that same token and never the box's operator PAT, which reaches the projects one person pasted it for
/// Leave the checkout's credential where its panes' `forge` CLI borrows
/// it: `{url, token}` owner-only, or no file at all where core minted none.
pub fn write_cli_borrow(
    project_id: &str,
    slug: &str,
    core_url: &str,
    credential: Option<&str>,
) -> Result<CliBorrow> {
    let base = runner_platform::config::base_dir()?;
    let written =
        write_cli_borrow_at(&cli_borrow_path_in(&base, project_id), core_url, credential)?;
    if matches!(written, CliBorrow::Written(_)) {
        let live = crate::checkout_key::handed::Live::default();
        crate::checkout_key::settle_leftover(&base, project_id, slug, &|p| live.names(p))
            .map_err(Error::Other)?;
        return Ok(written);
    }
    match std::fs::remove_file(legacy_cli_borrow_path_in(&base, slug)) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(Error::Io(e)),
    }
    Ok(written)
}

fn write_cli_borrow_at(path: &Path, core_url: &str, credential: Option<&str>) -> Result<CliBorrow> {
    let Some(token) = credential.map(str::trim).filter(|c| !c.is_empty()) else {
        match std::fs::remove_file(path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(Error::Io(e)),
        }
        return Ok(CliBorrow::Absent);
    };
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let doc = serde_json::json!({ "url": core_url.trim_end_matches('/'), "token": token });
    let body = serde_json::to_string_pretty(&doc).map_err(|e| Error::Other(e.to_string()))?;
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    write_owner_only(&tmp, &body)?;
    std::fs::rename(&tmp, path)?;
    Ok(CliBorrow::Written(path.to_path_buf()))
}

/// A checkout credential a project's pane borrows, and the one core it was minted by.
#[derive(Clone, PartialEq, Eq)]
pub struct Borrowed {
    /// The core URL the credential was minted by, with no trailing `/`: the only one it is sent to.
    pub url: String,
    pub token: String,
}

impl std::fmt::Debug for Borrowed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Borrowed")
            .field("url", &self.url)
            .field("token", &"<redacted>")
            .finish()
    }
}

/// The checkout credential a project's pane was started with under
/// [`CLI_BORROW_VAR`], with the core it belongs to, for any CLI in the pane that
/// speaks to core as its project: `None` where the variable is unset (not a
/// pane a box started for a project, or one whose checkout holds no credential). A variable naming a file that is missing or holds no `url` and
/// `token` is refused by path rather than passed over, since what a caller would
/// pass over to is the box's operator PAT, which reaches only the projects one
/// person pasted it for.
pub fn borrowed_credential() -> Result<Option<Borrowed>> {
    let var = |k| std::env::var(k).ok().filter(|v| !v.is_empty());
    borrowed_credential_from(
        std::env::var_os(CLI_BORROW_VAR),
        var("FORGE_PROJECT_ID").as_deref(),
        var("FORGE_PROJECT_SLUG").as_deref(),
    )
}

fn borrowed_credential_from(
    var: Option<std::ffi::OsString>,
    project_id: Option<&str>,
    slug: Option<&str>,
) -> Result<Option<Borrowed>> {
    let Some(path) = var.filter(|v| !v.is_empty()).map(PathBuf::from) else {
        return Ok(None);
    };
    let borrowed = read_borrow(&path).map_err(|why| {
        let what = moved_since_placed(&path, project_id, slug).unwrap_or_else(|| {
            "this pane's project credential is that file's `token`, written when the checkout was \
             provisioned — re-provision the checkout"
                .to_string()
        });
        Error::Config(format!(
            "${CLI_BORROW_VAR} names {}, which {why}; {what}",
            path.display()
        ))
    })?;
    Ok(Some(borrowed))
}

/// What a pane handed a slug-keyed credential path is told once the runner keyed the credential by
/// its project's id and no link at the old path stands (ISS-2386): where it is now, and the call
/// that re-places the pane.
fn moved_since_placed(path: &Path, project_id: Option<&str>, slug: Option<&str>) -> Option<String> {
    let dir = path.parent()?;
    let master = dir.parent()?;
    if master.file_name()? != "master" {
        return None;
    }
    let moved = cli_borrow_path_in(master.parent()?, project_id?);
    if !moved.is_file() {
        return None;
    }
    let slug = slug.or(dir.file_name()?.to_str())?;
    Some(format!(
        "CHECKOUT_CREDENTIAL_MOVED: this box's runner keys a checkout credential by its project's \
         id, and this project's is now {moved}. This pane was handed the old path when it was \
         placed: re-place it to be handed the new one (`forge-runner master kill {slug}` on the \
         box ends a master, and the next sweep places it again on the same conversation; a run's \
         pane is re-placed by dispatching the run again). Until then, prefix a call with \
         `{CLI_BORROW_VAR}={moved}`",
        moved = moved.display()
    ))
}

/// The `{url, token}` [`write_cli_borrow`] left at `path`, or why the file holds none, in words
/// that follow the file's name.
pub(crate) fn read_borrow(path: &Path) -> std::result::Result<Borrowed, String> {
    let body = std::fs::read_to_string(path).map_err(|e| format!("cannot be read ({e})"))?;
    let doc: Value = serde_json::from_str(&body)
        .map_err(|e| format!("is not the {{url, token}} JSON it should hold ({e})"))?;
    let field = |name: &str| {
        doc.get(name)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string)
            .ok_or_else(|| format!("holds no `{name}`"))
    };
    let token = field("token")?;
    let url = field("url")?.trim_end_matches('/').to_string();
    Ok(Borrowed { url, token })
}

/// Whether the git work tree at `repo` tracks `path` (relative to `repo`), a skip-worktree mark
/// included: it is in the index all the same. `false` where git cannot be run or `repo` is not
/// in a work tree, which is where [`write_persistent`] writes as it always has.
pub fn git_tracks(repo: &Path, path: &str) -> bool {
    std::process::Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["ls-files", "--error-unmatch", "--", path])
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

// ISS-1193: `info/exclude` hides only untracked files, so a tracked `.mcp.json` written with the bearer is a credential the next `git commit -a` publishes; no untracked place Claude Code reads stays out of a confined session's view (`~/.claude.json` is mounted writable), so the runner refuses rather than moving the token there, and a master pane gets `forge` from its owner-only session config (`master_session.rs`)
/// Why the `forge` server is not written into a checkout that tracks its `.mcp.json`, and what
/// the operator does about it.
fn tracked_refusal(path: &Path) -> Error {
    Error::Other(format!(
        "{} is tracked by this checkout's git, so the runner does not write the `forge` server's \
         credential into it: a tracked file is committed and pushed with it, and an `info/exclude` \
         line hides only untracked files. Nothing was written. To give `claude` run by hand in \
         this folder the `forge` server, stop tracking the file (`git rm --cached .mcp.json`, \
         ignore it, commit), then re-provision. A master pane started here is handed the \
         `forge` server in its own session config instead.",
        path.display()
    ))
}

#[cfg(test)]
mod borrowed_token_tests {
    use super::*;

    fn dir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("borrowed-token-{}", uuid_like()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn uuid_like() -> String {
        format!("{}-{}", std::process::id(), uuid::Uuid::new_v4())
    }

    #[test]
    fn a_pane_with_no_borrow_reads_none() {
        assert_eq!(borrowed_credential_from(None, None, None).unwrap(), None);
    }

    #[test]
    fn the_written_checkout_credential_is_the_token_read_back() {
        let path = dir().join("forge-cli.json");
        write_cli_borrow_at(&path, "https://core/", Some("tok-1")).unwrap();
        let got =
            borrowed_credential_from(Some(path.clone().into_os_string()), None, None).unwrap();
        assert_eq!(
            got,
            Some(Borrowed {
                url: "https://core".into(),
                token: "tok-1".into()
            }),
            "the token comes back with the core it was minted by"
        );
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_borrow_naming_a_missing_or_tokenless_file_is_refused_by_path() {
        let d = dir();
        let missing = d.join("missing.json");
        let err = borrowed_credential_from(Some(missing.clone().into_os_string()), None, None)
            .unwrap_err();
        assert!(
            err.to_string().contains(&missing.display().to_string()),
            "{err}"
        );
        let empty = d.join("empty.json");
        std::fs::write(&empty, r#"{"url":"https://core"}"#).unwrap();
        let err = borrowed_credential_from(Some(empty.into_os_string()), None, None).unwrap_err();
        assert!(err.to_string().contains("holds no `token`"), "{err}");
        let urlless = d.join("urlless.json");
        assert!(
            !err.to_string().contains("CHECKOUT_CREDENTIAL_MOVED"),
            "a path that is no master's names a move: {err}"
        );
        std::fs::write(&urlless, r#"{"token":"tok-1"}"#).unwrap();
        let err = borrowed_credential_from(Some(urlless.into_os_string()), None, None).unwrap_err();
        assert!(err.to_string().contains("holds no `url`"), "{err}");
        std::fs::remove_dir_all(d).unwrap();
    }
}

#[cfg(test)]
mod moved_borrow_tests {
    use super::*;

    const ID: &str = "d1bb4907-0000-4000-8000-000000000009";

    #[test]
    fn a_pane_handed_a_path_the_runner_moved_is_told_the_new_path_and_the_call_that_re_places_it() {
        let base = std::env::temp_dir().join(format!("moved-borrow-{}", uuid::Uuid::new_v4()));
        let old = legacy_cli_borrow_path_in(&base, "forge");
        let moved = cli_borrow_path_in(&base, ID);
        write_cli_borrow_at(&moved, "https://core", Some("tok")).unwrap();
        let err = borrowed_credential_from(Some(old.clone().into_os_string()), Some(ID), None)
            .unwrap_err()
            .to_string();
        for want in [
            "CHECKOUT_CREDENTIAL_MOVED",
            &old.display().to_string(),
            &moved.display().to_string(),
            "`forge-runner master kill forge`",
            &format!("`FORGE_BORROW_FROM={}`", moved.display()),
        ] {
            assert!(err.contains(want), "the refusal names no {want}: {err}");
        }
        assert!(!err.contains("tok"), "{err}");
        let unknown = borrowed_credential_from(Some(old.into_os_string()), None, None)
            .unwrap_err()
            .to_string();
        assert!(unknown.contains("re-provision the checkout"), "{unknown}");
        std::fs::remove_dir_all(&base).unwrap();
    }
}

#[cfg(test)]
mod refreshable_bearer_tests {
    use super::*;

    fn dir() -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "refreshable-bearer-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn helper_output(config: &Path) -> Value {
        let doc: Value = serde_json::from_str(&std::fs::read_to_string(config).unwrap()).unwrap();
        let forge = &doc["mcpServers"]["forge"];
        assert!(
            forge["headers"].get("Authorization").is_none(),
            "a refreshable session's config still holds a bearer of its own: {forge}"
        );
        let helper = forge["headersHelper"].as_str().expect("no headersHelper");
        let out = std::process::Command::new("sh")
            .args(["-c", helper])
            .output()
            .unwrap();
        assert!(out.status.success(), "the helper failed: {out:?}");
        serde_json::from_slice(&out.stdout).unwrap()
    }

    #[test]
    fn a_resident_sessions_helper_reads_the_bearer_of_the_turn_written_last() {
        let d = dir();
        let made = write_refreshable_in(&d, "https://core.example/", "tok-one", "proj", "s1", None)
            .unwrap();
        assert_eq!(
            helper_output(&made.config)["Authorization"],
            "Bearer tok-one"
        );
        refresh_bearer(&made.bearer_dir, "tok-two").unwrap();
        assert_eq!(
            helper_output(&made.config)["Authorization"],
            "Bearer tok-two",
            "the helper still reads the token of the turn before"
        );
        let doc: Value =
            serde_json::from_str(&std::fs::read_to_string(&made.config).unwrap()).unwrap();
        assert_eq!(
            doc["mcpServers"]["forge"]["headers"]["X-Forge-Project-Slug"],
            "proj"
        );
        assert_eq!(
            doc["mcpServers"]["forge"]["url"],
            "https://core.example/mcp"
        );
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn a_fixed_sessions_config_holds_its_one_bearer() {
        let d = dir();
        let path = write_in(
            &d,
            "https://core.example",
            ForgeBearer::Fixed("tok-one"),
            "proj",
            "s1",
            None,
        )
        .unwrap();
        let doc: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(
            doc["mcpServers"]["forge"]["headers"]["Authorization"],
            "Bearer tok-one"
        );
        assert!(doc["mcpServers"]["forge"].get("headersHelper").is_none());
        std::fs::remove_dir_all(d).unwrap();
    }
}

#[cfg(test)]
mod master_session_tests;
#[cfg(test)]
mod persistent_tests;
