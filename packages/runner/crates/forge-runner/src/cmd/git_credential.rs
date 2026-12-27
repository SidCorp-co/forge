//! `forge-runner git-credential <get|store|erase|probe>` — a git credential helper.
//!
//! Git speaks this over stdin/stdout: `key=value` lines, a blank line, and for
//! `get` the same shape back. It is invoked as a subprocess of every fetch and
//! push, which is exactly why the credential is fetched per call instead of
//! written to disk — an installation token expires in an hour, and a job can
//! run longer than one.
//!
//! `store` and `erase` must succeed doing nothing. Git calls them after every
//! `get`, and a helper that errors there turns a working clone into a failing
//! one for no reason.
//!
//! `probe` is the same lookup as `get` that never prints the password (ISS-2133).

use std::io::{BufRead, Write};

use clap::Args as ClapArgs;
use runner_platform::config::Config;
use runner_platform::cred_store;
use runner_transport::{git_credential, CoreClient};

use super::Ctx;
use runner_platform::clock::rfc3339_ms;

#[derive(ClapArgs)]
pub struct Args {
    /// The git credential operation: `get`, `store`, `erase` or `probe`. To check by hand whether
    /// the helper answers, for whom and until when, use `probe`: same stdin protocol and same
    /// lookup as `get`, prints protocol, host, username, password_expiry_utc and
    /// `password=held|absent`, never the password. `get` prints the secret to git's pipe and refuses a terminal or a file: do not
    /// run it by hand, its output lands in your transcript.
    pub operation: String,
    /// Ask as the owner-mode channel agent session this runs inside (ISS-765): under its own turn
    /// token, for its own project's repository, never with this box's device token.
    #[arg(long)]
    pub session: bool,
}

pub async fn run(ctx: Ctx, args: Args) -> anyhow::Result<()> {
    let input = read_request()?;
    let probe = args.operation == "probe";
    if args.operation != "get" && !probe {
        return Ok(());
    }
    if !probe {
        if let Some(why) = stdout_refusal(
            std::io::IsTerminal::is_terminal(&std::io::stdout()),
            stdout_is_regular_file(),
        ) {
            eprintln!(
                "forge-runner git-credential: REFUSED `get` prints the password and its stdout is {why}; \
                 git always pipes it. Run it through git, or `git-credential probe` to check the helper by hand: it answers the same lookup without the password"
            );
            return Ok(());
        }
    }
    if args.session {
        let host = field(&input, "host");
        let path = field(&input, "path");
        let protocol = Some(field(&input, "protocol"))
            .filter(|p| !p.is_empty())
            .unwrap_or_else(|| "https".into());
        return match session_grant(&ctx, &host, &path).await {
            Ok(grant) => print_grant(&protocol, &host, &grant, probe),
            Err(e) => {
                eprintln!("forge-runner git-credential --session: {e}");
                absent(probe)
            }
        };
    }
    let host = input
        .iter()
        .find(|(k, _)| k == "host")
        .map(|(_, v)| v.clone())
        .unwrap_or_default();
    let path = input
        .iter()
        .find(|(k, _)| k == "path")
        .map(|(_, v)| v.clone())
        .unwrap_or_default();

    if path.is_empty() {
        eprintln!(
            "forge-runner git-credential: git sent no repository path for {host}; \
             set credential.https://{host}.useHttpPath=true so this helper can tell repositories apart"
        );
        return absent(probe);
    }

    let cfg = Config::load()?;
    let Some(core_url) = ctx.resolve_core_url(&cfg) else {
        eprintln!("forge-runner git-credential: no core URL configured; run `forge-runner login`");
        return absent(probe);
    };
    if let Some(refusal) = relay_host_mismatch(&core_url, &host, &path) {
        eprintln!("forge-runner git-credential: {refusal}");
        return absent(probe);
    }
    let Some(token) = cred_store::load_device_token()? else {
        eprintln!(
            "forge-runner git-credential: this box holds no device token; run `forge-runner login`"
        );
        return absent(probe);
    };

    let client = CoreClient::new(core_url, token);
    match git_credential::ask(&client, &host, &path).await {
        Ok(grant) => print_grant("https", &host, &grant, probe),
        Err(e) => {
            eprintln!("forge-runner git-credential: {e}");
            absent(probe)
        }
    }
}

