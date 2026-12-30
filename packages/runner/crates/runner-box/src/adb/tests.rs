//! The proxy against a fake adb server: a loopback listener speaking the host protocol, recording
//! every request it gets and answering each service with `OKAY` and one line.

use std::sync::Mutex;
use std::time::Duration;

use super::*;
use crate::cdp::tests::Reports;

const ID: &str = "4c1d2e3f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const SERIAL: &str = "emulator-5556";

/// A fake adb server: the requests it got, in order.
struct FakeAdb {
    port: u16,
    got: Arc<Mutex<Vec<String>>>,
}

async fn fake_adb() -> FakeAdb {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let got = Arc::new(Mutex::new(Vec::new()));
    let g = got.clone();
    tokio::spawn(async move {
        while let Ok((mut sock, _)) = listener.accept().await {
            let g = g.clone();
            tokio::spawn(async move {
                let first = read_request(&mut sock).await.unwrap();
                g.lock().unwrap().push(first.clone());
                if first.starts_with("host:devices") {
                    sock.write_all(b"OKAY").await.unwrap();
                    let list = format!("emulator-5554\tdevice\n{SERIAL}\tdevice\n");
                    write_request(&mut sock, &list).await.unwrap();
                    return;
                }
                if first.starts_with("host:transport:") || first.starts_with("host:tport:") {
                    sock.write_all(b"OKAY").await.unwrap();
                    if first.starts_with("host:tport:") {
                        sock.write_all(&7u64.to_le_bytes()).await.unwrap();
                    }
                    let service = read_request(&mut sock).await.unwrap();
                    g.lock().unwrap().push(service);
                }
                sock.write_all(b"OKAYran\n").await.unwrap();
            });
        }
    });
    FakeAdb { port, got }
}

/// One adb client exchange: a transport (`tport` or the old one), then `service`; what came back.
async fn ask(proxy: &str, transport: &str, service: &str) -> String {
    let port: u16 = proxy.rsplit(':').next().unwrap().parse().unwrap();
    let mut sock = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    write_request(&mut sock, transport).await.unwrap();
    let mut status = [0u8; 4];
    sock.read_exact(&mut status).await.unwrap();
    if &status != b"OKAY" {
        return format!("FAIL {}", read_request(&mut sock).await.unwrap());
    }
    if transport.starts_with("host:tport:") {
        let mut id = [0u8; 8];
        sock.read_exact(&mut id).await.unwrap();
    }
    if service.is_empty() {
        let mut rest = String::new();
        sock.read_to_string(&mut rest).await.unwrap();
        return rest;
    }
    write_request(&mut sock, service).await.unwrap();
    sock.read_exact(&mut status).await.unwrap();
    if &status != b"OKAY" {
        return format!("FAIL {}", read_request(&mut sock).await.unwrap());
    }
    let mut rest = String::new();
    sock.read_to_string(&mut rest).await.unwrap();
    rest
}

async fn settled(reports: &Reports, n: usize) -> Vec<Value> {
    for _ in 0..40 {
        let acts: Vec<Value> = reports
            .0
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, b)| b["kind"] == "cdp")
            .flat_map(|(_, b)| {
                assert_eq!(b["via"], "adb", "an adb write is reported via adb: {b}");
                b["acts"].as_array().cloned().unwrap_or_default()
            })
            .collect();
        if acts.len() >= n {
            return acts;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("fewer than {n} feed lines were reported");
}

use serde_json::Value;

#[tokio::test]
async fn an_android_boxs_adb_takes_input_while_free_refuses_it_held_and_takes_it_again_released() {
    let adb = fake_adb().await;
    let reports = Arc::new(Reports::default());
    let (hold, held) = watch::channel(false);
    let proxy = serve(ID, SERIAL, adb.port, held, reports.clone())
        .await
        .unwrap();
    let at = proxy.socket();
    assert!(at.starts_with("tcp:127.0.0.1:"), "{at}");

    let tport = format!("host:tport:serial:{SERIAL}");
    assert_eq!(
        ask(&at, &tport, "shell,v2,raw:input tap 10 20").await,
        "ran\n"
    );

    hold.send(true).unwrap();
    let refused = ask(&at, "host:tport:any", "shell:input text hunter2").await;
    assert!(refused.starts_with("FAIL BOX_HELD_BY_PERSON"), "{refused}");
    assert!(refused.contains(ID), "names the box to read: {refused}");
    assert!(
        !refused.contains("hunter2"),
        "never echoes what was typed: {refused}"
    );
    assert_eq!(
        ask(&at, "host:transport-any", "exec:screencap -p").await,
        "ran\n",
        "a read answers while a person holds the box"
    );

    hold.send(false).unwrap();
    assert_eq!(ask(&at, &tport, "shell:am start -n a/.B").await, "ran\n");

    let services: Vec<String> = adb.got.lock().unwrap().clone();
    assert!(
        !services.iter().any(|s| s.contains("hunter2")),
        "{services:?}"
    );
    assert!(services.contains(&format!("host:tport:serial:{SERIAL}")));
    assert!(
        services.contains(&format!("host:transport:{SERIAL}")),
        "transport-any is pinned to the box: {services:?}"
    );

    let acts = settled(&reports, 3).await;
    let lines: Vec<(String, bool)> = acts
        .iter()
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
            ("shell input".to_string(), false),
            ("shell input".to_string(), true),
            ("shell am".to_string(), false),
        ]
    );
}

