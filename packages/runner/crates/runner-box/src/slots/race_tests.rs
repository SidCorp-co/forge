//! ISS-2340: a span's clip and its own stop reach one recorder. Core orders the cut on the end's
//! mark report, and each frame runs on its own task, so the cut can reach the device before or
//! while the span's stop runs; whichever comes first, the clip is cut from that span's recording.
//! agent-browser here is a script that numbers its recordings, refuses a stop with none running as
//! the real one does, holds a stop while `hold` exists and takes 0.3 s over one while `slow` does;
//! ffmpeg copies what it was given.

use super::tests::{boxes, Said};
use super::*;
use crate::testkit::{box_id, Scratch};
use std::path::Path;
use std::time::Duration;

struct Rig {
    root: Scratch,
    said: Arc<Said>,
    b: Boxes,
    id: &'static str,
}

impl Rig {
    async fn open() -> Self {
        Self::with_ffmpeg(r#"sleep 0.3; cat "$input" > "$last""#).await
    }

    /// A browser box opened recording nothing, its ffmpeg running `ffmpeg` with `$input` (what
    /// follows `-i`), `$last` (its output) and `$still` (set where it is asked for one frame).
    async fn with_ffmpeg(ffmpeg: &str) -> Self {
        let id = box_id();
        let root = Scratch::new("race");
        let said = Arc::new(Said::default());
        let b = boxes(&root, said.clone());
        let p = |n: &str| root.path().join(n).display().to_string();
        let (log, at, n, on, hold) = (p("ab.log"), p("at"), p("n"), p("on"), p("hold"));
        let slow = p("slow");
        root.script(
            "tools/agent-browser/0.43.0/node_modules/.bin/agent-browser",
            &format!(
                r#"echo "$*" >> {log}
if [ "$1" = record ] && [ "$2" = start ]; then
  echo $(( $(cat {n} 2>/dev/null || echo 0) + 1 )) > {n}; printf %s "$3" > {at}; echo yes > {on}; exit 0
fi
if [ "$1" = record ] && [ "$2" = stop ]; then
  while [ -e {hold} ]; do sleep 0.05; done
  if [ -e {slow} ]; then sleep 0.3; fi
  if [ "$(cat {on} 2>/dev/null)" != yes ]; then echo "No recording in progress" >&2; exit 1; fi
  printf recording-%s "$(cat {n})" > "$(cat {at})"; echo no > {on}; exit 0
fi
exit 0"#
            ),
        );
        root.script(
            "bin/ffmpeg",
            &format!(
                r#"prev=; still=; for a; do [ "$prev" = -i ] && input=$a; [ "$a" = -frames:v ] && still=1; prev=$a; last=$a; done
{ffmpeg}"#
            ),
        );
        let dir = crate::browser::socket_dir(&b.0.ctx.settings.socket_root(), id).unwrap();
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("b.pid"), std::process::id().to_string()).unwrap();
        std::fs::write(dir.join("b.stream"), "1").unwrap();
        let open = json!({ "boxId": id, "mode": "browser", "warm": false, "viewport": null, "url": null, "openTimeoutSeconds": 30 });
        b.handle("box.open", open).await.unwrap();
        Self { root, said, b, id }
    }

    fn mark(&self, span: &str, edge: &str, recording: &str) -> Value {
        json!({ "boxId": self.id, "spanId": span, "criterion": 2, "edge": edge, "recording": recording })
    }

    fn fetch(&self, span: &str, from: u64) -> Value {
        json!({ "boxId": self.id, "spanId": span, "fromMs": from, "toMs": from + 1000, "maxSeconds": 20, "maxBytes": 1_000_000 })
    }

    /// The span's start, which begins its recording: the offset it landed at.
    async fn start(&self, span: &str) -> u64 {
        self.b
            .handle("box.span.mark", self.mark(span, "start", "start"))
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        self.offset(span, "start").await
    }

