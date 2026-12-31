//! `forge-runner relay <server> [tool]` — call one tool of a project's relayed MCP server from a
//! pane, with the relay ticket the pane was started with (REQ-163).
//!
//! A master that released through a project relay (GetContent 0.38.14) wrote its own client around
//! the header its pane's MCP config holds: the box's own CLI was signed in to another site, and the
//! 830 KB admin bundle was too large for a pane tool call. This is that client, built in. It reads
//! the server's entry from the pane's own MCP config (the master's session config, a job pane's, or
//! the checkout's `.mcp.json`), takes it only where it carries a relay ticket core signed for this
//! pane's project, and only to this box's own core; reads a large argument from a file, so the
//! bundle never passes through a tool call; and names the run it is made in (`x-forge-run`), which
//! the relay passes to the provider as the caller. It never reads the box's PAT or any site login,
//! and prints neither the ticket nor anything core holds: core adds the provider credential.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use clap::Args as ClapArgs;
use runner_platform::config::Config;
use runner_transport::api::EXIT_TAXONOMY;
use runner_workspace::mcp::config::{pane_session_paths, relay_ticket, relay_ticket_project};
use serde_json::{json, Map, Value};

use super::Ctx;

/// What the relay route is mounted under on core (`integration-door/mcp-relay-routes.ts`).
const RELAY_PATH: &str = "/api/mcp-relay/";
/// The MCP revision this client opens a session with; the provider answers the one it speaks.
const PROTOCOL: &str = "2025-06-18";

#[derive(ClapArgs)]
#[command(after_help = EXIT_TAXONOMY)]
pub struct Args {
    /// The relayed MCP server's name in this pane's config, e.g. `autoflow_production`.
    pub server: String,

    /// The tool to call, e.g. `publish_app_version`. Left out, the server's tools are listed.
    pub tool: Option<String>,

    /// A string argument, repeatable: `name=value`, or `name=@path` for a file's whole text, of any
    /// size the relay takes (an app bundle): the runner reads it, no tool call carries it.
    #[arg(short = 'f', long = "field")]
    pub fields: Vec<String>,

    /// A JSON argument, repeatable: `name=<json>`, or `name=@path` for a JSON file.
    #[arg(short = 'j', long = "json")]
    pub json: Vec<String>,

    /// The whole arguments object: inline JSON, `@path`, or `-` for stdin. `-f` and `-j` add to it.
    #[arg(long)]
    pub arguments: Option<String>,

    /// The MCP config to take the server from. Default: this pane's own.
    #[arg(long)]
    pub mcp_config: Option<PathBuf>,

    /// Seconds to wait for the provider's answer to one message.
    #[arg(long, default_value_t = 300)]
    pub timeout: u64,
}

/// A relayed server as this pane's config holds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RelayEntry {
    pub url: String,
    /// The `Authorization` value: the relay ticket, sent to core only.
    pub authorization: String,
    pub from: PathBuf,
}

/// A refusal before anything is sent: its code and sentence.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Refused {
    pub code: &'static str,
    pub message: String,
}

fn refused(code: &'static str, message: String) -> Refused {
    Refused { code, message }
}

/// The configs this pane may have been started with, in the order they are read.
pub(crate) fn pane_configs(
    explicit: Option<&Path>,
    sessions: Vec<PathBuf>,
    here: &Path,
) -> Vec<PathBuf> {
    if let Some(p) = explicit {
        return vec![p.to_path_buf()];
    }
    let mut out = sessions;
    out.extend(
        here.ancestors()
            .map(|d| d.join(".mcp.json"))
            .filter(|p| p.is_file()),
    );
    out
}

fn header_of<'a>(spec: &'a Value, name: &str) -> Option<&'a str> {
    spec.get("headers")?
        .as_object()?
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))?
        .1
        .as_str()
}

