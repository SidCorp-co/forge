//! The attach door's X11 proxy (ISS-2284 c2, beside the CDP and adb proxies): what an agent on this
//! device is handed by `forge-runner box attach` / forge_box `attach` for a desktop box, so its own
//! X tools (`DISPLAY=127.0.0.1:<n> xdotool …`) drive the display the live view shows, while the
//! person's hold still binds and the feed still sees it.
//!
//! It listens on a loopback X port of its own and relays the X protocol to the box's Xvfb socket,
//! reading each request's header: the requests that put input on the display (XTEST `FakeInput`,
//! `SendEvent`, `WarpPointer`, `SetInputFocus`) are writes, every other request passes. While a
//! person holds the box (`box.take` until `box.release`) a write never reaches Xvfb: it is sent on
//! as `GetInputFocus`, which keeps the connection's request count, and that request's reply comes
//! back to the client as an X `Access` error on the refused request, which X tools print as
//! `BadAccess` (the attach answer says this is `BOX_HELD_BY_PERSON`). Every write, passed or
//! refused, is reported into the act feed `via: x11` by its request name. XTEST's opcode is the
//! one the server answered the client's own `QueryExtension` with.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, UnixStream};
use tokio::sync::{mpsc, watch};
use tokio::task::JoinSet;

use crate::cdp::Seen;
use crate::core::Core;

/// The X displays the proxy may listen as (`127.0.0.1:<n>`, port 6000 + n), above any a box takes.
const DISPLAYS: std::ops::RangeInclusive<u16> = 200..=299;
const SEND_EVENT: u8 = 25;
const WARP_POINTER: u8 = 41;
const SET_INPUT_FOCUS: u8 = 42;
const GET_INPUT_FOCUS: u8 = 43;
const QUERY_EXTENSION: u8 = 98;
/// XTEST's `FakeInput` minor opcode.
const FAKE_INPUT: u8 = 2;
/// X's `Access` error code: printed `BadAccess`.
const BAD_ACCESS: u8 = 10;

/// A running proxy. Dropping it stops the listener and every attached connection.
pub struct Proxy {
    display: u16,
    task: tokio::task::JoinHandle<()>,
}

impl Proxy {
    /// What an agent is handed: the `DISPLAY` its X tools take.
    pub fn display(&self) -> String {
        format!("127.0.0.1:{}", self.display)
    }
}

impl Drop for Proxy {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Start the proxy for box `box_id`, whose Xvfb answers at the unix socket `upstream`: `held` is
/// the hold core said, and the writes it sees are reported to `core`.
pub async fn serve(
    box_id: &str,
    upstream: PathBuf,
    held: watch::Receiver<bool>,
    core: Arc<dyn Core>,
) -> Result<Proxy, String> {
    let mut bound = None;
    for n in DISPLAYS {
        if let Ok(l) = TcpListener::bind(("127.0.0.1", 6000 + n)).await {
            bound = Some((l, n));
            break;
        }
    }
    let (listener, display) = bound.ok_or_else(|| {
        format!(
            "the X proxy found no free display in 127.0.0.1:{}..{}",
            DISPLAYS.start(),
            DISPLAYS.end()
        )
    })?;
    let (seen, feed) = mpsc::unbounded_channel();
    tokio::spawn(crate::cdp::report(box_id.to_string(), feed, core, "x11"));
    let id = box_id.to_string();
    let task = tokio::spawn(async move {
        let mut open = JoinSet::new();
        loop {
            tokio::select! {
                accepted = listener.accept() => match accepted {
                    Ok((sock, _)) => {
                        let (held, seen, upstream, id) =
                            (held.clone(), seen.clone(), upstream.clone(), id.clone());
                        open.spawn(async move {
                            if let Err(why) = relay(sock, &upstream, held, seen).await {
                                tracing::warn!("[box] {id}: an attached X connection ended: {why}");
                            }
                        });
                    }
                    Err(e) => tracing::warn!("[box] {id}: the X proxy could not accept: {e}"),
                },
                Some(_) = open.join_next(), if !open.is_empty() => {}
            }
        }
    });
    Ok(Proxy { display, task })
}

/// What both directions of one connection share: the client's byte order, XTEST's opcode once
/// the server named it, the request asking for it, and the requests refused while held.
#[derive(Default)]
struct Shared {
    big_endian: bool,
    xtest: Option<u8>,
    asked_xtest: Option<u16>,
    /// Refused requests by their sequence number, with their major and minor opcodes.
    refused: BTreeMap<u16, (u8, u8)>,
}

impl Shared {
    fn u16_at(&self, b: &[u8]) -> u16 {
        if self.big_endian {
            u16::from_be_bytes([b[0], b[1]])
        } else {
            u16::from_le_bytes([b[0], b[1]])
        }
    }

