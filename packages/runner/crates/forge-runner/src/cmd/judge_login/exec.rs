//! `forge-runner judge-exec <profile> --actor <a> | --service <s> -- <command>`: run one command
//! with a testing secret or a signed-in session, without the judge holding the value (ISS-2322).
//!
//! The one secret is read as `judge-login` reads it (same door, same declared run, same audit) and
//! is spent inside this process: a service's credential goes to the child's environment as it is, an
//! actor's signs in first and only the session does. Nothing is written to a file, the value is never
//! an argument of the command, and what the child prints is passed on with every form of the value
//! replaced by [`REDACTED`].

use std::collections::BTreeSet;
use std::process::Stdio;

use base64::Engine as _;
use clap::Args as ClapArgs;
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use super::{environment_named, named_choice, secret_of, session, Choice};
use crate::cmd::Ctx;

pub(crate) const REDACTED: &str = "[redacted]";
/// A part of a secret shorter than this is not replaced: it would blank ordinary output.
const MIN_NEEDLE: usize = 4;
/// The keys of a secret's object that say where and how to sign in, never a credential.
const NOT_SECRET: [&str; 10] = [
    "kind",
    "host",
    "port",
    "url",
    "endpoint",
    "protocol",
    "loginRoute",
    "tokenPath",
    "signInOrigin",
    "storageOrigin",
];

/// Run one command with a testing service's credential or an actor's signed-in session. A service
/// sets `FORGE_SECRET` (and `FORGE_SECRET_<KEY>` per key of an object); an actor sets
/// `FORGE_SESSION_HEADER`, `FORGE_SESSION_TOKEN` or `FORGE_SESSION_COOKIE`, and
/// `FORGE_SESSION_ORIGIN`. Read them inside the command (`sh -c '… "$FORGE_SECRET"'`). What the
/// command prints has the value replaced.
#[derive(ClapArgs)]
pub struct Args {
    /// The testing profile the environment you judge names.
    pub profile: String,
    /// Sign in as this actor and hand the command the session.
    #[arg(long, conflicts_with = "service", required_unless_present = "service")]
    pub actor: Option<String>,
    /// Hand the command this service's credential.
    #[arg(long)]
    pub service: Option<String>,
    /// Also set NAME to the value (or token or cookie), or NAME=KEY to one key of it. Repeatable.
    #[arg(long = "as", value_name = "NAME[=KEY]")]
    pub as_vars: Vec<String>,
    /// Write the value (an actor's: the header line) to the command's standard input, as
    /// `curl -H @-` reads it, so it is never an argument.
    #[arg(long)]
    pub stdin: bool,
    /// The run to read as; default `self`, the run declared over this checkout.
    #[arg(long, default_value = "self")]
    pub run: String,
    /// The environment to read, for a run over an issue whose work has not landed.
    #[arg(long)]
    pub environment: Option<String>,
    /// The command and its arguments, after `--`.
    #[arg(last = true, required = true)]
    pub command: Vec<String>,
}

/// What the child is given, and what is replaced in what it prints.
pub(crate) struct Handoff {
    env: Vec<(String, String)>,
    stdin: Option<String>,
    needles: Vec<Vec<u8>>,
}