#[tokio::test]
async fn an_open_write_stream_is_cut_when_a_person_takes_the_box() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let got = Arc::new(Mutex::new(Vec::<u8>::new()));
    let g = got.clone();
    tokio::spawn(async move {
        let (mut sock, _) = listener.accept().await.unwrap();
        read_request(&mut sock).await.unwrap();
        sock.write_all(b"OKAY").await.unwrap();
        read_request(&mut sock).await.unwrap();
        sock.write_all(b"OKAY").await.unwrap();
        let mut buf = [0u8; 64];
        while let Ok(n) = sock.read(&mut buf).await {
            if n == 0 {
                break;
            }
            g.lock().unwrap().extend_from_slice(&buf[..n]);
        }
    });
    let (hold, held) = watch::channel(false);
    let proxy = serve(ID, SERIAL, port, held, Arc::new(Reports::default()))
        .await
        .unwrap();
    let p: u16 = proxy.socket().rsplit(':').next().unwrap().parse().unwrap();
    let mut sock = TcpStream::connect(("127.0.0.1", p)).await.unwrap();
    write_request(&mut sock, "host:transport-any")
        .await
        .unwrap();
    let mut status = [0u8; 4];
    sock.read_exact(&mut status).await.unwrap();
    write_request(&mut sock, "shell:").await.unwrap();
    sock.read_exact(&mut status).await.unwrap();
    sock.write_all(b"before\n").await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    hold.send(true).unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    let _ = sock.write_all(b"after\n").await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(String::from_utf8_lossy(&got.lock().unwrap()), "before\n");
}

#[tokio::test]
async fn only_the_boxs_own_device_is_reachable_and_the_shared_server_is_never_ended() {
    let adb = fake_adb().await;
    let (_hold, held) = watch::channel(false);
    let proxy = serve(ID, SERIAL, adb.port, held, Arc::new(Reports::default()))
        .await
        .unwrap();
    let at = proxy.socket();

    let other = ask(
        &at,
        "host:tport:serial:emulator-5554",
        "shell:input tap 1 1",
    )
    .await;
    assert!(
        other.starts_with("FAIL") && other.contains(SERIAL),
        "{other}"
    );
    let killed = ask(&at, "host:kill", "").await;
    assert!(killed.starts_with("FAIL kill is refused"), "{killed}");
    let listed = ask(&at, "host:devices", "").await;
    assert_eq!(
        listed,
        format!("{:04x}{SERIAL}\tdevice\n", SERIAL.len() + 8)
    );
    assert!(!adb
        .got
        .lock()
        .unwrap()
        .iter()
        .any(|r| r.contains("5554") || r == "host:kill"));
}

#[test]
fn a_service_reads_only_when_its_verb_changes_nothing() {
    for read in [
        "shell:screencap -p",
        "exec:screencap -p",
        "shell,v2,raw:uiautomator dump /dev/tty",
        "shell:dumpsys window",
        "shell:wm size",
        "shell:pm list packages",
        "framebuffer:",
    ] {
        assert!(is_read(read), "{read}");
    }
    for write in [
        "shell:",
        "shell:input tap 1 1",
        "shell:wm size 1080x1920",
        "shell:settings put global x 1",
        "shell:am start -n a/.B",
        "sync:",
        "reboot:",
        "abb_exec:package\0install",
    ] {
        assert!(!is_read(write), "{write}");
    }
    assert_eq!(line_of("shell,v2,raw:input text secret"), "shell input");
    assert_eq!(line_of("shell:"), "shell (interactive)");
    assert_eq!(line_of("reboot:bootloader"), "reboot");
}