/// The entry `server` names in `docs`, taken only where it is a relay ticket for `project` on
/// `core`'s relay and still open at `now` (Unix seconds); otherwise the refusal naming why.
pub(crate) fn find_relay(
    server: &str,
    docs: &[(PathBuf, Value)],
    project: Option<&str>,
    core: Option<&str>,
    now: i64,
) -> Result<RelayEntry, Refused> {
    let mut relayed: Vec<String> = Vec::new();
    let mut expired: Option<(PathBuf, i64)> = None;
    let mut foreign: Option<PathBuf> = None;
    for (path, doc) in docs {
        let Some(servers) = doc.get("mcpServers").and_then(Value::as_object) else {
            continue;
        };
        for (name, spec) in servers {
            if header_of(spec, "authorization")
                .and_then(relay_ticket)
                .is_some()
            {
                relayed.push(name.clone());
            }
        }
        let Some(spec) = servers.get(server) else {
            continue;
        };
        let url = spec.get("url").and_then(Value::as_str).unwrap_or("");
        let auth = header_of(spec, "authorization").unwrap_or("");
        let Some(ticket) = relay_ticket(auth) else {
            return Err(refused(
                "RELAY_SERVER_NOT_RELAYED",
                format!(
                    "`{server}` in {} carries no Forge relay ticket, so it is not reached through Forge's relay and nothing was sent: this action sends only a relay ticket core signed, never a provider credential",
                    path.display()
                ),
            ));
        };
        if let (Some(want), Some(pid)) = (project, relay_ticket_project(auth)) {
            if pid != want {
                foreign = Some(path.clone());
                continue;
            }
        }
        if ticket.expires <= now {
            expired.get_or_insert((path.clone(), ticket.expires));
            continue;
        }
        if let Some(core) = core {
            let base = format!("{}{RELAY_PATH}", core.trim_end_matches('/'));
            if !url.starts_with(&base) {
                return Err(refused(
                    "RELAY_NOT_THIS_CORE",
                    format!(
                        "`{server}` in {} names {url}, which is not this box's core relay ({base}<binding>), so the ticket was not sent there",
                        path.display()
                    ),
                ));
            }
        }
        return Ok(RelayEntry {
            url: url.to_string(),
            authorization: auth.to_string(),
            from: path.clone(),
        });
    }
    if let Some((path, at)) = expired {
        return Err(refused(
            "RELAY_TICKET_EXPIRED",
            format!(
                "the relay ticket for `{server}` in {} expired at {at} (Unix seconds), and a pane cannot be handed a new one: end the pane (`forge-runner master kill <slug>` for a master) and the next one starts with a fresh ticket",
                path.display()
            ),
        ));
    }
    relayed.sort();
    relayed.dedup();
    let read: Vec<String> = docs.iter().map(|(p, _)| p.display().to_string()).collect();
    let why = if foreign.is_some() {
        format!(
            "the `{server}` entries this box holds are signed for another project than this pane's ({})",
            project.unwrap_or("?")
        )
    } else {
        format!("no MCP server named `{server}`")
    };
    Err(refused(
        "RELAY_SERVER_UNKNOWN",
        format!(
            "{why} in this pane's config (read: {}). Relayed servers there: {}. A server reaches a pane only where a project admin granted its binding to agents (Settings → Integrations); a pane started before the grant carries none until it is replaced",
            if read.is_empty() { "none found".to_string() } else { read.join(", ") },
            if relayed.is_empty() { "none".to_string() } else { relayed.join(", ") },
        ),
    ))
}

/// A `name=value` pair as `-f` and `-j` take it, `value` read from a file where it is `@path`.
fn split_pair<'a>(
    pair: &'a str,
    flag: &str,
    read: &impl Fn(&str) -> Result<String, String>,
) -> Result<(&'a str, String), String> {
    let (name, value) = pair
        .split_once('=')
        .filter(|(n, _)| !n.is_empty())
        .ok_or_else(|| format!("{flag} `{pair}` is not name=value (or name=@path)"))?;
    let value = match value.strip_prefix('@') {
        Some(path) => read(path)?,
        None => value.to_string(),
    };
    Ok((name, value))
}

