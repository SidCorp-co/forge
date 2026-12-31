//! A box's attach door on this device (ISS-1322, ISS-2284): a browser box gets a CDP proxy, an
//! android box an adb proxy and a desktop box an X proxy when it opens, each bound by the hold core
//! says and reporting into the act feed; its address rides the `ready` report, and core hands it
//! only to an agent on this device. An ios box gets none: core refuses BOX_ATTACH_UNAVAILABLE.

use super::*;
#[cfg(unix)]
use crate::x11;
use crate::{adb, cdp};

pub(super) enum Door {
    Cdp(cdp::Proxy),
    Adb(adb::Proxy, String),
    #[cfg(unix)]
    X11(x11::Proxy),
}

impl Door {
    fn said(&self) -> Value {
        match self {
            Door::Cdp(p) => json!({ "cdp": p.url() }),
            Door::Adb(p, serial) => json!({ "adb": p.socket(), "serial": serial }),
            #[cfg(unix)]
            Door::X11(p) => json!({ "display": p.display() }),
        }
    }
}

impl Boxes {
    /// Start the box's proxy, kept in its slot until the box goes; the `attach` its `ready` report
    /// carries. None for an ios box, or where the proxy could not start (said).
    pub(super) async fn attach_on(&self, id: &str, running: &Arc<Running>) -> Option<Value> {
        let held = self.slots().get(id)?.held.subscribe();
        let door = match running.as_ref() {
            Running::Browser(_) => {
                let r = running.clone();
                let upstream: cdp::Upstream = Arc::new(move || {
                    let r = r.clone();
                    Box::pin(async move {
                        match r.as_ref() {
                            Running::Browser(b) => b.cdp_upstream().await,
                            _ => Err("not a browser box".to_string()),
                        }
                    })
                });
                cdp::serve(id, upstream, held, self.0.core.clone())
                    .await
                    .map(Door::Cdp)
            }
            Running::Android(a) => {
                adb::serve(id, &a.serial, adb::server_port(), held, self.0.core.clone())
                    .await
                    .map(|p| Door::Adb(p, a.serial.clone()))
            }
            #[cfg(unix)]
            Running::Desktop(d) => {
                let socket = self.0.ctx.x.sockets.join(format!("X{}", d.display));
                x11::serve(id, socket, held, self.0.core.clone())
                    .await
                    .map(Door::X11)
            }
            // An X display is a unix socket, so the X proxy is unix-only.
            #[cfg(not(unix))]
            Running::Desktop(_) => Err("this platform has no X display to proxy".to_string()),
            Running::Ios(_) => return None,
        };
        match door {
            Ok(door) => {
                let said = door.said();
                self.slots().get_mut(id)?.attach = Some(door);
                Some(said)
            }
            Err(why) => {
                tracing::error!("[box] {id}: no attach door for this box: {why}");
                None
            }
        }
    }

    /// The `attach` a box's proxy answers at, for a `ready` after its hand-out.
    pub(super) fn attach_of(&self, id: &str) -> Option<Value> {
        let slots = self.slots();
        Some(slots.get(id)?.attach.as_ref()?.said())
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::tests::{boxes, Said};
    use super::*;
    use crate::browser::Browser;
    use crate::cdp::tests::{attach, call, fake_chrome};
    use crate::testkit::{box_id, Scratch};

    /// A browser box `id` whose agent-browser is a script naming the fake Chrome's CDP URL.
    async fn browser_box(b: &Boxes, root: &Scratch, id: &str, chrome: &str) -> Arc<Running> {
        let bin = root.script(
            "bin/agent-browser",
            &format!("[ \"$1 $2\" = \"get cdp-url\" ] && echo ws://{chrome}/devtools/browser/b1"),
        );
        let browser = Browser::new(id, bin, &b.0.ctx.settings, None, root.path().join("r.webm"));
        let running = Arc::new(Running::Browser(browser.unwrap()));
        b.slots().insert(
            id.into(),
            Slot {
                running: Some(running.clone()),
                held: watch::channel(false).0,
                clock: record::Clock::started_now(),
                recording: false,
                recorder: Default::default(),
                warm: false,
                closing: false,
                misses: 0,
                attach: None,
            },
        );
        running
    }

    #[tokio::test]
    async fn a_browser_boxs_attach_follows_the_hold_core_sends_and_goes_with_the_box() {
        let id = box_id();
        let root = Scratch::new("attach");
        let b = boxes(&root, Arc::new(Said::default()));
        let chrome = fake_chrome().await;
        let running = browser_box(&b, &root, id, &chrome.addr).await;

        let said = b
            .attach_on(id, &running)
            .await
            .expect("a browser box attaches");
        let url = said["cdp"].as_str().unwrap().to_string();
        assert!(url.starts_with("http://127.0.0.1:"), "{url}");
        assert_eq!(b.attach_of(id), Some(said));

        let mut ws = attach(&url).await;
        assert_eq!(
            call(&mut ws, 1, "Page.navigate", None).await["result"],
            json!({})
        );
        b.handle(
            "box.take",
            json!({ "boxId": id, "userId": id, "name": "An" }),
        )
        .await
        .unwrap();
        let refused = call(&mut ws, 2, "Page.navigate", None).await;
        assert!(refused["error"]["message"]
            .as_str()
            .unwrap()
            .contains("BOX_HELD_BY_PERSON"));
        b.handle("box.release", json!({ "boxId": id, "why": "released" }))
            .await
            .unwrap();
        assert_eq!(
            call(&mut ws, 3, "Page.navigate", None).await["result"],
            json!({})
        );
        assert_eq!(
            *chrome.got.lock().unwrap(),
            ["Page.navigate", "Page.navigate"]
        );

        b.slots().remove(id);
        assert!(
            reqwest::get(format!("{url}/json/version")).await.is_err(),
            "the proxy goes with its box"
        );
    }
}
