use super::*;

/// Age past which a PER-JOB MCP config left behind by a crashed daemon is removed.
pub(crate) const MCP_CONFIG_MAX_AGE: std::time::Duration =
    std::time::Duration::from_secs(24 * 60 * 60);

/// The `forge-master-mcp-` prefix, which is what tells a per-PROJECT session
/// config apart from a per-job one in the shared directory.
pub(crate) const SESSION_PREFIX: &str = "forge-master-mcp-";

pub(crate) fn sweep_stale(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if entry
            .file_name()
            .to_string_lossy()
            .starts_with(SESSION_PREFIX)
        {
            continue;
        }
        let stale = entry
            .metadata()
            .and_then(|m| m.modified())
            .map(|t| t.elapsed().is_ok_and(|age| age > MCP_CONFIG_MAX_AGE))
            .unwrap_or(false);
        if stale {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// Every session config a pane of this box may have been started with, for a reader looking for
/// its own pane's (REQ-163): the master's for `slug`, then each job pane's, newest first. Which
/// one a pane holds is not known from inside it, so the reader takes a relay entry only where its
/// ticket names the pane's own project.
pub fn pane_session_paths(slug: Option<&str>) -> Vec<PathBuf> {
    pane_session_paths_in(&mcp_read_dir(), slug)
}

pub(crate) fn pane_session_paths_in(dir: &Path, slug: Option<&str>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = slug.map(|s| session_path_in(dir, s)).into_iter().collect();
    let mut jobs: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            name.starts_with(JOB_SESSION_PREFIX) && name.ends_with(".json")
        })
        .map(|e| {
            let at = e
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(std::time::UNIX_EPOCH);
            (at, e.path())
        })
        .collect();
    jobs.sort_by_key(|j| std::cmp::Reverse(j.0));
    out.extend(jobs.into_iter().map(|(_, p)| p));
    out
}

/// Where the session configs live, for a message that names the path an
/// operator has to make writable.
pub fn session_dir() -> PathBuf {
    mcp_read_dir()
}

/// The file this box writes one project's session MCP servers to.
///
/// What an operator asks after being told an integration is delivered is *where*, and the answer
/// is not the checkout's `.mcp.json` — that holds the `forge` server and nothing else, which is
/// the reading that cost ISS-1191's reporter three wrong conclusions. The surface that says
/// delivered names this path.
pub fn session_path(slug: &str) -> PathBuf {
    session_path_in(&mcp_read_dir(), slug)
}

/// `~/.config/forge-runner/mcp/`, for a reader: resolved as [`runner_platform::config::Config::path`]
/// resolves, and created by nobody.
pub(crate) fn mcp_read_dir() -> PathBuf {
    runner_platform::config::Config::path()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))
        .unwrap_or_else(unresolved_base)
        .join("mcp")
}

/// Where the configs go when no config dir resolves at all.
pub(crate) fn unresolved_base() -> PathBuf {
    std::env::temp_dir().join("forge-runner")
}

/// Dedicated folder for the runner's per-job MCP configs, for a writer:
/// `~/.config/forge-runner/mcp/`, created on demand, best-effort `0700`.
pub(crate) fn mcp_config_dir() -> PathBuf {
    let base = match runner_platform::config::base_dir() {
        Ok(base) => base,
        // A test build's refusal is the test's to answer, never a shared
        // `<tmp>/forge-runner` every test process writes into (ISS-1344).
        Err(_) => unresolved_base(),
    };
    let dir = base.join("mcp");
    let _ = std::fs::create_dir_all(&dir);
    restrict_dir_perms(&dir);
    dir
}

pub fn write_session(
    slug: &str,
    servers: &serde_json::Map<String, Value>,
) -> Result<Option<PathBuf>> {
    write_session_in(&mcp_config_dir(), slug, servers)
}

pub(crate) fn write_session_in(
    dir: &Path,
    slug: &str,
    servers: &serde_json::Map<String, Value>,
) -> Result<Option<PathBuf>> {
    let path = session_path_in(dir, slug);
    if servers.is_empty() {
        clear_session_in(dir, slug)?;
        return Ok(None);
    }
    write_servers_at(&path, servers)?;
    Ok(Some(path))
}