    fn u32_at(&self, b: &[u8]) -> u32 {
        let w = [b[0], b[1], b[2], b[3]];
        if self.big_endian {
            u32::from_be_bytes(w)
        } else {
            u32::from_le_bytes(w)
        }
    }

    fn u16_bytes(&self, v: u16) -> [u8; 2] {
        if self.big_endian {
            v.to_be_bytes()
        } else {
            v.to_le_bytes()
        }
    }
}

/// The request's name where it puts input on the display; None for every other request.
pub(crate) fn input_name(opcode: u8, minor: u8, xtest: Option<u8>) -> Option<&'static str> {
    match opcode {
        SEND_EVENT => Some("SendEvent"),
        WARP_POINTER => Some("WarpPointer"),
        SET_INPUT_FOCUS => Some("SetInputFocus"),
        op if Some(op) == xtest && minor == FAKE_INPUT => Some("XTEST FakeInput"),
        _ => None,
    }
}

async fn relay(
    client: tokio::net::TcpStream,
    upstream: &PathBuf,
    held: watch::Receiver<bool>,
    seen: mpsc::UnboundedSender<Seen>,
) -> Result<(), String> {
    let server = UnixStream::connect(upstream)
        .await
        .map_err(|e| format!("the box's X display at {}: {e}", upstream.display()))?;
    let (cr, cw) = client.into_split();
    let (sr, sw) = server.into_split();
    let shared = Arc::new(Mutex::new(Shared::default()));
    let up = requests(cr, sw, shared.clone(), held, seen);
    let down = replies(sr, cw, shared);
    tokio::select! {
        r = up => r,
        r = down => r,
    }
}

