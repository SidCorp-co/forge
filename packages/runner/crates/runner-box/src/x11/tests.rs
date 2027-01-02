//! The proxy against a fake X server on a unix socket: it answers the setup, names XTEST at
//! opcode 132 when asked, answers `GetInputFocus`, and records every request's opcode it got.

use std::time::Duration;

use tokio::net::{TcpStream, UnixListener};

use super::*;
use crate::cdp::tests::Reports;
use crate::testkit::Scratch;

const ID: &str = "6e1d2e3f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const XTEST: u8 = 132;

async fn fake_x(path: PathBuf) -> Arc<Mutex<Vec<u8>>> {
    let listener = UnixListener::bind(&path).unwrap();
    let got = Arc::new(Mutex::new(Vec::new()));
    let g = got.clone();
    tokio::spawn(async move {
        let (mut sock, _) = listener.accept().await.unwrap();
        let mut setup = [0u8; 12];
        sock.read_exact(&mut setup).await.unwrap();
        sock.write_all(&[1, 0, 11, 0, 0, 0, 0, 0]).await.unwrap();
        let mut seq: u16 = 0;
        loop {
            let mut head = [0u8; 4];
            if sock.read_exact(&mut head).await.is_err() {
                return;
            }
            let len = u16::from_le_bytes([head[2], head[3]]) as usize * 4;
            let mut body = vec![0u8; len - 4];
            sock.read_exact(&mut body).await.unwrap();
            seq += 1;
            g.lock().unwrap().push(head[0]);
            let mut reply = [0u8; 32];
            reply[0] = 1;
            reply[2..4].copy_from_slice(&seq.to_le_bytes());
            match head[0] {
                QUERY_EXTENSION => {
                    reply[8] = 1;
                    reply[9] = XTEST;
                }
                GET_INPUT_FOCUS => {}
                _ => continue,
            }
            sock.write_all(&reply).await.unwrap();
        }
    });
    got
}

/// A fake X client: little-endian, no auth.
struct Client(TcpStream, u16);

impl Client {
    async fn open(display: &str) -> Self {
        let n: u16 = display.rsplit(':').next().unwrap().parse().unwrap();
        let mut sock = TcpStream::connect(("127.0.0.1", 6000 + n)).await.unwrap();
        sock.write_all(&[b'l', 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0])
            .await
            .unwrap();
        let mut reply = [0u8; 8];
        sock.read_exact(&mut reply).await.unwrap();
        assert_eq!(reply[0], 1, "the setup is answered");
        Client(sock, 0)
    }

    async fn send(&mut self, request: &[u8]) {
        self.1 += 1;
        self.0.write_all(request).await.unwrap();
    }

    async fn read(&mut self) -> [u8; 32] {
        let mut m = [0u8; 32];
        tokio::time::timeout(Duration::from_secs(5), self.0.read_exact(&mut m))
            .await
            .unwrap()
            .unwrap();
        m
    }

    async fn query_xtest(&mut self) -> u8 {
        let mut q = vec![QUERY_EXTENSION, 0, 4, 0, 5, 0, 0, 0];
        q.extend_from_slice(b"XTEST\0\0\0");
        self.send(&q).await;
        self.read().await[9]
    }

    async fn fake_input(&mut self) {
        let mut r = vec![XTEST, FAKE_INPUT, 9, 0];
        r.resize(36, 0);
        self.send(&r).await;
    }

    async fn round_trip(&mut self) -> [u8; 32] {
        self.send(&[GET_INPUT_FOCUS, 0, 1, 0]).await;
        self.read().await
    }
}