/// Why `get` may not print here: only a pipe, which is what git reads, is a valid stdout.
fn stdout_refusal(is_terminal: bool, is_file: bool) -> Option<&'static str> {
    if is_terminal {
        Some("a terminal")
    } else if is_file {
        Some("a regular file (a redirect lands the ticket in a log)")
    } else {
        None
    }
}

/// True when stdout is a regular file (`> file`), by fstat on the inherited descriptor.
fn stdout_is_regular_file() -> bool {
    let stdout = std::io::stdout();
    #[cfg(unix)]
    let owned = std::os::fd::AsFd::as_fd(&stdout).try_clone_to_owned();
    #[cfg(windows)]
    let owned = std::os::windows::io::AsHandle::as_handle(&stdout).try_clone_to_owned();
    #[cfg(any(unix, windows))]
    return owned
        .map(|fd| {
            std::fs::File::from(fd)
                .metadata()
                .map(|m| m.is_file())
                .unwrap_or(false)
        })
        .unwrap_or(false);
    #[cfg(not(any(unix, windows)))]
    false
}

/// What a probe prints when the helper has no answer: the password is absent, the reason is on stderr.
fn absent(probe: bool) -> anyhow::Result<()> {
    if probe {
        println!("password=absent");
    }
    Ok(())
}

fn field(input: &[(String, String)], key: &str) -> String {
    input
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.clone())
        .unwrap_or_default()
}

/// The grant in git's helper shape, for the protocol and host git asked about.
fn print_grant(
    protocol: &str,
    host: &str,
    grant: &git_credential::GitCredentialGrant,
    probe: bool,
) -> anyhow::Result<()> {
    let mut out = std::io::stdout().lock();
    writeln!(out, "protocol={protocol}")?;
    writeln!(out, "host={host}")?;
    writeln!(out, "username={}", grant.username)?;
    if probe {
        writeln!(out, "password=held")?;
    } else {
        writeln!(out, "password={}", grant.password)?;
    }
    if let Some(unix) = grant.expires_at.as_deref().and_then(parse_rfc3339_unix) {
        writeln!(out, "password_expiry_utc={unix}")?;
    }
    out.flush()?;
    Ok(())
}

/// The session's turn token: `$FORGE_PAT`, or a resident session's bearer file, which holds it as
/// the `Authorization` header its MCP server sends.
fn session_token() -> anyhow::Result<String> {
    if let Some(pat) = std::env::var("FORGE_PAT").ok().filter(|v| !v.is_empty()) {
        return Ok(pat);
    }
    let file = std::env::var("FORGE_SESSION_BEARER_FILE")
        .ok()
        .filter(|v| !v.is_empty())
        .ok_or_else(|| {
            anyhow::anyhow!(
                "this session holds no turn token ($FORGE_PAT or $FORGE_SESSION_BEARER_FILE); --session runs only inside an owner-mode channel agent's session"
            )
        })?;
    let body = std::fs::read_to_string(&file)
        .map_err(|e| anyhow::anyhow!("the session's bearer file {file} cannot be read: {e}"))?;
    let header: serde_json::Value = serde_json::from_str(&body)
        .map_err(|e| anyhow::anyhow!("the session's bearer file {file} is not JSON: {e}"))?;
    header
        .get("Authorization")
        .and_then(|v| v.as_str())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::to_string)
        .ok_or_else(|| anyhow::anyhow!("the session's bearer file {file} names no Bearer token"))
}

/// A credential for `host`/`path`, asked of core as this session (ISS-765).
pub async fn session_grant(
    ctx: &Ctx,
    host: &str,
    path: &str,
) -> anyhow::Result<git_credential::GitCredentialGrant> {
    if path.is_empty() {
        anyhow::bail!(
            "git sent no repository path for {host}; credential.useHttpPath=true is how this helper tells repositories apart"
        );
    }
    let project = std::env::var("FORGE_PROJECT_ID")
        .ok()
        .filter(|v| !v.is_empty())
        .ok_or_else(|| anyhow::anyhow!("this session names no project ($FORGE_PROJECT_ID)"))?;
    let cfg = Config::load()?;
    let core_url = ctx
        .resolve_core_url(&cfg)
        .ok_or_else(|| anyhow::anyhow!("no core URL configured for this session"))?;
    if let Some(refusal) = relay_host_mismatch(&core_url, host, path) {
        anyhow::bail!("{refusal}");
    }
    let client = CoreClient::new(core_url, session_token()?);
    Ok(git_credential::ask_session(&client, &project, host, path).await?)
}