fn env_name(s: &str) -> bool {
    let mut chars = s.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// `--as` as (variable, key), refused by name where the variable is no environment name.
pub(crate) fn as_vars(given: &[String]) -> Result<Vec<(String, Option<String>)>, String> {
    given
        .iter()
        .map(|g| {
            let (name, key) = g
                .split_once('=')
                .map_or((g.as_str(), None), |(n, k)| (n, Some(k.to_string())));
            if env_name(name) {
                Ok((name.to_string(), key))
            } else {
                Err(format!(
                    "--as `{name}` is no environment variable name; nothing was read"
                ))
            }
        })
        .collect()
}

/// Every string of `v` under a key that is not in [`NOT_SECRET`].
fn leaves(v: &Value, key: &str, into: &mut BTreeSet<String>) {
    match v {
        Value::String(s) if !NOT_SECRET.contains(&key) => {
            into.insert(s.clone());
        }
        Value::Object(o) => o.iter().for_each(|(k, v)| leaves(v, k, into)),
        Value::Array(a) => a.iter().for_each(|v| leaves(v, key, into)),
        _ => {}
    }
}

/// Every form of each secret string a command is likely to print it in: as it is, line by line,
/// JSON-escaped, percent-encoded and base64 (alone, and `account:password` as Basic sends it).
fn needles_of(values: impl IntoIterator<Item = String>) -> Vec<Vec<u8>> {
    let mut all = BTreeSet::new();
    for v in values {
        for part in std::iter::once(v.as_str()).chain(v.lines().map(str::trim)) {
            if part.len() < MIN_NEEDLE {
                continue;
            }
            all.insert(part.to_string());
            let quoted = Value::String(part.to_string()).to_string();
            all.insert(quoted[1..quoted.len() - 1].to_string());
            all.insert(percent(part));
            all.insert(base64::engine::general_purpose::STANDARD.encode(part));
            all.insert(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(part));
        }
        // the password inside a connection string
        if let Some(pass) = reqwest::Url::parse(&v).ok().and_then(|u| {
            u.password()
                .filter(|p| p.len() >= MIN_NEEDLE)
                .map(str::to_string)
        }) {
            all.insert(pass);
        }
    }
    all.into_iter().map(String::into_bytes).collect()
}

fn percent(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
                char::from(b).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

/// A service's credential handed over as it is stored.
pub(crate) fn service_handoff(
    value: &str,
    wanted: &[(String, Option<String>)],
    stdin: bool,
) -> Result<Handoff, String> {
    let mut env = vec![("FORGE_SECRET".to_string(), value.to_string())];
    let object = match serde_json::from_str::<Value>(value) {
        Ok(Value::Object(o)) => Some(o),
        _ => None,
    };
    let field = |v: &Value| match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    for (k, v) in object.iter().flatten() {
        let name = k
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() {
                    c.to_ascii_uppercase()
                } else {
                    '_'
                }
            })
            .collect::<String>();
        env.push((format!("FORGE_SECRET_{name}"), field(v)));
    }
    for (name, key) in wanted {
        let given = match key {
            None => value.to_string(),
            Some(k) => object.as_ref().and_then(|o| o.get(k)).map(field).ok_or_else(|| {
                format!("--as {name}={k}: the service's credential holds no key `{k}`; nothing was run")
            })?,
        };
        env.push((name.clone(), given));
    }
    let mut secret = BTreeSet::from([value.to_string()]);
    if let Some(o) = &object {
        leaves(&Value::Object(o.clone()), "", &mut secret);
        let account = ["username", "email", "login", "user"]
            .iter()
            .find_map(|k| o.get(*k).and_then(Value::as_str));
        if let (Some(a), Some(p)) = (account, o.get("password").and_then(Value::as_str)) {
            secret.insert(format!("{a}:{p}"));
        }
    }
    Ok(Handoff {
        env,
        stdin: stdin.then(|| value.to_string()),
        needles: needles_of(secret),
    })
}

/// A session handed over; the password that made it is only ever a needle.
pub(crate) fn session_handoff(
    stored: &str,
    signed_in: &session::Session,
    wanted: &[(String, Option<String>)],
    stdin: bool,
) -> Result<Handoff, String> {
    let header = session::header_line(signed_in).trim_end().to_string();
    let origin = signed_in.at.origin().ascii_serialization();
    let (token, cookie) = session::parts_of(signed_in);
    let mut env = vec![
        ("FORGE_SESSION_HEADER".to_string(), header.clone()),
        ("FORGE_SESSION_ORIGIN".to_string(), origin.clone()),
    ];
    if let Some(t) = &token {
        env.push(("FORGE_SESSION_TOKEN".to_string(), t.clone()));
    }
    if let Some(c) = &cookie {
        env.push(("FORGE_SESSION_COOKIE".to_string(), c.clone()));
    }
    for (name, key) in wanted {
        let given = match key.as_deref() {
            None => token.clone().or_else(|| cookie.clone()),
            Some("token") => token.clone(),
            Some("cookie") => cookie.clone(),
            Some("header") => Some(header.clone()),
            Some("origin") => Some(origin.clone()),
            Some(_) => None,
        }
        .ok_or_else(|| {
            format!(
                "--as {name}: the session holds no `{}` (token, cookie, header, origin); nothing \
                 was run",
                key.as_deref().unwrap_or("token")
            )
        })?;
        env.push((name.clone(), given));
    }
    let mut secret: BTreeSet<String> = session::values_of(signed_in).into_iter().collect();
    secret.insert(stored.to_string());
    if let Ok(o) = serde_json::from_str::<Value>(stored) {
        // the account is named in ordinary results and is no credential
        if let Some(p) = o.get("password").and_then(Value::as_str) {
            secret.insert(p.to_string());
            for k in ["email", "username", "login", "identifier"] {
                if let Some(a) = o.get(k).and_then(Value::as_str) {
                    secret.insert(format!("{a}:{p}"));
                }
            }
        }
    }
    Ok(Handoff {
        env,
        stdin: stdin.then(|| format!("{header}\n")),
        needles: needles_of(secret),
    })
}