/// The tool's arguments object, built from `--arguments`, then each `-f` and `-j`.
pub(crate) fn tool_arguments(
    whole: Option<&str>,
    fields: &[String],
    json_args: &[String],
    read: impl Fn(&str) -> Result<String, String>,
    stdin: impl FnOnce() -> Result<String, String>,
) -> Result<Map<String, Value>, String> {
    let mut out = match whole {
        None => Map::new(),
        Some(text) => {
            let text = match text {
                "-" | "@-" => stdin()?,
                t => match t.strip_prefix('@') {
                    Some(path) => read(path)?,
                    None => t.to_string(),
                },
            };
            match serde_json::from_str::<Value>(&text) {
                Ok(Value::Object(m)) => m,
                Ok(_) => {
                    return Err(
                        "--arguments is JSON but not an object: send {\"name\": value, …}".into(),
                    )
                }
                Err(e) => return Err(format!("--arguments is not JSON ({e})")),
            }
        }
    };
    for pair in fields {
        let (name, value) = split_pair(pair, "-f", &read)?;
        out.insert(name.to_string(), Value::String(value));
    }
    for pair in json_args {
        let (name, text) = split_pair(pair, "-j", &read)?;
        let value = serde_json::from_str::<Value>(&text)
            .map_err(|e| format!("-j `{name}` is not JSON ({e}); a plain string goes with -f"))?;
        out.insert(name.to_string(), value);
    }
    Ok(out)
}

/// The JSON-RPC answer to message `id` in an MCP response body: a JSON message, or the server's
/// event stream carrying it.
pub(crate) fn rpc_answer(content_type: &str, body: &str, id: i64) -> Result<Value, String> {
    let answers = |v: &Value| v.get("id").and_then(Value::as_i64) == Some(id);
    if content_type.starts_with("text/event-stream") {
        for event in body.split("\n\n").flat_map(|e| e.split("\r\n\r\n")) {
            let data: Vec<&str> = event
                .lines()
                .filter_map(|l| l.strip_prefix("data:"))
                .map(|l| l.strip_prefix(' ').unwrap_or(l))
                .collect();
            if data.is_empty() {
                continue;
            }
            if let Ok(v) = serde_json::from_str::<Value>(&data.join("\n")) {
                if answers(&v) {
                    return Ok(v);
                }
            }
        }
        return Err(format!(
            "the provider's event stream held no answer to message {id}"
        ));
    }
    let v: Value = serde_json::from_str(body)
        .map_err(|e| format!("the provider answered message {id} with no JSON ({e})"))?;
    match v {
        Value::Array(batch) => batch
            .into_iter()
            .find(answers)
            .ok_or_else(|| format!("the provider's batch held no answer to message {id}")),
        v if answers(&v) => Ok(v),
        _ => Err(format!("the provider's answer is not to message {id}")),
    }
}

/// Why a call stopped once something was sent.
enum Stopped {
    /// Core or the provider answered a status that is not success: its status and body.
    Status(u16, String),
    /// The connection failed; `sent` where the message may have reached the provider.
    Transport(String, bool),
    /// The answer could not be read as MCP.
    Garbled(String),
}

struct Session {
    http: reqwest::Client,
    entry: RelayEntry,
    run: Option<String>,
    session: Option<String>,
    protocol: Option<String>,
    next: i64,
}

impl Session {
    async fn send(&mut self, body: Vec<u8>, notify: bool) -> Result<(String, String), Stopped> {
        let mut req = self
            .http
            .post(&self.entry.url)
            .header("authorization", &self.entry.authorization)
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream")
            .body(body);
        if let Some(s) = &self.session {
            req = req.header("mcp-session-id", s);
        }
        if let Some(p) = &self.protocol {
            req = req.header("mcp-protocol-version", p);
        }
        if let Some(r) = &self.run {
            req = req.header("x-forge-run", r);
        }
        let res = req
            .send()
            .await
            .map_err(|e| Stopped::Transport(e.to_string(), !e.is_connect()))?;
        let status = res.status().as_u16();
        if let Some(s) = res
            .headers()
            .get("mcp-session-id")
            .and_then(|v| v.to_str().ok())
        {
            self.session = Some(s.to_string());
        }
        let ct = res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        let text = res
            .text()
            .await
            .map_err(|e| Stopped::Transport(e.to_string(), true))?;
        if !(200..300).contains(&status) {
            return Err(Stopped::Status(status, text));
        }
        if notify {
            return Ok((ct, String::new()));
        }
        Ok((ct, text))
    }

