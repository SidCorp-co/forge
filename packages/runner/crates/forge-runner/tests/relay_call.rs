//! `forge-runner relay` (REQ-163, ISS-2387): a master calls its project's relayed MCP server with the
//! ticket its pane was started with, through the built binary against a local stand-in for core's
//! relay. The 830 KB bundle goes whole from a file, the box's own PAT never goes out, and core's
//! refusal comes back by name.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Command, Output};
use std::sync::mpsc;

use base64::Engine;
use serde_json::{json, Value};

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

const BOX_PAT: &str = "box-cli-signed-in-to-orvio-app";
const RUN: &str = "11ea4de0-c653-4539-a86b-45b468003c03";

fn ticket(pid: &str) -> String {
    let enc = |v: Value| {
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(serde_json::to_vec(&v).unwrap())
    };
    let exp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
        + 3600;
    format!(
        "Bearer {}.{}.sig",
        enc(json!({"alg": "HS256"})),
        enc(json!({"pid": pid, "iss": "forge.mcp.relay", "sub": "b1", "iat": 1, "exp": exp}))
    )
}

/// One request as the stand-in received it.
#[derive(Debug)]
struct Seen {
    line: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Seen {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

fn read_request(conn: &mut TcpStream) -> Option<Seen> {
    let mut reader = BufReader::new(conn.try_clone().ok()?);
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let mut headers = Vec::new();
    loop {
        let mut h = String::new();
        reader.read_line(&mut h).ok()?;
        let h = h.trim_end().to_string();
        if h.is_empty() {
            break;
        }
        let (n, v) = h.split_once(':')?;
        headers.push((n.trim().to_lowercase(), v.trim().to_string()));
    }
    let len: usize = headers
        .iter()
        .find(|(n, _)| n == "content-length")
        .and_then(|(_, v)| v.parse().ok())
        .unwrap_or(0);
    let mut body = vec![0u8; len];
    reader.read_exact(&mut body).ok()?;
    Some(Seen {
        line: line.trim_end().to_string(),
        headers,
        body,
    })
}

fn respond(conn: &mut TcpStream, status: &str, extra: &str, ct: &str, body: &str) {
    let _ = write!(
        conn,
        "HTTP/1.1 {status}\r\ncontent-type: {ct}\r\ncontent-length: {}\r\n{extra}connection: close\r\n\r\n{body}",
        body.len()
    );
}

/// A stand-in for core's relay at `/api/mcp-relay/b1`: it opens a session, and answers a tool
/// call over an event stream with the size of the `bundle` it received. `refuse` answers every
/// request with core's refusal instead.
fn relay(refuse: bool) -> (String, mpsc::Receiver<Seen>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for conn in listener.incoming() {
            let Ok(mut conn) = conn else { return };
            let Some(seen) = read_request(&mut conn) else {
                continue;
            };
            if refuse {
                respond(
                    &mut conn,
                    "403 Forbidden",
                    "",
                    "application/json",
                    r#"{"code":"INTEGRATION_RELAY_FORBIDDEN","detail":"binding b1 is no longer this project's, active and granted to agents; a project admin turns agent access on"}"#,
                );
            } else if seen.line.starts_with("DELETE") {
                respond(&mut conn, "200 OK", "", "application/json", "{}");
            } else {
                let msg: Value = serde_json::from_slice(&seen.body).unwrap_or(Value::Null);
                match msg["method"].as_str() {
                    Some("initialize") => respond(
                        &mut conn,
                        "200 OK",
                        "mcp-session-id: s-1\r\n",
                        "application/json",
                        &json!({"jsonrpc": "2.0", "id": msg["id"], "result": {"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "autoflow"}}}).to_string(),
                    ),
                    Some("tools/call") => {
                        let args = &msg["params"]["arguments"];
                        let size = args["bundle"].as_str().map(str::len).unwrap_or(0);
                        let text = format!("published {} bytes for store {}", size, args["store"]);
                        let answer = json!({"jsonrpc": "2.0", "id": msg["id"], "result": {"content": [{"type": "text", "text": text}]}});
                        respond(
                            &mut conn,
                            "200 OK",
                            "",
                            "text/event-stream",
                            &format!("event: message\ndata: {answer}\n\n"),
                        );
                    }
                    _ => respond(&mut conn, "202 Accepted", "", "application/json", ""),
                }
            }
            let _ = tx.send(seen);
        }
    });
    (format!("http://{addr}"), rx)
}

/// The built binary in a master pane of project `p1` (`getcontent`) whose session config holds
/// `autoflow_production` at `relay_url` with a ticket for `ticket_pid`, on a box whose own CLI
/// holds a PAT for another site.
fn relay_call(core: &str, relay_url: &str, ticket_pid: &str, args: &[&str]) -> (Output, Scratch) {
    let dir = std::env::temp_dir().join(format!("frrelay-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(dir.join("mcp")).unwrap();
    std::fs::write(dir.join("config.toml"), format!("core_url = \"{core}\"\n")).unwrap();
    std::fs::write(
        dir.join("credentials.json"),
        format!(r#"{{"device_token":"dev-secret","pat":"{BOX_PAT}"}}"#),
    )
    .unwrap();
    std::fs::write(
        dir.join("mcp/forge-master-mcp-getcontent.json"),
        json!({"mcpServers": {"autoflow_production": {"type": "http", "url": relay_url, "headers": {"Authorization": ticket(ticket_pid)}}}}).to_string(),
    )
    .unwrap();
    std::fs::write(dir.join("admin.js"), "a".repeat(830 * 1024)).unwrap();
    let mut command = Command::new(env!("CARGO_BIN_EXE_forge-runner"));
    command
        .arg("relay")
        .args(args)
        .env_clear()
        .current_dir(&dir);
    if let Some(root) = std::env::var_os("SystemRoot") {
        command.env("SystemRoot", root);
    }
    let out = command
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", &dir)
        .env("FORGE_RUNNER_CONFIG_DIR", &dir)
        .env("FORGE_RUNNER_CRED_STORE", "file")
        .env("FORGE_PAT", BOX_PAT)
        .env("FORGE_PROJECT_ID", "p1")
        .env("FORGE_PROJECT_SLUG", "getcontent")
        .env("FORGE_RUN", RUN)
        .output()
        .unwrap();
    (out, Scratch(dir))
}

#[test]
fn a_master_publishes_the_830_kb_bundle_from_a_file_on_its_pane_ticket() {
    let (core, seen) = relay(false);
    let url = format!("{core}/api/mcp-relay/b1");
    let (out, _s) = relay_call(
        &core,
        &url,
        "p1",
        &[
            "autoflow_production",
            "publish_app_version",
            "-f",
            "bundle=@admin.js",
            "-j",
            "store=20",
        ],
    );
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(out.status.success(), "stdout: {stdout}\nstderr: {stderr}");
    assert!(
        stdout.contains(&format!("published {} bytes for store 20", 830 * 1024)),
        "{stdout}"
    );
    let requests: Vec<Seen> = seen.try_iter().collect();
    let call = requests
        .iter()
        .find(|r| String::from_utf8_lossy(&r.body).contains("tools/call"))
        .expect("a tool call reached the relay");
    assert_eq!(call.line, "POST /api/mcp-relay/b1 HTTP/1.1");
    assert_eq!(call.header("authorization"), Some(ticket("p1").as_str()));
    assert_eq!(call.header("mcp-session-id"), Some("s-1"));
    assert_eq!(call.header("x-forge-run"), Some(RUN));
    for r in &requests {
        let whole = format!("{:?}{}", r.headers, String::from_utf8_lossy(&r.body));
        assert!(!whole.contains(BOX_PAT), "the box's own PAT went out");
    }
    assert!(
        !stdout.contains("eyJ") && !stderr.contains("eyJ"),
        "a ticket was printed"
    );
}

#[test]
fn core_s_refusal_comes_back_by_name_with_who_grants_it() {
    let (core, _seen) = relay(true);
    let url = format!("{core}/api/mcp-relay/b1");
    let (out, _s) = relay_call(
        &core,
        &url,
        "p1",
        &["autoflow_production", "get_store_status"],
    );
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(4), "{stderr}");
    assert!(stderr.contains("INTEGRATION_RELAY_FORBIDDEN"), "{stderr}");
    assert!(stderr.contains("project admin"), "{stderr}");
}

#[test]
fn another_project_s_ticket_is_never_sent() {
    let (core, seen) = relay(false);
    let url = format!("{core}/api/mcp-relay/b1");
    let (out, _s) = relay_call(
        &core,
        &url,
        "p2",
        &["autoflow_production", "get_store_status"],
    );
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(2), "{stderr}");
    assert!(stderr.contains("RELAY_SERVER_UNKNOWN"), "{stderr}");
    assert!(
        seen.try_iter().next().is_none(),
        "a request reached the relay"
    );
}
