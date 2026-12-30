//! The attach door's adb proxy (ISS-2284 c1, beside ISS-1322's CDP proxy): what an agent on this
//! device is handed by `forge-runner box attach` / forge_box `attach` for an android box, so its own
//! `adb` (`ADB_SERVER_SOCKET=tcp:127.0.0.1:<port>`, or `adb -H 127.0.0.1 -P <port>`) drives the
//! emulator the live view shows, while the person's hold still binds and the feed still sees it.
//!
//! It listens on its own loopback port and speaks the adb server's host protocol (a 4-hex-digit
//! length, then the request) to the device's shared adb server. Only the box's own serial is
//! reachable: a transport to any device is pinned to it, one naming another is refused, and the
//! requests that would end or rewire the shared server (`kill`, `connect`, `disconnect`, …) are
//! refused. The service asked on the device is weighed by [`is_read`]: while a person holds the box
//! (`box.take` until `box.release`) a write is answered `FAIL` naming `BOX_HELD_BY_PERSON` and never
//! reaches the emulator, and a write stream already open (an interactive shell) is cut when the
//! hold begins; a read passes. Every write, passed or refused, is reported into the box's act feed
//! `via: adb` by its service and verb (`shell input`), never its arguments, since `input text`
//! carries what was typed.

use std::sync::Arc;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, watch};
use tokio::task::JoinSet;

use crate::cdp::Seen;
use crate::core::Core;

/// The longest request the adb protocol carries (its length is four hex digits).
const REQUEST_BYTES: usize = 0xffff;
/// The longest feed line reported (`box-wire.ts` `cdp.acts.method`).
const METHOD_CHARS: usize = 120;

/// A running proxy. Dropping it stops the listener and every attached connection.
pub struct Proxy {
    port: u16,
    task: tokio::task::JoinHandle<()>,
}

impl Proxy {
    /// What an agent is handed: the `ADB_SERVER_SOCKET` its adb takes.
    pub fn socket(&self) -> String {
        format!("tcp:127.0.0.1:{}", self.port)
    }
}