/// The document a session config holds, put at `path` owner-only and whole or not at all. The
/// one writer behind a master pane's config and a job pane's, so the two cannot differ in what a
/// pane is handed or in who can read the credentials inside it.
pub(crate) fn write_servers_at(
    path: &Path,
    servers: &serde_json::Map<String, Value>,
) -> Result<()> {
    let doc = serde_json::json!({ "mcpServers": Value::Object(servers.clone()) });
    let body = serde_json::to_string_pretty(&doc).map_err(|e| Error::Other(e.to_string()))?;
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    write_owner_only(&tmp, &body)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

pub fn write_job_session_in(
    dir: &Path,
    pane: &str,
    servers: &serde_json::Map<String, Value>,
) -> Result<Option<PathBuf>> {
    if servers.is_empty() {
        return Ok(None);
    }
    sweep_stale(dir);
    let path = job_session_path_in(dir, pane);
    write_servers_at(&path, servers)?;
    Ok(Some(path))
}

/// Remove what [`write_job_session`] wrote for this pane; a pane it wrote nothing for is not an
/// error.
pub fn clear_job_session(pane: &str) -> Result<()> {
    clear_job_session_in(&mcp_config_dir(), pane)
}

pub(crate) fn clear_job_session_in(dir: &Path, pane: &str) -> Result<()> {
    for path in [job_session_path_in(dir, pane), job_brief_path_in(dir, pane)] {
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(Error::Other(format!("{}: {e}", path.display()))),
        }
    }
    Ok(())
}

/// Write the brief a job pane's agent is started with, owner-only, and answer where it is.
///
/// The pane's shell reads it into the agent's launch argument and removes it, so the brief is the
/// session's first user turn rather than text pasted at its prompt; what is left behind by a pane
/// that never started is removed by [`clear_job_session`] or the age sweep.
pub fn write_job_brief_in(dir: &Path, pane: &str, brief: &str) -> Result<PathBuf> {
    if brief.trim().is_empty() {
        return Err(Error::Other(format!(
            "{pane}: the job's brief is empty, and a pane started without one waits at its prompt \
for an instruction nobody will type"
        )));
    }
    std::fs::create_dir_all(dir)?;
    let path = job_brief_path_in(dir, pane);
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    write_owner_only(&tmp, brief)?;
    std::fs::rename(&tmp, &path)?;
    Ok(path)
}

pub(crate) fn job_brief_path_in(dir: &Path, pane: &str) -> PathBuf {
    dir.join(format!(
        "{JOB_SESSION_PREFIX}{}.brief.md",
        sanitize_slug(pane)
    ))
}

/// Where a job pane's config lives, off the pane name alone, which the job's record carries
/// across a restart.
pub(crate) fn job_session_path_in(dir: &Path, pane: &str) -> PathBuf {
    dir.join(format!("{JOB_SESSION_PREFIX}{}.json", sanitize_slug(pane)))
}

/// A job pane's config, which the 24-hour age sweep removes where a crashed daemon left one: it
/// is read once, when the pane's agent starts.
pub(crate) const JOB_SESSION_PREFIX: &str = "forge-job-mcp-";

pub fn sweep_orphaned_sessions(active_slugs: &[String]) -> Result<Vec<(PathBuf, String)>> {
    sweep_orphaned_sessions_in(&mcp_config_dir(), active_slugs)
}

pub(crate) fn sweep_orphaned_sessions_in(
    dir: &Path,
    active_slugs: &[String],
) -> Result<Vec<(PathBuf, String)>> {
    let keep: std::collections::HashSet<String> =
        active_slugs.iter().map(|s| sanitize_slug(s)).collect();
    let mut left = Vec::new();
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        // A directory that is not there holds no orphans, which is the state a
        // box that has never written one is in.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(left),
        Err(e) => return Err(Error::Io(e)),
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(rest) = name.strip_prefix(SESSION_PREFIX) else {
            continue;
        };
        let Some(slug) = rest.strip_suffix(".json") else {
            continue;
        };
        if keep.contains(slug) {
            continue;
        }
        if let Err(e) = std::fs::remove_file(entry.path()) {
            left.push((entry.path(), e.to_string()));
        }
    }
    Ok(left)
}

pub fn clear_session(slug: &str) -> Result<()> {
    clear_session_in(&mcp_config_dir(), slug)
}