    async fn request(&mut self, method: &str, params: Value) -> Result<Value, Stopped> {
        let id = self.next;
        self.next += 1;
        let body = serde_json::to_vec(
            &json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}),
        )
        .map_err(|e| Stopped::Garbled(e.to_string()))?;
        let (ct, text) = self.send(body, false).await?;
        rpc_answer(&ct, &text, id).map_err(Stopped::Garbled)
    }

    async fn open(&mut self) -> Result<(), Stopped> {
        let init = self
            .request(
                "initialize",
                json!({
                    "protocolVersion": PROTOCOL,
                    "capabilities": {},
                    "clientInfo": {"name": "forge-runner relay", "version": env!("CARGO_PKG_VERSION")},
                }),
            )
            .await?;
        if let Some(err) = init.get("error") {
            return Err(Stopped::Garbled(format!(
                "the provider refused to open a session: {err}"
            )));
        }
        self.protocol = init
            .pointer("/result/protocolVersion")
            .and_then(Value::as_str)
            .map(str::to_string);
        let note =
            serde_json::to_vec(&json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
                .map_err(|e| Stopped::Garbled(e.to_string()))?;
        self.send(note, true).await.map(|_| ())
    }

    async fn close(&self) {
        if let Some(s) = &self.session {
            let _ = self
                .http
                .delete(&self.entry.url)
                .header("authorization", &self.entry.authorization)
                .header("mcp-session-id", s)
                .send()
                .await;
        }
    }
}

/// Print a refusal as `api` prints its own, a JSON line on stderr, and exit with its code.
fn exit_refused(code: &str, message: &str, exit_code: i32) -> ! {
    eprintln!(
        "{}",
        json!({"code": code, "message": message, "retryable": false, "exitCode": exit_code})
    );
    std::process::exit(exit_code);
}

/// The pane's own relay entry for `args.server`, or the process ends on its refusal.
fn locate(ctx: &Ctx, args: &Args) -> anyhow::Result<RelayEntry> {
    let cfg = Config::load()?;
    let core = ctx.resolve_core_url(&cfg);
    let here = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let slug = std::env::var("FORGE_PROJECT_SLUG").ok();
    let project = std::env::var("FORGE_PROJECT_ID")
        .ok()
        .filter(|p| !p.is_empty());
    let paths = pane_configs(
        args.mcp_config.as_deref(),
        pane_session_paths(slug.as_deref()),
        &here,
    );
    let docs: Vec<(PathBuf, Value)> = paths
        .into_iter()
        .filter_map(|p| {
            let text = std::fs::read_to_string(&p).ok()?;
            Some((p, serde_json::from_str(&text).ok()?))
        })
        .collect();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    match find_relay(
        &args.server,
        &docs,
        project.as_deref(),
        core.as_deref(),
        now,
    ) {
        Ok(e) => Ok(e),
        Err(r) => exit_refused(r.code, &r.message, 2),
    }
}

pub async fn run(ctx: Ctx, args: Args) -> anyhow::Result<()> {
    let entry = locate(&ctx, &args)?;
    let read = |p: &str| std::fs::read_to_string(p).map_err(|e| format!("cannot read {p}: {e}"));
    let stdin = || {
        let mut s = String::new();
        std::io::stdin()
            .read_to_string(&mut s)
            .map(|_| s)
            .map_err(|e| format!("cannot read stdin: {e}"))
    };
    let arguments = match tool_arguments(
        args.arguments.as_deref(),
        &args.fields,
        &args.json,
        read,
        stdin,
    ) {
        Ok(a) => a,
        Err(why) => exit_refused("USAGE", &why, 2),
    };
    if args.tool.is_none() && !arguments.is_empty() {
        exit_refused(
            "USAGE",
            "arguments were given with no tool: name the tool to call, or leave the arguments out to list the tools",
            2,
        );
    }

    let mut headers: Vec<(String, String)> = Vec::new();
    super::api::name_run_and_seat(&mut headers);
    let run = headers
        .into_iter()
        .find(|(n, _)| n.eq_ignore_ascii_case(super::api::run_self::RUN_HEADER))
        .map(|(_, v)| v);
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(args.timeout.max(1)))
        .build()?;
    let mut session = Session {
        http,
        entry,
        run,
        session: None,
        protocol: None,
        next: 1,
    };
    let answered = match session.open().await {
        Err(e) => Err(e),
        Ok(()) => match &args.tool {
            None => session.request("tools/list", json!({})).await,
            Some(tool) => {
                session
                    .request("tools/call", json!({"name": tool, "arguments": arguments}))
                    .await
            }
        },
    };
    session.close().await;
    finish(answered, &args)
}