impl Drop for Proxy {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// The port the device's shared adb server answers on: `ANDROID_ADB_SERVER_PORT`, else 5037.
pub fn server_port() -> u16 {
    std::env::var("ANDROID_ADB_SERVER_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(5037)
}

/// Start the proxy for box `box_id`, whose emulator is `serial` on the adb server at `upstream`:
/// `held` is the hold core said, and the writes it sees are reported to `core`.
pub async fn serve(
    box_id: &str,
    serial: &str,
    upstream: u16,
    held: watch::Receiver<bool>,
    core: Arc<dyn Core>,
) -> Result<Proxy, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|e| format!("the adb proxy found no loopback port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("the adb proxy's port: {e}"))?
        .port();
    let (seen, feed) = mpsc::unbounded_channel();
    tokio::spawn(crate::cdp::report(box_id.to_string(), feed, core, "adb"));
    let (id, serial) = (box_id.to_string(), serial.to_string());
    let task = tokio::spawn(async move {
        let mut open = JoinSet::new();
        loop {
            tokio::select! {
                accepted = listener.accept() => match accepted {
                    Ok((sock, _)) => {
                        let one = Conn {
                            box_id: id.clone(),
                            serial: serial.clone(),
                            upstream,
                            held: held.clone(),
                            seen: seen.clone(),
                        };
                        open.spawn(async move {
                            if let Err(why) = one.serve(sock).await {
                                tracing::warn!("[box] {}: an attached adb connection ended: {why}", one.box_id);
                            }
                        });
                    }
                    Err(e) => tracing::warn!("[box] {id}: the adb proxy could not accept: {e}"),
                },
                Some(_) = open.join_next(), if !open.is_empty() => {}
            }
        }
    });
    Ok(Proxy { port, task })
}

/// What the first request of a connection is, once weighed against the box's serial.
#[derive(Debug, PartialEq)]
pub(crate) enum Host {
    /// A transport switch, rewritten to the box's serial: the service request follows it.
    Transport { request: String, tport: bool },
    /// The device list, answered with the box's device alone.
    Devices(String),
    /// A host request that is passed as asked and then relayed.
    Pass(String),
    /// Refused, with the words the client prints.
    Refuse(String),
}

/// Weigh a connection's first request: only the box's `serial` is reachable through the proxy.
pub(crate) fn host(request: &str, serial: &str) -> Host {
    let other = |named: &str| {
        Host::Refuse(format!(
            "this adb endpoint reaches box device {serial} alone, and {named} is another: drop -s, or name {serial}"
        ))
    };
    let any = matches!(
        request,
        "host:transport-any" | "host:transport-usb" | "host:transport-local"
    );
    if any || request == "host:transport:".to_string() + serial {
        return Host::Transport {
            request: format!("host:transport:{serial}"),
            tport: false,
        };
    }
    if let Some(named) = request.strip_prefix("host:transport:") {
        return other(named);
    }
    if let Some(rest) = request.strip_prefix("host:tport:") {
        return match rest.strip_prefix("serial:") {
            Some(named) if named != serial => other(named),
            Some(_) => Host::Transport {
                request: request.to_string(),
                tport: true,
            },
            None if matches!(rest, "any" | "usb" | "local") => Host::Transport {
                request: format!("host:tport:serial:{serial}"),
                tport: true,
            },
            None => Host::Refuse(format!(
                "{request} names no device of this box: name {serial}"
            )),
        };
    }
    if let Some(rest) = request.strip_prefix("host-serial:") {
        // A serial may hold a colon (`host:port` of a networked device); the box's never names one.
        return match rest.strip_prefix(&format!("{serial}:")) {
            Some(_) => Host::Pass(request.to_string()),
            None => other(rest.split(':').next().unwrap_or(rest)),
        };
    }
    if let Some(rest) = request
        .strip_prefix("host-usb:")
        .or_else(|| request.strip_prefix("host-local:"))
        .or_else(|| request.strip_prefix("host-transport-id:"))
    {
        return Host::Refuse(format!(
            "this adb endpoint reaches box device {serial} by its serial alone: send host-serial:{serial}:{rest}"
        ));
    }
    let verb = request.strip_prefix("host:").unwrap_or(request);
    let verb = verb.split(':').next().unwrap_or(verb);
    match verb {
        "devices" | "devices-l" => Host::Devices(request.to_string()),
        "kill" | "kill-server" | "connect" | "disconnect" | "pair" | "reconnect" | "reconnect-offline"
        | "killforward-all" | "mdns" => Host::Refuse(format!(
            "{verb} is refused here: the adb server is shared by every box on this device, and this endpoint reaches box device {serial} alone"
        )),
        _ => Host::Pass(request.to_string()),
    }
}

/// The shell verbs that only read: a screenshot, the view tree, the system's state and logs.
const READ_VERBS: &[&str] = &[
    "screencap",
    "dumpsys",
    "getprop",
    "cat",
    "ls",
    "ps",
    "logcat",
    "echo",
    "id",
    "df",
    "stat",
    "date",
    "uptime",
    "whoami",
    "pidof",
];

/// The service's feed line: `shell input`, `exec screencap`, or the service's own name (`sync`,
/// `reboot`), never its arguments.
pub(crate) fn line_of(service: &str) -> String {
    let (name, rest) = split_service(service);
    let mut line = name.to_string();
    if matches!(name, "shell" | "exec") {
        match rest.split_whitespace().next() {
            Some(verb) => {
                line.push(' ');
                line.push_str(verb);
            }
            None => line.push_str(" (interactive)"),
        }
    }
    line.chars().take(METHOD_CHARS).collect()
}

/// The service's name (`shell`, `exec`, `sync`, …) and what it runs, options dropped.
fn split_service(service: &str) -> (&str, &str) {
    let (head, rest) = service.split_once(':').unwrap_or((service, ""));
    let name = head.split(',').next().unwrap_or(head);
    (name, rest)
}

/// Whether a device service only reads: a shell or exec whose command is a read verb (`uiautomator
/// dump`, `pm list|path`, `wm size|density` and `settings get` with nothing set), the framebuffer,
/// debugger lists, or a device-state query. Everything else is a write: input, `am`, an install,
/// a push (`sync:` carries pushes as well as pulls), a reboot, an interactive shell.
pub fn is_read(service: &str) -> bool {
    let (name, rest) = split_service(service);
    match name {
        "framebuffer" | "jdwp" | "track-jdwp" | "track-app" | "get-state" | "get-serialno"
        | "get-devpath" | "features" => true,
        "shell" | "exec" => {
            let words: Vec<&str> = rest.split_whitespace().collect();
            match words.as_slice() {
                [] => false,
                [verb, ..] if READ_VERBS.contains(verb) => true,
                ["uiautomator", "dump", ..] => true,
                ["pm", "list" | "path", ..] => true,
                ["wm", "size" | "density"] => true,
                ["settings", "get", ..] => true,
                _ => false,
            }
        }
        _ => false,
    }
}

struct Conn {
    box_id: String,
    serial: String,
    upstream: u16,
    held: watch::Receiver<bool>,
    seen: mpsc::UnboundedSender<Seen>,
}

impl Conn {
    async fn serve(&self, mut sock: TcpStream) -> Result<(), String> {
        let first = read_request(&mut sock).await?;
        match host(&first, &self.serial) {
            Host::Refuse(why) => fail(&mut sock, &why).await,
            Host::Devices(request) => self.devices(&mut sock, &request).await,
            Host::Pass(request) => {
                let mut server = self.server().await?;
                write_request(&mut server, &request).await?;
                pipe(sock, server, None).await
            }
            Host::Transport { request, tport } => self.transport(sock, &request, tport).await,
        }
    }

    async fn server(&self) -> Result<TcpStream, String> {
        TcpStream::connect(("127.0.0.1", self.upstream))
            .await
            .map_err(|e| format!("the device's adb server at port {}: {e}", self.upstream))
    }

    /// The device list with the box's own device alone in it.
    async fn devices(&self, sock: &mut TcpStream, request: &str) -> Result<(), String> {
        let mut server = self.server().await?;
        write_request(&mut server, request).await?;
        let mut status = [0u8; 4];
        server
            .read_exact(&mut status)
            .await
            .map_err(|e| e.to_string())?;
        if &status != b"OKAY" {
            sock.write_all(&status).await.map_err(|e| e.to_string())?;
            return pipe_rest(sock, server).await;
        }
        let body = read_request(&mut server).await?;
        let mine: Vec<&str> = body
            .lines()
            .filter(|l| l.split_whitespace().next() == Some(self.serial.as_str()))
            .collect();
        let mine = if mine.is_empty() {
            String::new()
        } else {
            format!("{}\n", mine.join("\n"))
        };
        sock.write_all(b"OKAY").await.map_err(|e| e.to_string())?;
        write_request(sock, &mine).await
    }

    /// A transport to the box's device, then its one service, weighed against the hold.
    async fn transport(
        &self,
        mut sock: TcpStream,
        request: &str,
        tport: bool,
    ) -> Result<(), String> {
        let mut server = self.server().await?;
        write_request(&mut server, request).await?;
        let mut status = [0u8; 4];
        server
            .read_exact(&mut status)
            .await
            .map_err(|e| e.to_string())?;
        sock.write_all(&status).await.map_err(|e| e.to_string())?;
        if &status != b"OKAY" {
            return pipe_rest(&mut sock, server).await;
        }
        if tport {
            let mut transport_id = [0u8; 8];
            server
                .read_exact(&mut transport_id)
                .await
                .map_err(|e| e.to_string())?;
            sock.write_all(&transport_id)
                .await
                .map_err(|e| e.to_string())?;
        }
        let service = read_request(&mut sock).await?;
        if is_read(&service) {
            write_request(&mut server, &service).await?;
            return pipe(sock, server, None).await;
        }
        let held = *self.held.borrow();
        let _ = self.seen.send(Seen {
            method: line_of(&service),
            refused: held,
        });
        if held {
            let said = format!(
                "BOX_HELD_BY_PERSON: a person holds this box, so {} is refused and the device does not move. Reads (screencap, uiautomator dump, dumpsys) still answer. Wait until the box reads agent again, then read what they did: forge-runner api boxes/{}/acts?by=person",
                line_of(&service),
                self.box_id
            );
            return fail(&mut sock, &said).await;
        }
        write_request(&mut server, &service).await?;
        pipe(sock, server, Some(self.held.clone())).await
    }
}

/// Relay both ways until either side closes; a write stream (`hold` given) is cut once a person
/// takes the box, so nothing it sends after the take reaches the device.
async fn pipe(
    sock: TcpStream,
    server: TcpStream,
    hold: Option<watch::Receiver<bool>>,
) -> Result<(), String> {
    let (mut sr, mut sw) = sock.into_split();
    let (mut ur, mut uw) = server.into_split();
    let up = tokio::io::copy(&mut sr, &mut uw);
    let down = tokio::io::copy(&mut ur, &mut sw);
    let taken = async {
        match hold {
            Some(mut h) => {
                let _ = h.wait_for(|held| *held).await;
            }
            None => std::future::pending::<()>().await,
        }
    };
    tokio::select! {
        r = up => r.map(|_| ()).map_err(|e| e.to_string()),
        r = down => r.map(|_| ()).map_err(|e| e.to_string()),
        () = taken => Err("a person took the box: an open write stream is cut".into()),
    }
}

async fn pipe_rest(sock: &mut TcpStream, mut server: TcpStream) -> Result<(), String> {
    tokio::io::copy(&mut server, sock)
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// One request: four hex digits of length, then that many bytes.
pub(crate) async fn read_request(sock: &mut TcpStream) -> Result<String, String> {
    let mut len = [0u8; 4];
    sock.read_exact(&mut len)
        .await
        .map_err(|e| format!("no adb request: {e}"))?;
    let len = std::str::from_utf8(&len)
        .ok()
        .and_then(|h| usize::from_str_radix(h, 16).ok())
        .filter(|n| *n <= REQUEST_BYTES)
        .ok_or_else(|| format!("not an adb request: {len:?}"))?;
    let mut body = vec![0u8; len];
    sock.read_exact(&mut body)
        .await
        .map_err(|e| e.to_string())?;
    String::from_utf8(body).map_err(|_| "an adb request that is not text".to_string())
}

pub(crate) async fn write_request(sock: &mut TcpStream, body: &str) -> Result<(), String> {
    let framed = format!("{:04x}{body}", body.len());
    sock.write_all(framed.as_bytes())
        .await
        .map_err(|e| e.to_string())
}

/// `FAIL` and the words, as the adb server refuses: the client prints them.
async fn fail(sock: &mut TcpStream, why: &str) -> Result<(), String> {
    let why: String = why.chars().take(REQUEST_BYTES / 4).collect();
    sock.write_all(b"FAIL").await.map_err(|e| e.to_string())?;
    write_request(sock, &why).await?;
    sock.shutdown().await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests;