/// The authority of a URL or git `host` value, lowercased, with a default HTTPS port dropped.
fn authority_of(url: &str) -> String {
    let rest = url.trim().split_once("://").map_or(url.trim(), |(_, r)| r);
    let authority = rest.split('/').next().unwrap_or("");
    let authority = authority.rsplit('@').next().unwrap_or(authority);
    let lower = authority.to_ascii_lowercase();
    lower
        .strip_suffix(":443")
        .map(str::to_string)
        .unwrap_or(lower)
}

/// Whether git's `path` is a request through a Forge relay (`.../api/git/<host>/<owner>/<repo>`).
fn is_relay_path(path: &str) -> bool {
    let p = path.trim_start_matches('/').to_ascii_lowercase();
    p.starts_with("api/git/") || p.contains("/api/git/")
}

/// A relay request (`api/git/` path) for a host other than the one this helper's core answers on
/// is refused by name before anything is sent: the device credential belongs to `core_url`'s core
/// alone, and another core would answer with a refusal naming the wrong cause (ISS-2055). A
/// request that is not a relay request (git asking about a forge host directly) is not judged here.
fn relay_host_mismatch(core_url: &str, host: &str, path: &str) -> Option<String> {
    if !is_relay_path(path) {
        return None;
    }
    let core_host = authority_of(core_url);
    let asked = authority_of(host);
    if core_host == asked {
        return None;
    }
    let config = Config::path()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|_| "config.toml".into());
    Some(format!(
        "REFUSED git asked about the Forge relay on {asked} (path {path}), but this helper's core_url is {core_url} (host {core_host}), read from {config}; \
         nothing was sent, so no device credential left this box. Run git with the config of the box whose core serves {asked}: \
         `forge-runner bind` this checkout again with that runner, which writes its config directory into the checkout's helper, or point FORGE_RUNNER_CONFIG_DIR at it for one command"
    ))
}

/// Read git's `key=value` request until the terminating blank line or EOF.
fn read_request() -> anyhow::Result<Vec<(String, String)>> {
    let mut pairs = Vec::new();
    let stdin = std::io::stdin();
    for line in stdin.lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            break;
        }
        if let Some((k, v)) = line.split_once('=') {
            pairs.push((k.trim().to_string(), v.trim().to_string()));
        }
    }
    Ok(pairs)
}

/// `2026-09-08T16:04:05Z` → unix seconds.
fn parse_rfc3339_unix(s: &str) -> Option<i64> {
    rfc3339_ms(s).map(|ms| ms.div_euclid(1000))
}

#[cfg(test)]
mod tests {
    use super::*;

    const RELAY: &str = "api/git/gitlab.com/thanhnguyen21/sidchat.git";

    #[test]
    fn get_is_refused_on_a_terminal_or_a_file_and_answers_on_a_pipe() {
        assert!(stdout_refusal(true, false).unwrap().contains("terminal"));
        assert!(stdout_refusal(false, true)
            .unwrap()
            .contains("regular file"));
        assert!(stdout_refusal(false, false).is_none());
    }

    #[test]
    fn a_relay_request_for_another_core_is_refused_naming_both_hosts() {
        let m = relay_host_mismatch(
            "https://forge-beta-api.sidcorp.co",
            "forge-dev-api.sidcorp.co",
            RELAY,
        )
        .expect("refused");
        assert!(m.contains("forge-dev-api.sidcorp.co") && m.contains("forge-beta-api.sidcorp.co"));
        assert!(m.contains("forge-runner bind") && m.contains("config.toml"));
    }

    #[test]
    fn a_relay_request_for_its_own_core_goes_on() {
        for core in [
            "https://Forge-Dev-API.sidcorp.co",
            "https://forge-dev-api.sidcorp.co:443/",
        ] {
            assert!(relay_host_mismatch(core, "forge-dev-api.sidcorp.co", RELAY).is_none());
        }
        assert!(relay_host_mismatch(
            "https://forge-dev-api.sidcorp.co/base",
            "forge-dev-api.sidcorp.co",
            &format!("base/{RELAY}")
        )
        .is_none());
    }

    #[test]
    fn a_direct_host_request_is_not_judged() {
        assert!(relay_host_mismatch(
            "https://forge-beta-api.sidcorp.co",
            "github.com",
            "acme/api.git"
        )
        .is_none());
    }
}