/// Print what the provider answered, or the refusal, and exit with its code.
fn finish(answered: Result<Value, Stopped>, args: &Args) -> anyhow::Result<()> {
    let writes = args.tool.is_some();
    match answered {
        Ok(answer) => {
            if let Some(err) = answer.get("error") {
                println!("{}", serde_json::to_string_pretty(err)?);
                exit_refused(
                    "RELAY_PROVIDER_REFUSED",
                    &format!("{} refused the call (its JSON-RPC error is on stdout)", args.server),
                    1,
                );
            }
            let result = answer.get("result").cloned().unwrap_or(Value::Null);
            println!("{}", serde_json::to_string_pretty(&result)?);
            if result.get("isError").and_then(Value::as_bool) == Some(true) {
                exit_refused(
                    "RELAY_TOOL_ERROR",
                    &format!("{} answered the tool call as an error (its result is on stdout)", args.server),
                    1,
                );
            }
            Ok(())
        }
        Err(Stopped::Status(status, body)) => {
            let parsed: Option<Value> = serde_json::from_str(&body).ok();
            let code = parsed
                .as_ref()
                .and_then(|v| v.get("code").and_then(Value::as_str))
                .map(str::to_string);
            let outcome = runner_transport::api::classify(status, code.as_deref());
            eprintln!("{body}");
            exit_refused(
                &code.unwrap_or_else(|| format!("HTTP_{status}")),
                &format!("the relay answered HTTP {status} (the body above says why); nothing more was sent"),
                outcome.exit_code,
            )
        }
        Err(Stopped::Transport(why, sent)) if sent && writes => exit_refused(
            "DELIVERY_UNKNOWN",
            &format!("the connection failed after the call was sent ({why}): the provider may have done it, so read its state before calling again"),
            10,
        ),
        Err(Stopped::Transport(why, _)) => exit_refused(
            "TRANSPORT",
            &format!("the relay could not be reached ({why}); nothing was done"),
            9,
        ),
        Err(Stopped::Garbled(why)) => exit_refused("RELAY_ANSWER_UNREADABLE", &why, 1),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    fn ticket(pid: &str, binding: &str, exp: i64) -> String {
        let enc = |v: Value| {
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(serde_json::to_vec(&v).unwrap())
        };
        format!(
            "Bearer {}.{}.sig",
            enc(json!({"alg": "HS256"})),
            enc(
                json!({"pid": pid, "iss": "forge.mcp.relay", "sub": binding, "iat": 1, "exp": exp})
            )
        )
    }

    fn doc(name: &str, url: &str, auth: &str) -> Value {
        json!({"mcpServers": {name: {"type": "http", "url": url, "headers": {"Authorization": auth}}}})
    }

    const CORE: &str = "https://forge.example";

    #[test]
    fn the_pane_s_own_relay_ticket_is_taken_for_its_project_on_its_core() {
        let docs = vec![
            (
                PathBuf::from("other-job.json"),
                doc(
                    "autoflow_production",
                    "https://forge.example/api/mcp-relay/b2",
                    &ticket("p2", "b2", 100),
                ),
            ),
            (
                PathBuf::from("master.json"),
                doc(
                    "autoflow_production",
                    "https://forge.example/api/mcp-relay/b1",
                    &ticket("p1", "b1", 100),
                ),
            ),
        ];
        let e = find_relay("autoflow_production", &docs, Some("p1"), Some(CORE), 50).unwrap();
        assert_eq!(e.url, "https://forge.example/api/mcp-relay/b1");
        assert_eq!(e.from, PathBuf::from("master.json"));
    }

    #[test]
    fn a_server_holding_a_provider_credential_is_refused_and_never_sent() {
        let docs = vec![(
            PathBuf::from("m.json"),
            doc(
                "autoflow_production",
                "https://provider.example/mcp",
                "Bearer provider-token",
            ),
        )];
        let r = find_relay("autoflow_production", &docs, Some("p1"), Some(CORE), 50).unwrap_err();
        assert_eq!(r.code, "RELAY_SERVER_NOT_RELAYED");
    }

    #[test]
    fn a_ticket_for_another_core_another_project_or_past_its_life_is_refused_by_name() {
        let away = vec![(
            PathBuf::from("m.json"),
            doc(
                "a",
                "https://elsewhere.example/api/mcp-relay/b1",
                &ticket("p1", "b1", 100),
            ),
        )];
        assert_eq!(
            find_relay("a", &away, Some("p1"), Some(CORE), 50)
                .unwrap_err()
                .code,
            "RELAY_NOT_THIS_CORE"
        );
        let foreign = vec![(
            PathBuf::from("m.json"),
            doc(
                "a",
                "https://forge.example/api/mcp-relay/b1",
                &ticket("p2", "b1", 100),
            ),
        )];
        let r = find_relay("a", &foreign, Some("p1"), Some(CORE), 50).unwrap_err();
        assert_eq!(r.code, "RELAY_SERVER_UNKNOWN");
        assert!(r.message.contains("another project"), "{}", r.message);
        let old = vec![(
            PathBuf::from("m.json"),
            doc(
                "a",
                "https://forge.example/api/mcp-relay/b1",
                &ticket("p1", "b1", 100),
            ),
        )];
        assert_eq!(
            find_relay("a", &old, Some("p1"), Some(CORE), 100)
                .unwrap_err()
                .code,
            "RELAY_TICKET_EXPIRED"
        );
    }

    #[test]
    fn an_unknown_server_names_the_relayed_ones_the_pane_holds_and_never_a_ticket() {
        let t = ticket("p1", "b1", 100);
        let docs = vec![(
            PathBuf::from("m.json"),
            doc(
                "autoflow_production",
                "https://forge.example/api/mcp-relay/b1",
                &t,
            ),
        )];
        let r = find_relay("autoflow", &docs, Some("p1"), Some(CORE), 50).unwrap_err();
        assert_eq!(r.code, "RELAY_SERVER_UNKNOWN");
        assert!(r.message.contains("autoflow_production"), "{}", r.message);
        assert!(
            !r.message.contains(&t[7..]),
            "the refusal printed the ticket"
        );
    }

    #[test]
    fn arguments_come_from_files_json_and_fields_without_passing_a_tool_call() {
        let read = |p: &str| match p {
            "bundle.js" => Ok("x".repeat(830 * 1024)),
            "meta.json" => Ok(r#"{"store": 20}"#.to_string()),
            _ => Err(format!("cannot read {p}")),
        };
        let args = tool_arguments(
            Some("@meta.json"),
            &["bundle=@bundle.js".into(), "version=0.38.14".into()],
            &["dry=false".into()],
            read,
            || Err("no stdin".into()),
        )
        .unwrap();
        assert_eq!(args["store"], json!(20));
        assert_eq!(args["bundle"].as_str().unwrap().len(), 830 * 1024);
        assert_eq!(args["version"], json!("0.38.14"));
        assert_eq!(args["dry"], json!(false));
        assert!(
            tool_arguments(None, &["novalue".into()], &[], read, || Ok(String::new())).is_err()
        );
        assert!(tool_arguments(
            None,
            &[],
            &["n=not json".into()],
            read,
            || Ok(String::new())
        )
        .is_err());
    }

    #[test]
    fn an_answer_is_read_from_json_or_an_event_stream() {
        let sse = "event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\n\nevent: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":3,\"result\":{\"ok\":true}}\n\n";
        assert_eq!(
            rpc_answer("text/event-stream", sse, 3).unwrap()["result"]["ok"],
            json!(true)
        );
        assert!(rpc_answer("text/event-stream", sse, 4).is_err());
        assert_eq!(
            rpc_answer(
                "application/json",
                r#"{"jsonrpc":"2.0","id":2,"result":1}"#,
                2
            )
            .unwrap()["result"],
            json!(1)
        );
    }
}