/// Take from `held` what can be passed on: every whole match replaced, and a tail that may still
/// become one kept until more arrives (`end`: nothing more will).
pub(crate) fn redact(held: &mut Vec<u8>, needles: &[Vec<u8>], end: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(held.len());
    let mut at = 0;
    while at < held.len() {
        let rest = &held[at..];
        if !end
            && needles
                .iter()
                .any(|n| n.len() > rest.len() && n.starts_with(rest))
        {
            break;
        }
        match needles
            .iter()
            .filter(|n| rest.starts_with(n))
            .map(Vec::len)
            .max()
        {
            Some(len) => {
                out.extend_from_slice(REDACTED.as_bytes());
                at += len;
            }
            None => {
                out.push(rest[0]);
                at += 1;
            }
        }
    }
    held.drain(..at);
    out
}

async fn relay(
    from: impl AsyncRead + Unpin,
    to: &mut (impl AsyncWrite + Unpin),
    needles: &[Vec<u8>],
) -> std::io::Result<()> {
    let mut from = from;
    let mut held = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        let n = from.read(&mut chunk).await?;
        held.extend_from_slice(&chunk[..n]);
        let out = redact(&mut held, needles, n == 0);
        to.write_all(&out).await?;
        to.flush().await?;
        if n == 0 {
            return Ok(());
        }
    }
}

/// Run `command` with what `handoff` holds; its exit code, or 128 + the signal that ended it.
pub(crate) async fn spawn(
    command: &[String],
    handoff: Handoff,
    out: &mut (impl AsyncWrite + Unpin),
    err: &mut (impl AsyncWrite + Unpin),
) -> Result<i32, String> {
    let (program, args) = command.split_first().ok_or("no command after `--`")?;
    let mut child = tokio::process::Command::new(program);
    child
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // no other secret an outer handoff left in this environment reaches the command
    for (name, _) in std::env::vars_os() {
        let name = name.to_string_lossy().into_owned();
        if name.starts_with("FORGE_SECRET") || name.starts_with("FORGE_SESSION_") {
            child.env_remove(name);
        }
    }
    child.envs(handoff.env.iter().map(|(k, v)| (k, v)));
    if handoff.stdin.is_some() {
        child.stdin(Stdio::piped());
    }
    let mut child = child
        .spawn()
        .map_err(|e| format!("the command could not be started ({e})"))?;
    let pipe = child.stdin.take();
    let feed = async {
        if let (Some(mut pipe), Some(value)) = (pipe, handoff.stdin.as_ref()) {
            // a command that exits without reading closes the pipe, which is its own business
            let _ = pipe.write_all(value.as_bytes()).await;
        }
    };
    let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
    let (Some(stdout), Some(stderr)) = (stdout, stderr) else {
        return Err("the command's output could not be read".to_string());
    };
    let (_, a, b) = tokio::join!(
        feed,
        relay(stdout, out, &handoff.needles),
        relay(stderr, err, &handoff.needles)
    );
    a.and(b)
        .map_err(|e| format!("the command's output could not be passed on ({e})"))?;
    let status = child
        .wait()
        .await
        .map_err(|e| format!("the command could not be waited on ({e})"))?;
    #[cfg(unix)]
    if let Some(signal) = std::os::unix::process::ExitStatusExt::signal(&status) {
        return Ok(128 + signal);
    }
    Ok(status.code().unwrap_or(1))
}

/// The handoff for core's answer to the read: a service's value, or the session an actor's signs in.
pub(crate) async fn handoff_of(
    answer: &Value,
    choice: &Choice,
    wanted: &[(String, Option<String>)],
    stdin: bool,
) -> Result<Handoff, String> {
    let stored = secret_of(answer)?;
    match choice {
        Choice::Service(_) => service_handoff(stored, wanted, stdin),
        Choice::Actor(_) => {
            let secret = session::parse_secret(stored)?;
            let deployment = session::deployment_of(answer);
            let url = session::sign_in_url(secret.route(), deployment.as_ref())?;
            let signed_in = session::sign_in(&secret, &url, deployment.as_ref()).await?;
            session_handoff(stored, &signed_in, wanted, stdin)
        }
    }
}

pub async fn run(ctx: Ctx, args: Args) -> anyhow::Result<()> {
    match exec(&ctx, &args).await {
        Ok(code) => std::process::exit(code),
        Err(why) => {
            eprintln!("judge-exec: {why}");
            std::process::exit(2);
        }
    }
}

async fn exec(ctx: &Ctx, args: &Args) -> Result<i32, String> {
    let choice = named_choice(
        &args.profile,
        args.actor.as_deref(),
        args.service.as_deref(),
        &args.run,
    )?;
    let environment = environment_named(args.environment.as_deref())?;
    let wanted = as_vars(&args.as_vars)?;
    let (answer, _) = super::read(
        ctx,
        &args.profile,
        &args.run,
        &choice,
        environment.as_deref(),
    )
    .await?;
    let handoff = handoff_of(&answer, &choice, &wanted, args.stdin).await?;
    spawn(
        &args.command,
        handoff,
        &mut tokio::io::stdout(),
        &mut tokio::io::stderr(),
    )
    .await
}

#[cfg(test)]
mod tests;