#[tokio::test]
async fn a_desktop_boxs_display_takes_input_while_free_refuses_it_held_and_takes_it_again_released()
{
    let root = Scratch::new("x11");
    let socket = root.path().join("X42");
    let got = fake_x(socket.clone()).await;
    let reports = Arc::new(Reports::default());
    let (hold, held) = watch::channel(false);
    let proxy = serve(ID, socket, held, reports.clone()).await.unwrap();
    let mut x = Client::open(&proxy.display()).await;
    assert_eq!(x.query_xtest().await, XTEST);

    x.fake_input().await;
    assert_eq!(x.round_trip().await[0], 1, "a free box's input passes");

    hold.send(true).unwrap();
    x.fake_input().await;
    let refused_seq = x.1;
    let error = x.read().await;
    assert_eq!(error[0], 0, "an error, not a reply: {error:?}");
    assert_eq!(error[1], BAD_ACCESS);
    assert_eq!(u16::from_le_bytes([error[2], error[3]]), refused_seq);
    assert_eq!((error[10], error[8]), (XTEST, FAKE_INPUT));
    let after = x.round_trip().await;
    assert_eq!(
        (after[0], u16::from_le_bytes([after[2], after[3]])),
        (1, x.1),
        "the connection's request count is kept"
    );

    hold.send(false).unwrap();
    x.fake_input().await;
    x.round_trip().await;

    assert_eq!(
        *got.lock().unwrap(),
        [
            QUERY_EXTENSION,
            XTEST,
            GET_INPUT_FOCUS,
            GET_INPUT_FOCUS,
            GET_INPUT_FOCUS,
            XTEST,
            GET_INPUT_FOCUS
        ],
        "the held FakeInput never reached the display"
    );
    for _ in 0..40 {
        let n: usize = reports
            .0
            .lock()
            .unwrap()
            .iter()
            .map(|(_, b)| b["acts"].as_array().map_or(0, Vec::len))
            .sum();
        if n >= 3 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let lines: Vec<(String, bool)> = reports
        .0
        .lock()
        .unwrap()
        .iter()
        .flat_map(|(_, b)| {
            assert_eq!(b["via"], "x11", "{b}");
            b["acts"].as_array().cloned().unwrap_or_default()
        })
        .map(|a| {
            (
                a["method"].as_str().unwrap().to_string(),
                a["refused"].as_bool().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        lines,
        [
            ("XTEST FakeInput".to_string(), false),
            ("XTEST FakeInput".to_string(), true),
            ("XTEST FakeInput".to_string(), false),
        ]
    );
}

#[tokio::test]
async fn an_x_tool_opening_the_display_while_a_person_holds_the_box_is_refused_naming_the_hold() {
    let root = Scratch::new("x11-held");
    let socket = root.path().join("X43");
    let got = fake_x(socket.clone()).await;
    let (hold, held) = watch::channel(true);
    let proxy = serve(ID, socket, held, Arc::new(Reports::default()))
        .await
        .unwrap();
    let n: u16 = proxy.display().rsplit(':').next().unwrap().parse().unwrap();
    let mut sock = TcpStream::connect(("127.0.0.1", 6000 + n)).await.unwrap();
    sock.write_all(&[b'l', 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0])
        .await
        .unwrap();
    let mut head = [0u8; 8];
    tokio::time::timeout(Duration::from_secs(5), sock.read_exact(&mut head))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(head[0], 0, "the setup fails: {head:?}");
    let words = u16::from_le_bytes([head[6], head[7]]) as usize;
    let mut reason = vec![0u8; words * 4];
    sock.read_exact(&mut reason).await.unwrap();
    let said = String::from_utf8_lossy(&reason[..head[1] as usize]).to_string();
    assert!(said.starts_with("BOX_HELD_BY_PERSON"), "{said}");
    assert!(
        said.contains(&format!("boxes/{ID}/acts?by=person")),
        "{said}"
    );
    assert!(got.lock().unwrap().is_empty(), "the display saw nothing");

    hold.send(false).unwrap();
    let mut x = Client::open(&proxy.display()).await;
    assert_eq!(
        x.query_xtest().await,
        XTEST,
        "a released box's display opens again"
    );
}

#[test]
fn only_input_requests_are_weighed() {
    assert_eq!(input_name(SEND_EVENT, 0, None), Some("SendEvent"));
    assert_eq!(input_name(WARP_POINTER, 0, None), Some("WarpPointer"));
    assert_eq!(
        input_name(XTEST, FAKE_INPUT, Some(XTEST)),
        Some("XTEST FakeInput")
    );
    assert_eq!(
        input_name(XTEST, 0, Some(XTEST)),
        None,
        "XTEST's version query reads"
    );
    assert_eq!(
        input_name(XTEST, FAKE_INPUT, None),
        None,
        "unknown until the server names it"
    );
    assert_eq!(input_name(GET_INPUT_FOCUS, 0, Some(XTEST)), None);
}