/// The client's setup, then each request: weighed, and passed, or sent on as `GetInputFocus`.
async fn requests(
    mut from: impl AsyncRead + Unpin,
    mut to: impl AsyncWrite + Unpin,
    shared: Arc<Mutex<Shared>>,
    held: watch::Receiver<bool>,
    seen: mpsc::UnboundedSender<Seen>,
) -> Result<(), String> {
    let io = |e: std::io::Error| e.to_string();
    let mut setup = [0u8; 12];
    from.read_exact(&mut setup).await.map_err(io)?;
    let big_endian = match setup[0] {
        b'B' => true,
        b'l' => false,
        other => return Err(format!("not an X connection: byte order {other:#x}")),
    };
    let (name, data) = {
        let mut s = shared.lock().unwrap_or_else(|p| p.into_inner());
        s.big_endian = big_endian;
        (s.u16_at(&setup[6..8]), s.u16_at(&setup[8..10]))
    };
    let mut auth = vec![0u8; pad4(name as usize) + pad4(data as usize)];
    from.read_exact(&mut auth).await.map_err(io)?;
    to.write_all(&setup).await.map_err(io)?;
    to.write_all(&auth).await.map_err(io)?;
    let mut seq: u16 = 0;
    loop {
        let mut head = [0u8; 4];
        if from.read_exact(&mut head).await.is_err() {
            return Ok(());
        }
        let mut whole = head.to_vec();
        let short = shared
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .u16_at(&head[2..4]);
        let len = if short == 0 {
            let mut ext = [0u8; 4];
            from.read_exact(&mut ext).await.map_err(io)?;
            whole.extend_from_slice(&ext);
            let n = shared
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .u32_at(&ext);
            (n as usize) * 4
        } else {
            (short as usize) * 4
        };
        let mut body = vec![0u8; len.saturating_sub(whole.len())];
        from.read_exact(&mut body).await.map_err(io)?;
        whole.extend_from_slice(&body);
        seq = seq.wrapping_add(1);
        let (opcode, minor) = (whole[0], whole[1]);
        let out = {
            let mut s = shared.lock().unwrap_or_else(|p| p.into_inner());
            if opcode == QUERY_EXTENSION && whole.len() >= 8 {
                let n = s.u16_at(&whole[4..6]) as usize;
                if whole.get(8..8 + n) == Some(b"XTEST".as_slice()) {
                    s.asked_xtest = Some(seq);
                }
            }
            match input_name(opcode, minor, s.xtest) {
                None => whole,
                Some(name) => {
                    let refused = *held.borrow();
                    let _ = seen.send(Seen {
                        method: name.to_string(),
                        refused,
                    });
                    if refused {
                        s.refused.insert(seq, (opcode, minor));
                        let one = s.u16_bytes(1);
                        vec![GET_INPUT_FOCUS, 0, one[0], one[1]]
                    } else {
                        whole
                    }
                }
            }
        };
        to.write_all(&out).await.map_err(io)?;
    }
}

/// The server's setup reply, then each reply, event and error: XTEST's opcode is read from the
/// answer to the client's own question, and a refused request's stand-in reply becomes its error.
async fn replies(
    mut from: impl AsyncRead + Unpin,
    mut to: impl AsyncWrite + Unpin,
    shared: Arc<Mutex<Shared>>,
) -> Result<(), String> {
    let io = |e: std::io::Error| e.to_string();
    let mut head = [0u8; 8];
    from.read_exact(&mut head).await.map_err(io)?;
    let extra = shared
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .u16_at(&head[6..8]) as usize;
    let mut rest = vec![0u8; extra * 4];
    from.read_exact(&mut rest).await.map_err(io)?;
    to.write_all(&head).await.map_err(io)?;
    to.write_all(&rest).await.map_err(io)?;
    loop {
        let mut msg = vec![0u8; 32];
        if from.read_exact(&mut msg).await.is_err() {
            return Ok(());
        }
        let kind = msg[0] & 0x7f;
        if kind == 1 || kind == 35 {
            let extra = shared
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .u32_at(&msg[4..8]);
            let mut more = vec![0u8; extra as usize * 4];
            from.read_exact(&mut more).await.map_err(io)?;
            msg.extend_from_slice(&more);
        }
        let out = {
            let mut s = shared.lock().unwrap_or_else(|p| p.into_inner());
            let seq = s.u16_at(&msg[2..4]);
            if kind == 1 && s.asked_xtest == Some(seq) {
                s.asked_xtest = None;
                if msg[8] == 1 {
                    s.xtest = Some(msg[9]);
                }
            }
            if let Some((major, minor)) = (kind == 1).then(|| s.refused.remove(&seq)).flatten() {
                let mut error = vec![0u8; 32];
                error[1] = BAD_ACCESS;
                error[2..4].copy_from_slice(&s.u16_bytes(seq));
                error[8..10].copy_from_slice(&s.u16_bytes(u16::from(minor)));
                error[10] = major;
                msg = error;
            }
            msg
        };
        to.write_all(&out).await.map_err(io)?;
    }
}

fn pad4(n: usize) -> usize {
    n.div_ceil(4) * 4
}

#[cfg(test)]
mod tests;