pub(crate) fn clear_session_in(dir: &Path, slug: &str) -> Result<()> {
    match std::fs::remove_file(session_path_in(dir, slug)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(Error::Io(e)),
    }
}

/// What a sweep finds when it compares a LIVE pane's session file with what
/// core resolves now.
#[derive(Debug, PartialEq, Eq)]
pub enum SessionConfigRead {
    Matches,
    Differs,
    /// The file exists and cannot be read (a permission fault, bytes that are
    /// not UTF-8). Not "absent": nothing was established about its contents,
    /// so it may be neither called matching nor rewritten over.
    Unreadable(String),
}

/// The servers the session file declares, compared with what core declares now,
/// a relay ticket's rotation aside ([`same_servers`]).
///
/// The comparison a sweep makes against a LIVE pane: a pane carries the MCP
/// configuration it was started with and cannot be told a new one, so the only
/// question worth asking is whether the file it was given still declares the
/// servers core declares now. Core signs a fresh relay ticket on every answer,
/// so comparing the bytes read every pane with a relayed server as stale
/// (ISS-610).
pub fn read_session_config(
    slug: &str,
    servers: &serde_json::Map<String, Value>,
) -> SessionConfigRead {
    read_session_config_in(&mcp_read_dir(), slug, servers)
}

pub(crate) fn read_session_config_in(
    dir: &Path,
    slug: &str,
    servers: &serde_json::Map<String, Value>,
) -> SessionConfigRead {
    let path = session_path_in(dir, slug);
    let on_disk = match std::fs::read_to_string(&path) {
        Ok(text) => Some(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => {
            return SessionConfigRead::Unreadable(format!("{}: {e}", path.display()));
        }
    };
    let matches = match on_disk {
        // No file and nothing to declare: a pane started with no `--mcp-config`
        // is exactly what this project asks for.
        None => servers.is_empty(),
        Some(text) => {
            session_servers(&text).is_some_and(|on_disk| carries_declared(&on_disk, servers))
        }
    };
    if matches {
        SessionConfigRead::Matches
    } else {
        SessionConfigRead::Differs
    }
}

/// Whether a master's session file declares what core declares, a relay ticket's rotation and the
/// `forge` server [`write_master_session`] adds over a tracked `.mcp.json` aside. Over a project
/// declaring nothing, only a file holding that `forge` server alone matches: `write_session`
/// writes none otherwise.
pub fn carries_declared(
    on_disk: &serde_json::Map<String, Value>,
    declared: &serde_json::Map<String, Value>,
) -> bool {
    let mut rest = on_disk.clone();
    let added = !declared.contains_key(FORGE_SERVER) && rest.remove(FORGE_SERVER).is_some();
    if declared.is_empty() {
        return added && rest.is_empty();
    }
    same_servers(&rest, declared)
}

/// The `mcpServers` map a session config document holds, or `None` where the
/// text is not the document [`write_session`] writes.
///
/// Takes the TEXT and not a path, so a caller that has already read the file
/// judges the bytes it read. [`read_session_config`] reads by path, and the master
/// sweep writes that file whenever it places a pane, so two reads of one path can
/// answer about two different files (ISS-1191). `None` and a map that
/// differs are also two answers here rather than one: a pane started from a
/// document this cannot parse carries nothing, which is not the same as
/// carrying something else.
pub fn session_servers(text: &str) -> Option<serde_json::Map<String, Value>> {
    let doc: Value = serde_json::from_str(text).ok()?;
    match doc.get("mcpServers") {
        Some(Value::Object(map)) => Some(map.clone()),
        _ => None,
    }
}

pub(crate) fn session_path_in(dir: &Path, slug: &str) -> PathBuf {
    dir.join(format!("forge-master-mcp-{}.json", sanitize_slug(slug)))
}

/// Sanitize a project slug into a filesystem-safe token. Non `[A-Za-z0-9_-]`
/// chars become `-`; an empty / all-stripped slug falls back to `default`, so
/// the runner still resolves to a single stable path.
pub(crate) fn sanitize_slug(slug: &str) -> String {
    let cleaned: String = slug
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('-');
    if trimmed.is_empty() {
        "default".to_string()
    } else {
        trimmed.to_string()
    }
}

#[cfg(test)]
mod brief_tests {
    use super::*;

    struct Scratch(PathBuf);
    impl Scratch {
        fn new() -> Self {
            static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
            let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!("forge-brief-{}-{n}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_launch_prompt_carries_the_brief_byte_for_byte_and_removes_its_file() {
        let dir = Scratch::new();
        let brief = "## Dispatched\nquote ' double \" dollar $HOME tick `id` back \\ end";
        let path = write_job_brief_in(dir.path(), "forge-job-x", brief).unwrap();
        let prelude = crate::terminal::first_turn_prelude(&path);
        let out = std::process::Command::new("sh")
            .args(["-c", &format!("{prelude}printf %s \"$p\"")])
            .output()
            .unwrap();
        assert!(out.status.success(), "{out:?}");
        assert_eq!(String::from_utf8(out.stdout).unwrap(), brief);
        assert!(!path.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_brief_that_cannot_be_read_ends_the_pane_naming_it_instead_of_starting_an_idle_agent() {
        let dir = Scratch::new();
        let path = dir.path().join("forge-job-mcp-gone.brief.md");
        let prelude = crate::terminal::first_turn_prelude(&path);
        let out = std::process::Command::new("sh")
            .args(["-c", &format!("{prelude}echo started")])
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(66));
        assert!(out.stdout.is_empty());
        assert!(String::from_utf8_lossy(&out.stderr).contains("forge-job-mcp-gone.brief.md"));
    }

    #[test]
    fn an_empty_brief_is_refused_before_a_pane_is_started() {
        let dir = Scratch::new();
        let err = write_job_brief_in(dir.path(), "forge-job-x", "  \n").unwrap_err();
        assert!(err.to_string().contains("brief is empty"), "{err}");
    }

    #[test]
    fn a_released_job_takes_an_unread_brief_with_it() {
        let dir = Scratch::new();
        let path = write_job_brief_in(dir.path(), "forge-job-x", "go").unwrap();
        clear_job_session_in(dir.path(), "forge-job-x").unwrap();
        assert!(!path.exists());
    }
}

#[cfg(test)]
mod read_tests {
    use super::*;

    fn servers() -> serde_json::Map<String, Value> {
        let mut m = serde_json::Map::new();
        m.insert("forge".into(), serde_json::json!({"command": "x"}));
        m
    }

    #[test]
    fn an_absent_file_over_nothing_declared_matches_and_over_servers_differs() {
        let dir = std::env::temp_dir().join(format!("forge-sess-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(
            read_session_config_in(&dir, "p", &serde_json::Map::new()),
            SessionConfigRead::Matches
        );
        assert_eq!(
            read_session_config_in(&dir, "p", &servers()),
            SessionConfigRead::Differs
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_live_panes_file_matches_a_fresh_relay_ticket_and_differs_from_a_changed_server() {
        use crate::mcp::config::identity::tests::{server, ticket};
        let dir = std::env::temp_dir().join(format!("forge-sess-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let url = "https://forge.example/api/mcp-relay/b1";
        let one = |url: &str, t: &str| {
            let mut m = serde_json::Map::new();
            m.insert("autoflow".into(), server(url, "http", t));
            m
        };
        write_session_in(&dir, "p", &one(url, &ticket("b1", 0, 86_400))).unwrap();
        let fresh = ticket("b1", 60, 86_460);
        assert_eq!(
            read_session_config_in(&dir, "p", &one(url, &fresh)),
            SessionConfigRead::Matches
        );
        assert_eq!(
            read_session_config_in(&dir, "p", &one("https://other.example/b1", &fresh)),
            SessionConfigRead::Differs
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_file_that_cannot_be_read_is_unreadable_and_never_matches() {
        let dir = std::env::temp_dir().join(format!("forge-sess-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        // Not valid UTF-8: read_to_string fails with something other than NotFound.
        std::fs::write(session_path_in(&dir, "p"), [0xff, 0xfe, 0x00]).unwrap();
        let got = read_session_config_in(&dir, "p", &serde_json::Map::new());
        assert!(
            matches!(got, SessionConfigRead::Unreadable(_)),
            "an unreadable session file read as {got:?}"
        );
        let _ = std::fs::remove_dir_all(dir);
    }
}