    async fn offset(&self, span: &str, edge: &str) -> u64 {
        for _ in 0..200 {
            let found = self
                .said
                .kinds()
                .into_iter()
                .find(|k| k["kind"] == "mark" && k["spanId"] == span && k["edge"] == edge);
            if let Some(k) = found {
                return k["offsetMs"].as_u64().unwrap();
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("no {edge} mark for {span}: {:?}", self.said.kinds());
    }

    fn spawn(&self, event: &'static str, data: Value) -> tokio::task::JoinHandle<()> {
        let b = self.b.clone();
        tokio::spawn(async move { b.handle(event, data).await.unwrap() })
    }

    fn log(&self) -> String {
        std::fs::read_to_string(self.root.path().join("ab.log")).unwrap_or_default()
    }

    async fn until_stops(&self, count: usize) {
        for _ in 0..200 {
            if self.log().matches("record stop").count() >= count {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!(
            "agent-browser was never told to stop {count}: {}",
            self.log()
        );
    }

    fn hold(&self) -> std::path::PathBuf {
        let hold = self.root.path().join("hold");
        std::fs::write(&hold, b"").unwrap();
        hold
    }

    fn clips(&self) -> Vec<(String, String)> {
        let clips = self.said.1.lock().unwrap().clone();
        clips
            .into_iter()
            .map(|(_, span, clip)| (span, String::from_utf8_lossy(&clip).into_owned()))
            .collect()
    }

    fn failures(&self) -> Vec<Value> {
        self.said
            .kinds()
            .into_iter()
            .filter(|k| k["kind"] == "clip_failed" || k["state"] == "failed")
            .collect()
    }
}

async fn released(hold: &Path, tasks: Vec<tokio::task::JoinHandle<()>>) {
    tokio::time::sleep(Duration::from_millis(300)).await;
    std::fs::remove_file(hold).unwrap();
    for t in tasks {
        tokio::time::timeout(Duration::from_secs(20), t)
            .await
            .expect("a frame never finished")
            .unwrap();
    }
}

const SPAN: &str = "7e1c7a52-3c4d-4e6f-8a1b-2c3d4e5f6a7b";
const NEXT: &str = "8f2d8b63-4d5e-4f70-9b2c-3d4e5f6a7b8c";

#[tokio::test]
async fn a_cut_that_arrives_while_the_spans_stop_runs_is_cut_from_that_spans_recording() {
    let r = Rig::open().await;
    let from = r.start(SPAN).await;
    let hold = r.hold();
    let stop = r.spawn("box.span.mark", r.mark(SPAN, "end", "stop"));
    r.until_stops(1).await;
    let cut = r.spawn("box.recording.fetch", r.fetch(SPAN, from));
    released(&hold, vec![stop, cut]).await;

    assert_eq!(r.failures(), Vec::<Value>::new(), "{}", r.log());
    assert_eq!(
        r.clips(),
        [(SPAN.to_string(), "recording-1".to_string())],
        "{}",
        r.log()
    );
    assert!(!r.b.slots()[r.id].recording, "the span's end stopped it");
}

#[tokio::test]
async fn a_cut_that_reaches_the_device_before_the_spans_stop_is_cut_from_that_spans_recording() {
    let r = Rig::open().await;
    let from = r.start(SPAN).await;
    let hold = r.hold();
    let cut = r.spawn("box.recording.fetch", r.fetch(SPAN, from));
    r.until_stops(1).await;
    let stop = r.spawn("box.span.mark", r.mark(SPAN, "end", "stop"));
    released(&hold, vec![cut, stop]).await;

    assert_eq!(r.failures(), Vec::<Value>::new(), "{}", r.log());
    assert_eq!(
        r.clips(),
        [(SPAN.to_string(), "recording-1".to_string())],
        "the clip is cut from the span's recording, never the one the cut began: {}",
        r.log()
    );
    assert!(!r.b.slots()[r.id].recording, "the span's end stopped it");
    let off = r
        .said
        .kinds()
        .into_iter()
        .rfind(|k| k["kind"] == "recording");
    assert_eq!(off.map(|k| k["state"].clone()), Some(json!("off")));
}

/// Core orders each cut on the end's mark report, as `spans.ts:recordMark` does, while the
/// device's mark goes on to stop the recording the span began.
#[tokio::test]
async fn two_spans_in_a_row_each_yield_their_own_clip_cut_as_core_orders_it() {
    let r = Rig::open().await;
    // a stop that takes as long as a real one, so a cut ordered on the end's report meets it running
    std::fs::write(r.root.path().join("slow"), b"").unwrap();
    for (n, span) in [SPAN, NEXT].into_iter().enumerate() {
        let from = r.start(span).await;
        let stop = r.spawn("box.span.mark", r.mark(span, "end", "stop"));
        r.offset(span, "end").await;
        r.b.handle("box.recording.fetch", r.fetch(span, from))
            .await
            .unwrap();
        stop.await.unwrap();
        assert_eq!(r.clips().len(), n + 1, "{:?} {}", r.failures(), r.log());
    }
    assert_eq!(r.failures(), Vec::<Value>::new(), "{}", r.log());
    assert_eq!(
        r.clips(),
        [
            (SPAN.to_string(), "recording-1".to_string()),
            (NEXT.to_string(), "recording-2".to_string())
        ],
        "{}",
        r.log()
    );
    assert_eq!(r.log().matches("record start").count(), 2, "{}", r.log());
}

/// agent-browser stopped at once leaves a couple of frames, and ffmpeg asked for a picture past
/// them exits 0 and writes nothing (ISS-2340).
#[tokio::test]
async fn a_recording_with_no_picture_at_the_spans_start_fails_the_span_in_plain_words() {
    let r = Rig::with_ffmpeg(r#"[ -n "$still" ] && exit 0; cat "$input" > "$last""#).await;
    let from = r.start(SPAN).await;
    r.b.handle("box.span.mark", r.mark(SPAN, "end", "stop"))
        .await
        .unwrap();
    r.b.handle("box.recording.fetch", r.fetch(SPAN, from))
        .await
        .unwrap();

    assert!(r.clips().is_empty(), "nothing is sent: {:?}", r.clips());
    let failed = r
        .said
        .kinds()
        .into_iter()
        .find(|k| k["kind"] == "clip_failed");
    let detail = failed
        .as_ref()
        .map(|k| k["detail"].as_str().unwrap_or_default().to_string());
    let detail = detail.unwrap_or_default();
    assert!(
        detail.contains("holds no picture at the span's start"),
        "{failed:?}"
    );
    assert!(!detail.contains("No such file"), "{detail}");
}
